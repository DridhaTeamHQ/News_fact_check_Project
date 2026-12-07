/* The plain answer a reader wants from a check: is this news true or false?
 *
 * Decided in code, in this order:
 *  1. The checked page is itself a fact-check (it publishes a ClaimReview):
 *     the verdict is that fact-checker's rating of the claim it checked.
 *  2. A fact-checker has checked this story and found it false or misleading.
 *  3. Otherwise, from the claim-by-claim check against other outlets:
 *       False         some claims are contradicted (3+, or 1 in 5 or more)
 *       Partly false  a claim is contradicted
 *       True          nothing contradicted and the score is "verified" (85+)
 *       Mostly true   nothing contradicted, 60%+ of claims found in sources
 *       Unverified    too little of it is reported anywhere else to say.
 * "Unverified" is not "false": a story nobody else has reported may be new,
 * exclusive or made up, and the check can't tell which. */

export type Rating = "false" | "misleading" | "true" | "unclear";

export type VerdictLabel = "true" | "mostly-true" | "partly-false" | "false" | "unverified";

export type Verdict = {
  label: VerdictLabel;
  reason: string; // one plain sentence
  /** "trusted-outlet": a checked link is a genuine article on a recognised
   * outlet's own site, and nothing contradicts it, though no other outlet has
   * covered it yet (lib/news-check.ts). */
  basis: "claims" | "fact-check" | "fact-check-page" | "trusted-outlet";
  publisher?: string; // with "trusted-outlet": the outlet, e.g. "BBC"
};

type Claim = { claim: string; verdict: "supported" | "partially-supported" | "unsupported" | "contradicted" };

/** A fact-checker's rating word ("False", "Partly False", "Misleading", "Fake",
 * "Mostly True"…) reduced to four values. */
export function ratingOf(word: string): Rating {
  const w = word.toLowerCase();
  if (/mostly true|largely true/.test(w)) return "true";
  if (/partly|partially|half|mislead|missing context|out of context|exaggerat|mixed|cherry/.test(w)) return "misleading";
  if (/false|fake|fabricat|incorrect|wrong|scam|hoax|pants on fire|doctored|altered|edited|morphed|deepfake|ai[- ]generated|baseless|misattribut|no evidence|not true|satire|spoof/.test(w))
    return "false";
  if (/\b(true|correct|accurate|genuine|real|verified|authentic)\b/.test(w)) return "true";
  return "unclear";
}

/** A claim in quotes, shortened at a word, without its own final full stop
 * (the sentence around it supplies one). */
const quote = (s: string, n = 120) => {
  const t = s.trim().replace(/[.。]+$/, "");
  return `“${t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, "")}…` : t}”`;
};

export function decideVerdict(input: {
  scored: boolean;
  score: number | null;
  claims: Claim[];
  /** Fact-checker ratings published on the checked page itself. */
  pageReviews?: { claim: string; rating: string; by: string }[];
  /** Fact-checks of this story found by searching. */
  factChecks?: { by: string; title: string; claim: string; storyIs: Rating }[];
  /** Other outlets found that covered the story. */
  outlets: number;
}): Verdict {
  // 1. The page is a fact-check: its verdict on the claim it checked.
  for (const r of input.pageReviews ?? []) {
    const rating = ratingOf(r.rating);
    if (rating === "unclear") continue;
    const label: VerdictLabel = rating === "false" ? "false" : rating === "misleading" ? "partly-false" : "true";
    return {
      label,
      reason: `This is a fact-check by ${r.by}, and they rated ${quote(r.claim)} as “${r.rating}”.`,
      basis: "fact-check-page",
    };
  }

  // 2. A fact-checker has found this story false or misleading.
  const debunk = (input.factChecks ?? []).find((f) => f.storyIs === "false");
  if (debunk) {
    return {
      label: "false",
      reason: `${debunk.by} has already looked into this and found it's false: ${quote(debunk.claim || debunk.title)}.`,
      basis: "fact-check",
    };
  }
  const misleading = (input.factChecks ?? []).find((f) => f.storyIs === "misleading");

  // 3. From the claim-by-claim check.
  const n = input.claims.length;
  const by = (v: Claim["verdict"]) => input.claims.filter((c) => c.verdict === v);
  const contradicted = by("contradicted");
  const confirmed = by("supported").length + by("partially-supported").length;

  let verdict: Verdict;
  if (!input.scored || n === 0) {
    verdict = {
      label: "unverified",
      reason:
        input.outlets === 0
          ? "We couldn't find this in any trusted news outlet or fact-check yet. It may be brand new, or it may simply not be true."
          : "It doesn't give enough specific details for us to confirm it or rule it out.",
      basis: "claims",
    };
  } else if (contradicted.length >= 3 || contradicted.length / n >= 0.2) {
    const others = contradicted.length - 1;
    verdict = {
      label: "false",
      reason: `Trusted outlets are reporting something different. ${quote(contradicted[0].claim)} doesn't match what they say${others ? `, and neither ${others === 1 ? "does one other detail" : `do ${others} other details`}` : ""}.`,
      basis: "claims",
    };
  } else if (contradicted.length > 0) {
    verdict = {
      label: "partly-false",
      reason: `Most of it checks out, but ${quote(contradicted[0].claim)} doesn't match what trusted outlets report${contradicted.length > 1 ? `, and neither ${contradicted.length === 2 ? "does one other detail" : `do ${contradicted.length - 1} other details`}` : ""}.`,
      basis: "claims",
    };
  } else if ((input.score ?? 0) >= 85) {
    verdict = {
      label: "true",
      reason:
        confirmed === n
          ? "Every detail we checked matches what trusted outlets are reporting."
          : "Almost every detail matches what trusted outlets are reporting, and nothing contradicts it.",
      basis: "claims",
    };
  } else if (confirmed / n >= 0.6) {
    const missing = n - confirmed;
    verdict = {
      label: "mostly-true",
      reason: `Most of it matches what trusted outlets are reporting, and nothing contradicts it. We just couldn't confirm ${missing === 1 ? "one small detail" : `${missing} small details`} anywhere else.`,
      basis: "claims",
    };
  } else {
    verdict = {
      label: "unverified",
      reason:
        confirmed === 0
          ? "We couldn't find any of this in trusted news reports, but nothing disproves it either. So we can't call it true or false just yet."
          : "Only part of it shows up in trusted news reports, and nothing disproves the rest. So we can't call it true or false just yet.",
      basis: "claims",
    };
  }

  if (misleading && (verdict.label === "true" || verdict.label === "mostly-true" || verdict.label === "unverified")) {
    return {
      label: "partly-false",
      reason: `${misleading.by} has looked into this and found it misleading: ${quote(misleading.claim || misleading.title)}.`,
      basis: "fact-check",
    };
  }
  return verdict;
}
