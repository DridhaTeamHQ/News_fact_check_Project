import {
  CHECK_FAILED,
  WELCOME_TEXT,
  type ChatButton,
  type ChatCheck,
  type ChatMessage,
  type ChatReply,
  type ChatSource,
} from "./chat-text";
import type { FactCheckReport } from "./factcheck";
import { isAsianet, OUTLETS } from "./outlets";
import type { NewsCheckResult } from "./news-check";
import { dailyMattrUrl, type PixPostSummary } from "./pix";
import type { PixMatch, TextCheckResult } from "./text-check";
import type { VerdictLabel } from "./verdict";

export { CHECK_FAILED };
export type { ChatButton, ChatCheck, ChatMessage, ChatReply };

/* The bot's (NIA's) replies, built from a check result, in the style of the
 * WhatsApp demo. Text uses WhatsApp formatting: *bold*, _italic_. A checked
 * message gets at most three messages:
 *   1. the verdict with its percentage ("❌ *FALSE* · 100% fake"), what is
 *      actually true, who else reports it or the fact-check, and what to do;
 *      sent as a reply to the reader's message;
 *   2. DailyMattr: for real news, the news told in a few lines inside the
 *      DailyMattr card (photo, "Read on DailyMattr"); for other news, the
 *      DailyMattr story on that exact thing, when there is one;
 *   3. "More from DailyMattr": up to three other DailyMattr stories on the
 *      news or its topic, each with its link (all in `sources`, for chats
 *      that can fold the list behind a down arrow).
 * Nothing here calls a model: the wording comes from the check itself, and
 * the news story is written before (lib/chat-followup.ts). */

const WORD: Record<VerdictLabel, string> = {
  true: "True",
  "mostly-true": "Mostly true",
  "partly-false": "Partly false",
  false: "False",
  unverified: "Unverified",
};

/** Unverified is in False's red family (guardrails: same warning, same
 * "don't forward"), with its own icon so the label stays honest. */
const VERDICT_ICON: Record<VerdictLabel, string> = {
  false: "❌",
  "partly-false": "⚠️",
  unverified: "⛔",
  "mostly-true": "✅",
  true: "✅",
};

const TOPIC_EMOJI: Record<string, string> = {
  finance: "💰",
  business: "📈",
  politics: "🏛️",
  health: "🩺",
  technology: "💻",
  sports: "🏏",
  world: "🌍",
  science: "🔬",
  entertainment: "🎬",
  education: "🎓",
  crime: "🚨",
  weather: "🌦️",
};

const MAX_BUTTONS = 3;
const MAX_SOURCES = 10; // in a message's folded list of every other source

/* ---------- the verdict and its percentage ---------- */

const isFake = (l: VerdictLabel) => l === "false" || l === "partly-false";
const isConfirmed = (l: VerdictLabel) => l === "true" || l === "mostly-true";

/** The percentage that goes with the verdict, from the claim-by-claim check:
 * fake verdicts show the share of claims that are false or reported nowhere,
 * true verdicts the share confirmed by trusted sources, unverified the share
 * that could be confirmed. */
function percentOf(label: VerdictLabel, claims: FactCheckReport["claims"]): Pick<ChatCheck, "percent" | "percentOf"> {
  const n = claims.length;
  if (n === 0) return { percent: null, percentOf: null };
  const fake = claims.filter((c) => c.verdict === "contradicted" || c.verdict === "unsupported").length;
  const confirmed = claims.filter((c) => c.verdict === "supported" || c.verdict === "partially-supported").length;
  if (isFake(label)) return { percent: Math.round((100 * fake) / n), percentOf: "fake" };
  if (isConfirmed(label)) return { percent: Math.round((100 * confirmed) / n), percentOf: "true" };
  // Unverified with nothing confirmed: no "0% confirmed".
  if (confirmed === 0) return { percent: null, percentOf: null };
  return { percent: Math.round((100 * confirmed) / n), percentOf: "confirmed" };
}

/** "❌ *FALSE* · 100% fake". When a fact-checker settled it and few claims
 * were found false, say who instead of a percentage that would look odd. */
function verdictLine(label: VerdictLabel, pct: Pick<ChatCheck, "percent" | "percentOf">, debunkedBy: string | null) {
  const head = `${VERDICT_ICON[label]} *${WORD[label].toUpperCase()}*`;
  if (debunkedBy && isFake(label) && (pct.percent ?? 0) < 50) return `${head} · debunked by ${debunkedBy}`;
  // "FALSE · completely false" would say it twice.
  if (pct.percent === null || (isFake(label) && pct.percent === 100)) return head;
  return `${head} · ${percentWords(pct.percent, pct.percentOf)}`;
}

/** "every fact checks out", "80% checks out", "completely false", … */
function percentWords(p: number, of: ChatCheck["percentOf"]): string {
  if (of === "true") return p === 100 ? "every fact checks out" : `${p}% checks out`;
  if (of === "fake") return p === 100 ? "completely false" : `${p}% false`;
  return `only ${p}% confirmed`;
}

/** The fact-checker that found it false or misleading, if one did. */
function debunker(report: FactCheckReport): { by: string; rating: string } | null {
  if (report.verdict.basis !== "fact-check" && report.verdict.basis !== "fact-check-page") return null;
  const fc = report.factChecks.find((f) => f.storyIs === "false" || f.storyIs === "misleading");
  if (fc) return { by: fc.by, rating: fc.rating };
  const page = report.pageReviews[0];
  return page ? { by: page.by, rating: page.rating } : null;
}

/* ---------- small helpers ---------- */

/** "Read: <label>" within WhatsApp's 20-character button: the first candidate
 * that fits whole (e.g. "PIB fact check", then the outlet's name), else the
 * first one cut at a word. */
function readLabel(...candidates: (string | null | undefined)[]): string {
  const room = 20 - "Read: ".length;
  const clean = candidates.map((c) => (c ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const whole = clean.find((c) => c.length <= room);
  if (whole) return `Read: ${whole}`;
  const first = clean[0] ?? "source";
  const cut = first.slice(0, room - 1).replace(/\s+\S*$/, "");
  return `Read: ${cut || first.slice(0, room - 1)}…`;
}

const SMALL_WORDS = new Set(
  "a an the of to in on for and or but at by as from with after before over into is are was were be has have had its it this that how why what who when says said".split(
    " ",
  ),
);

/** A headline's key words for a button, whole words only: "From a ₹20,000
 * loan to Airtel…" → "Read: ₹20,000 loan". */
function headlineLabel(headline: string): string {
  const room = 20 - "Read: ".length;
  const words = headline
    .replace(/[“”"‘’:;!?()[\]]|,(?!\d)/g, " ") // keeps "₹20,000"
    .split(/\s+/)
    .filter((w) => w && !SMALL_WORDS.has(w.toLowerCase()));
  let label = "";
  for (const w of words) {
    const next = label ? `${label} ${w}` : w;
    if (next.length > room) break;
    label = next;
  }
  return label ? `Read: ${label}` : readLabel(headline);
}

/** An outlet's name for a button: a bare domain loses its ending
 * ("lapaasvoice.com" → "lapaasvoice"); a real name ("India.com") is kept. */
const shortSource = (source: string) =>
  source === source.toLowerCase()
    ? source.replace(/^www\./, "").replace(/\.(com|in|org|net|co\.in|co\.uk|news|info)$/, "")
    : source;

const isPublicUrl = (u: string) => /^https?:\/\//i.test(u);

function message(text: string, buttons: ChatButton[] = [], replyTo?: string): ChatMessage {
  const m: ChatMessage = { text: text.trim() };
  if (replyTo) m.replyTo = replyTo;
  const list = buttons.filter((b) => isPublicUrl(b.url)).slice(0, MAX_BUTTONS);
  if (list.length) {
    m.buttons = list;
    m.plainText = `${m.text}\n\n${list.map((b) => `🔗 ${b.label}\n${b.url}`).join("\n\n")}`;
  }
  return m;
}

/** Give the articles' message its folded list: every other source, under the
 * message's opening line. `open`: the list is the reply's main content (no
 * story or DailyMattr post came before it), so it starts opened. */
function withSources(m: ChatMessage, intro: string, all: ChatSource[], open: boolean): ChatMessage {
  const items = all
    .filter((s) => isPublicUrl(s.url))
    .slice(0, MAX_SOURCES)
    .map(({ title, source, url }) => ({ title, source, url }));
  if (items.length) m.sources = { label: intro.replace(/[*_]/g, ""), items, ...(open ? { open } : {}) };
  return m;
}

/** The start of a story, cut at a sentence (or word) near `n` characters. */
function excerptOf(text: string, n = 220): string {
  const clean = text.replace(/\s+/g, " ").trim();
  // PIX stories are bullet points: keep the first two, one per line.
  const bullets = clean.split(/\s*•\s*/).filter(Boolean);
  if (bullets.length > 1) return bullets.slice(0, 2).map((b) => `• ${b}`).join("\n");
  if (clean.length <= n) return clean;
  const cut = clean.slice(0, n);
  const sentence = cut.lastIndexOf(". ");
  return sentence > n * 0.5 ? cut.slice(0, sentence + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

/** The DailyMattr post on this news, on its own: its photo, headline, the
 * start of the story and a "Read on DailyMattr" button. */
function dailyMattrCard(p: PixMatch, intro: string): ChatMessage {
  const excerpt = excerptOf(p.excerpt);
  const m = message(`${intro}\n\n*${p.headline}*${excerpt ? `\n\n${excerpt}` : ""}`, [
    { label: "Read on DailyMattr", url: dailyMattrUrl(p)! },
  ]);
  if (p.image && isPublicUrl(p.image)) m.image = p.image;
  return m;
}

/** The DailyMattr post to lead with: the closest same-story match. */
const leadStory = (pix: PixMatch[]) => pix.find((p) => p.sameStory && dailyMattrUrl(p) !== null);

const dailyMattrInfo = (p: PixMatch | undefined): ChatCheck["dailyMattr"] =>
  p ? { title: p.headline, url: dailyMattrUrl(p)!, image: p.image } : null;

const LEAD_INTRO: Record<VerdictLabel, string> = {
  true: "📲 *Read the full story on DailyMattr* 👇",
  "mostly-true": "📲 *Read the full story on DailyMattr* 👇",
  false: "📲 *Here's what's really going on, on DailyMattr* 👇",
  "partly-false": "📲 *Here's what's really going on, on DailyMattr* 👇",
  unverified: "📲 *Here's what DailyMattr has on this* 👇",
};

/** One line per story: the same headline from two outlets is shown once. */
const sameTitle = (a: string, b: string) =>
  a.toLowerCase().replace(/\W+/g, " ").trim() === b.toLowerCase().replace(/\W+/g, " ").trim();

/* ---------- DailyMattr: the story, and more from DailyMattr ---------- */

const CARD_MAX = 1000; // WhatsApp's 1,024-character body for a link-button message, with room to spare
const MORE_MAX = 3;
const DAY_MS = 86_400_000;
const RELATED_MAX_AGE_DAYS = 60;
const CLOSEST_MAX_AGE_DAYS = 365;

const ageInDays = (p: PixPostSummary) => {
  const t = p.published_at ? Date.parse(p.published_at) : NaN;
  return Number.isFinite(t) ? (Date.now() - t) / DAY_MS : Infinity;
};

/** Real news told in a few lines: inside the DailyMattr card when there is
 * one (photo, story, "Read on DailyMattr"), else a message of its own. */
function storyMessages(story: string, lead: PixMatch | undefined): ChatMessage[] {
  const told = `📰 *Here's what happened*\n\n${story}`;
  if (!lead) return [message(told)];
  const withCard = `${told}\n\n📲 Read the full story on *DailyMattr* 👇`;
  if (withCard.length <= CARD_MAX) {
    const m = message(withCard, [{ label: "Read on DailyMattr", url: dailyMattrUrl(lead)! }]);
    if (lead.image && isPublicUrl(lead.image)) m.image = lead.image;
    return [m];
  }
  return [message(told), dailyMattrCard(lead, LEAD_INTRO.true)];
}

/** "More from DailyMattr": up to three other DailyMattr stories on this news
 * or its topic, each a headline with its link. Not the lead, no repeats, and
 * nothing old (an old story on the same subject is a different story).
 * `closest`: unconfirmed news with no DailyMattr story of its own, so these
 * are the closest related news (a year back counts). */
function moreFromDailyMattr(
  related: PixMatch[],
  lead: PixMatch | undefined,
  emoji: string,
  closest = false,
): ChatMessage | null {
  const items = related
    .filter((p) => dailyMattrUrl(p) && p.id !== lead?.id && (!lead || !sameTitle(p.headline, lead.headline)))
    .filter((p) => ageInDays(p) <= (closest ? CLOSEST_MAX_AGE_DAYS : RELATED_MAX_AGE_DAYS))
    .filter((p, i, all) => all.findIndex((q) => sameTitle(q.headline, p.headline)) === i)
    .slice(0, MORE_MAX)
    // The closest three, newest first.
    .sort((a, b) => ageInDays(a) - ageInDays(b));
  if (!items.length) return null;
  const intro = lead
    ? "📲 *You might also like these on DailyMattr*"
    : closest
      ? "📲 *Here's the closest related news on DailyMattr*"
      : "📲 *Catch up on related news on DailyMattr*";
  const m = message(
    `${intro} 👇\n\n${items.map((p) => `${emoji} *${p.headline}*`).join("\n\n")}`,
    items.map((p) => ({ label: headlineLabel(p.headline), url: dailyMattrUrl(p)! })),
  );
  // WhatsApp gets the headlines with their links written out (one link
  // button per message), the first one shown with its preview.
  m.plainText = `${intro} 👇\n\n${items.map((p) => `${emoji} *${p.headline}*\n${dailyMattrUrl(p)}`).join("\n\n")}`;
  return withSources(m, intro, items.map((p) => ({ title: p.headline, source: "DailyMattr", url: dailyMattrUrl(p)! })), !lead);
}

/** A readable outlet name: a bare site name ("etnownews") becomes the
 * outlet's own name when we know it ("ET Now"), else gets a capital letter. */
function outletName(source: string): string {
  const short = shortSource(source).trim();
  if (short !== short.toLowerCase() || /\s/.test(short)) return short;
  const known = Object.entries(OUTLETS).find(([site]) => site === short || site.startsWith(`${short}.`));
  return known ? known[1] : short.charAt(0).toUpperCase() + short.slice(1);
}

/** Outlets that report the same news, by name: "NDTV, Mint and The Hindu". */
function outletNames(names: string[]): string {
  const list = [...new Set(names.map(outletName).filter(Boolean))].slice(0, 3);
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/* ---------- fixed replies ---------- */

export function welcomeReply(): ChatReply {
  return { kind: "welcome", messages: [message(WELCOME_TEXT)] };
}

export function notNewsReply(replyTo?: string): ChatReply {
  return {
    kind: "not-news",
    messages: [
      message(
        "🙂 *That doesn't look like news to me*\n\nI'm best at checking news. Send me a forwarded message, a headline or a news link, and I'll tell you if it's *real or fake*.",
        [],
        replyTo,
      ),
    ],
  };
}

export function unsupportedReply(type: string, replyTo?: string): ChatReply {
  const text =
    type === "image"
      ? PHOTO_UNREADABLE
      : "🙂 For now I can check *text messages*, *photos* and *news links*.\n\nCopy the text of the forward and send it to me, or share the news link.";
  return { kind: "unsupported", messages: [message(text, [], replyTo)] };
}

/** A photo with no news claim in it (a selfie, a greeting, a meme). */
export function photoNotNewsReply(replyTo?: string): ChatReply {
  return {
    kind: "not-news",
    messages: [
      message(
        "📷 *I couldn't spot any news in this photo*\n\nIf it came with a message, send me that text too, or send the photo again with a caption saying what it claims.\n\n_I can check the news and claims in a photo, but not yet whether the picture itself is old or edited._",
        [],
        replyTo,
      ),
    ],
  };
}

/** An opinion, a prediction or a request for advice: NIA checks facts only. */
export function opinionReply(replyTo?: string): ChatReply {
  return {
    kind: "not-news",
    messages: [
      message(
        "🙂 *I check facts, not opinions, predictions or advice*\n\nSend me a forward, a news claim or a news link, and I'll tell you if it's *real or fake*. You can also ask me about a topic in the news, like _What is the delimitation bill?_",
        [],
        replyTo,
      ),
    ],
  };
}

/** A topic question's brief explainer, written from DailyMattr's own stories
 * (lib/explainer.ts), then those stories: the newest as a card, the rest as
 * links. No verdict. `sources`: the outlets it came from when DailyMattr had
 * no story on it. */
export function explainerReply(
  e: { title: string; what: string; whyNow: string; whyMatters: string; debate: string[]; asOf: string; sources: string[] },
  stories: PixMatch[],
  replyTo?: string,
): ChatReply {
  const lines = !e.what
    ? [`📚 *${e.title}*`, "Here's DailyMattr's latest reporting on this 👇"]
    : [
        `📚 *${e.title}*`,
        `*What it is:* ${e.what}`,
        e.whyNow && `*Why now:* ${e.whyNow}`,
        e.whyMatters && `*Why it matters:* ${e.whyMatters}`,
        e.debate.length ? `*The debate:*\n${e.debate.map((d) => `• ${d}`).join("\n")}` : "",
        `_As of ${e.asOf}, from ${e.sources.length ? outletNames(e.sources) : "DailyMattr's reporting"}._`,
      ];
  const messages = [message(lines.filter(Boolean).join("\n\n"), [], replyTo)];
  const lead = stories.find((p) => dailyMattrUrl(p));
  if (lead) messages.push(dailyMattrCard(lead, "📲 *Go deeper on DailyMattr* 👇"));
  const more = moreFromDailyMattr(stories, lead, "📰", true);
  if (more) messages.push(more);
  return { kind: "answer", messages };
}

/** A photo with no claim written on it that shows something newsworthy (a
 * flood, a crash, a rally): what it seems to show, and DailyMattr's news on
 * that, with a plain word that the picture itself wasn't traced. */
export function photoSceneReply(scene: string, stories: PixMatch[], replyTo?: string): ChatReply {
  const caution =
    "_I can't tell yet whether this picture is old or from somewhere else. Please don't forward it with a new caption until a trusted outlet reports it._";
  const lead = stories.find((p) => p.sameStory && dailyMattrUrl(p));
  const intro = `📷 *This photo seems to show:*\n_${clipped(scene, 300)}_`;
  const found = stories.some((p) => dailyMattrUrl(p));
  const messages = [
    message(
      [intro, found ? "Here's what DailyMattr has on this 👇" : "I couldn't find news on DailyMattr about this yet.", caution].join("\n\n"),
      [],
      replyTo,
    ),
  ];
  if (lead) messages.push(dailyMattrCard(lead, LEAD_INTRO.unverified));
  const more = moreFromDailyMattr(stories, lead, "📰", true);
  if (more) messages.push(more);
  return { kind: "answer", messages };
}

/** A photo too blurry or small to read. */
export const PHOTO_BLURRY =
  "📷 This photo is a bit too blurry for me to read. Could you send a clearer screenshot, or paste the text of the forward?";

/** Before a photo's check: what NIA read in it, so the reader can tell it
 * understood the photo. */
export const photoIntro = (text: string) => `📷 *Here's what I read in your photo:*\n_${clipped(text, 300)}_`;

const clipped = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

export const PHOTO_UNREADABLE =
  "😕 Sorry, I couldn't open that photo. Could you send it again? You can also paste the text of the forward.";

export function errorReply(text: string, replyTo?: string): ChatReply {
  return { kind: "error", messages: [message(text, [], replyTo)] };
}

export const UNREADABLE_LINK =
  "😕 Hmm, I couldn't open a news article at that link.\n\nTry the article's own page (not a home page or live blog), or just paste the message text.";

export const TOO_LONG = "Whoa, that's a long one! 😅 Could you send it in one message of up to 5,000 characters?";

/* ---------- a checked message ---------- */

const OPENING: Record<VerdictLabel, { title: string; lead: string }> = {
  false: { title: "🚫 *Good catch, this one's fake!*", lead: "This forward *isn't true*." },
  "partly-false": { title: "⚠️ *Careful, this one's a mix*", lead: "Some of it is right, but some of it is *wrong*." },
  // The reason says why it couldn't be confirmed: no lead of its own.
  unverified: { title: "🛑 *Not confirmed. Please don't forward this*", lead: "" },
  "mostly-true": { title: "👍 *This one's mostly real*", lead: "Most of it *lines up with trusted news reports*." },
  true: { title: "🎉 *Good news, this one's real!*", lead: "Trusted news outlets are *reporting the same thing*." },
};

/** What to do, when the check didn't write its own advice. */
const ADVICE: Record<VerdictLabel, string> = {
  false: "🙅 Please don't forward this one.",
  "partly-false": "🙅 Best not to forward it as it is.",
  unverified: "🙅 Please don't forward it until a trusted outlet confirms it.",
  "mostly-true": "👍 It's fine to share, just keep the small details in mind.",
  true: "👍 Go ahead, it's safe to share.",
};

/** `story`: the news told in a few lines; given for real news only.
 * `related`: other DailyMattr stories on this news or its topic. */
export function messageCheckReply(
  result: TextCheckResult,
  replyTo?: string,
  story?: string | null,
  related: PixMatch[] = [],
): ChatReply {
  const { report, realNews, links, pix, scores } = result;
  const label = report.verdict.label;
  const confirmed = isConfirmed(label);
  const open = OPENING[label];
  const pct = percentOf(label, report.claims);
  const fc = debunker(report);

  // 1. The verdict: "❌ FALSE · 100% fake", what's true, and one thing to do.
  // Real news: the lead says it and "You'll also find it on" names who, so the
  // claim-count reason would only repeat it.
  const said = fc
    ? `The fact-checkers at *${fc.by}* have already looked into it${fc.rating ? ` and rated it “${fc.rating}”` : ""}.`
    : confirmed || (realNews?.headline && label !== "unverified")
      ? ""
      : report.verdict.reason;
  const para = [open.lead, realNews?.headline, said].filter(Boolean).join(" ");
  // The check's own advice for news that isn't true ("Don't forward this"):
  // with the same icon as the fixed advice for that verdict.
  const advice = !confirmed && realNews?.advice[0] ? `${ADVICE[label].split(" ")[0]} ${realNews.advice[0]}` : ADVICE[label];
  // Real news: the outlets that report it, by name. Fake news a fact-checker
  // settled: a link to that fact-check.
  const reportedBy = confirmed ? outletNames(links.filter((l) => l.kind === "outlet").map((l) => l.source)) : "";
  const factCheck = fc ? links.find((l) => l.kind === "fact-check" && isPublicUrl(l.url)) : undefined;
  const first = [
    `${verdictLine(label, pct, fc?.by ?? null)}\n${open.title}`,
    // The claim as NIA understood it (a question becomes the claim behind it).
    result.claim && `🔎 *The claim:* _${result.claim}_`,
    para,
    reportedBy && `📰 You'll also find it on ${reportedBy}.`,
    factCheck && `🔍 Here's their fact-check: ${factCheck.url}`,
    advice,
  ]
    .filter(Boolean)
    .join("\n\n");
  const messages = [message(first, [], replyTo)];

  // 2. DailyMattr: real news told in a few lines inside the DailyMattr card
  //    (photo, story, "Read on DailyMattr"); fake or unconfirmed news gets the
  //    DailyMattr story on that exact thing, when there is one.
  const lead = leadStory(pix);
  if (story) messages.push(...storyMessages(story, lead));
  else if (lead) messages.push(dailyMattrCard(lead, LEAD_INTRO[label]));

  // 3. More from DailyMattr: other DailyMattr stories on this news or topic.
  const topic = result.topic && result.topic !== "news" ? result.topic : null;
  const more = moreFromDailyMattr([...pix, ...related], lead, (topic && TOPIC_EMOJI[topic]) || "📰", label === "unverified");
  if (more) messages.push(more);

  return {
    kind: "check",
    messages,
    check: {
      input: "message",
      verdict: label,
      verdictWord: WORD[label],
      ...pct,
      reason: report.verdict.reason,
      claim: result.claim,
      topic: result.topic ?? null,
      fakeCaught: isFake(label),
      factScore: scores.factScore,
      fakePercent: scores.fakePercent,
      sources: links.map((l) => {
        const p = l.kind === "dailymattr" ? pix.find((x) => l.url === `/pix/${x.id}`) : null;
        return { title: l.title, source: l.source, url: (p && dailyMattrUrl(p)) || l.url, kind: l.kind };
      }),
      dailyMattr: dailyMattrInfo(lead),
      checkedAt: report.checked_at,
      cached: Boolean(result.cached),
    },
  };
}

/* ---------- a checked news link ---------- */

const LINK_OPENING: Record<VerdictLabel, { title: string; advice: string }> = {
  false: { title: "🚫 *Good catch, this story's fake!*", advice: ADVICE.false },
  "partly-false": { title: "⚠️ *Careful, parts of this story are wrong*", advice: ADVICE["partly-false"] },
  unverified: { title: "🛑 *Not confirmed. Please don't forward this story*", advice: ADVICE.unverified },
  "mostly-true": { title: "👍 *This story's mostly real*", advice: ADVICE["mostly-true"] },
  true: { title: "🎉 *Good news, this story's real!*", advice: ADVICE.true },
};

/** `pix`: DailyMattr posts on the same news as the article (for a DailyMattr
 * link, its own post); the reply leads with the closest one. `story`: the
 * news told in a few lines; given for real news only. `related`: other
 * DailyMattr stories on this news or its topic. */
export function linkCheckReply(
  report: NewsCheckResult,
  replyTo?: string,
  pix: PixMatch[] = [],
  story?: string | null,
  related: PixMatch[] = [],
): ChatReply {
  const label = report.verdict.label;
  const pct = percentOf(label, report.claims);
  const fc = debunker(report);
  // A genuine article on a recognised outlet's own site that no one else has
  // covered yet (lib/news-check.ts): real news, but not cross-checked.
  const publisher = report.verdict.basis === "trusted-outlet" ? (report.verdict.publisher ?? "a trusted outlet") : null;
  const open = publisher
    ? {
        title: `👍 *This is real news from ${publisher}*`,
        advice: `👍 Go ahead, it's safe to share. The details come from ${publisher}'s own reporting.`,
      }
    : LINK_OPENING[label];
  const head = publisher ? `✅ *REAL NEWS* · from *${publisher}*` : verdictLine(label, pct, fc?.by ?? null);
  const real = isConfirmed(label) || Boolean(publisher);
  const reportedBy = real
    ? outletNames(report.sources.filter((s) => !s.primary && !/dailymattr/i.test(s.source)).map((s) => s.source))
    : "";
  const factCheck = fc ? report.factChecks.find((f) => f.storyIs !== "unclear" && isPublicUrl(f.url)) : undefined;
  const messages = [
    message(
      [
        `${head}\n${open.title}`,
        `📰 _${report.headline}_`,
        report.verdict.reason,
        reportedBy && `📰 You'll also find it on ${reportedBy}.`,
        factCheck && `🔍 Here's their fact-check: ${factCheck.url}`,
        open.advice,
      ]
        .filter(Boolean)
        .join("\n\n"),
      [],
      replyTo,
    ),
  ];

  // 2. DailyMattr: real news told in a few lines inside the DailyMattr card;
  //    otherwise the DailyMattr story on this news, when there is one.
  const lead = leadStory(pix);
  if (story) messages.push(...storyMessages(story, lead));
  else if (lead) messages.push(dailyMattrCard(lead, LEAD_INTRO[label]));

  // 3. More from DailyMattr.
  const more = moreFromDailyMattr([...pix, ...related], lead, "📰", label === "unverified" && !publisher);
  if (more) messages.push(more);

  // Every source, for the API's `check.sources`: Asianet Newsable,
  // fact-checkers, other outlets, other DailyMattr posts.
  const sources = [
    ...report.sources
      .filter((s) => !s.primary && isAsianet(s.url, s.source))
      .map((s) => ({ title: s.title || s.source, source: s.source, url: s.url, kind: "outlet" as const })),
    ...report.factChecks
      .filter((f) => f.storyIs !== "unclear")
      .map((f) => ({ title: f.title, source: f.by, url: f.url, kind: "fact-check" as const })),
    ...report.sources
      .filter((s) => !s.primary)
      .map((s) => ({ title: s.title || s.source, source: s.source, url: s.url, kind: "outlet" as const })),
    ...pix
      .filter((p) => p.id !== lead?.id && dailyMattrUrl(p))
      .map((p) => ({ title: p.headline, source: "DailyMattr", url: dailyMattrUrl(p)!, kind: "dailymattr" as const })),
  ].filter((s, i, all) => all.findIndex((t) => t.url === s.url) === i);

  return {
    kind: "check",
    messages,
    check: {
      input: "link",
      verdict: label,
      verdictWord: WORD[label],
      ...pct,
      reason: report.verdict.reason,
      claim: report.headline,
      topic: null,
      fakeCaught: isFake(label),
      factScore: report.scored ? report.score : null,
      fakePercent: report.claims.length
        ? Math.round(
            (100 * report.claims.filter((c) => c.verdict === "contradicted" || c.verdict === "unsupported").length) /
              report.claims.length,
          )
        : null,
      sources: [
        ...(lead ? [{ title: lead.headline, source: "DailyMattr", url: dailyMattrUrl(lead)!, kind: "dailymattr" as const }] : []),
        ...sources,
      ],
      dailyMattr: dailyMattrInfo(lead),
      checkedAt: report.checked_at,
      cached: Boolean(report.cached),
    },
  };
}
