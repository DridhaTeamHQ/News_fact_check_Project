/* The chat bot's types and fixed wording, shared by the API (lib/chat-reply.ts)
 * and the web demo (components/text-checker.tsx). No server-only imports. */

import type { VerdictLabel } from "./verdict";

export const BOT_NAME = "NIA";
/** The assistant's full name, shown beside its logo at the top of the chat. */
export const BOT_TITLE = `${BOT_NAME} - Your AI Assistant`;

export const WELCOME_TEXT = `Hi there 👋 I'm *${BOT_NAME}*, your friendly fact-checker from DailyMattr.\n\nGot a forward that seems a bit off? Just send it to me, or paste a news link, and I'll tell you if it's *real or fake* in about a minute ✅❌`;

export const CHECK_FAILED = "😓 Sorry, something went wrong on my side. Could you try again in a minute?";

export type ChatButton = {
  label: string; // at most 20 characters (WhatsApp's limit for a link button)
  url: string;
};

/** An article on the checked news. */
export type ChatSource = { title: string; source: string; url: string };

export type ChatMessage = {
  text: string;
  /** Send as a reply to this message (the reader's WhatsApp message id). */
  replyTo?: string;
  /** Link buttons. WhatsApp's Cloud API allows one link button per message:
   * send the first as a button and the rest as text, or use `plainText`. */
  buttons?: ChatButton[];
  /** `text` with the buttons written out as links, for senders that can't
   * show buttons. Present only when there are buttons. */
  plainText?: string;
  /** A picture to show with the message (the DailyMattr post's photo): send
   * it as the message's image header. */
  image?: string;
  /** On the message that lists the other articles: every one of them (`text`
   * and `buttons` carry the first three). A chat that can fold a list shows
   * `label` with a down arrow in place of the text and buttons, and the whole
   * list once it is opened; `open` means it starts opened. Others ignore it. */
  sources?: { label: string; items: ChatSource[]; open?: boolean };
};

export type ChatCheck = {
  input: "message" | "link";
  verdict: VerdictLabel;
  verdictWord: string; // "False", "Partly false", "Unverified", "Mostly true", "True"
  /** The percentage shown with the verdict, e.g. 100 with percentOf "fake":
   * "100% fake". Share of the checked claims; null when nothing was checkable. */
  percent: number | null;
  percentOf: "fake" | "true" | "confirmed" | null;
  reason: string; // one plain sentence
  claim: string; // the message's main claim, or the article's headline
  topic: string | null;
  /** The reader caught fake news (verdict false or partly false). */
  fakeCaught: boolean;
  factScore: number | null; // 0–100
  fakePercent: number | null; // share of claims false or reported nowhere
  sources: { title: string; source: string; url: string; kind: "dailymattr" | "fact-check" | "outlet" }[];
  /** The DailyMattr post on this same news, when there is one: the reply
   * leads with it. */
  dailyMattr: { title: string; url: string; image: string | null } | null;
  checkedAt: string;
  cached: boolean;
};

/** A follow-up question about the checked news, e.g. "Explain like I'm 5".
 * Send it back as `{ "type": "question", "questionId": id }`. Sized for a
 * WhatsApp list message: title up to 24 characters, description up to 72,
 * id up to 200. */
export type ChatQuestion = { id: string; title: string; description: string };

/** The WhatsApp list message's button text (up to 20 characters). */
export const QUESTIONS_BUTTON = "Ask about this news";
export const QUESTIONS_PROMPT = "Curious to know more? Pick a question 👇";

export type ChatReply = {
  kind: "welcome" | "check" | "answer" | "not-news" | "unsupported" | "error";
  messages: ChatMessage[];
  check?: ChatCheck;
  /** Follow-up questions about this news, answered from its own sources only.
   * Sent once, on `check` replies; answers don't repeat them. */
  questions?: ChatQuestion[];
};

/** The request body of the chat API (and the web demo's route). */
export type ChatRequest = {
  type?: string; // "text" (default), "welcome", "question", or a WhatsApp media type: "image", "video", …
  /** The message. With type "question" (optional): the forward or link the
   * question is about, checked again if the server no longer has that news. */
  text?: string;
  messageId?: string;
  /** Who is chatting (their WhatsApp number): typed questions are answered
   * about their last checked news, until they send new news. */
  userId?: string;
  questionId?: string; // with type "question": a ChatQuestion id
  force?: boolean;
};

/** A DailyMattr story on a topic near the checked news, for the site's
 * "related stories" row. */
export type RelatedPix = {
  id: string;
  headline: string;
  image: string | null;
  category: string | null;
  publishedAt: string | null;
  url: string;
  excerpt: string;
  sameStory: boolean;
  /** On the same or a nearby topic; false: only the same broad subject. */
  close: boolean;
};

/** One claim from the checked news and how the sources bear it out:
 * supported (true), partially-supported (partly true), contradicted (false)
 * or unsupported (no source reports it). `evidence`: the source's own words. */
export type PageClaim = {
  claim: string;
  verdict: "supported" | "partially-supported" | "contradicted" | "unsupported";
  evidence: string | null;
  /** The article `evidence` is quoted from, when it could be traced. */
  source: { title: string; source: string; url: string } | null;
};

/** For news that isn't true: what is actually true, from the sources only.
 * `headline`: one plain sentence ("No demonetisation of ₹500 notes has been
 * announced."); `points`: the facts, each with the source it comes from when
 * known; `advice`: what the reader should do. */
export type Correction = {
  headline: string | null;
  points: { text: string; source: { title: string; source: string; url: string } | null }[];
  advice: string[];
};

/** The home page's fact-check box (/api/nia). */
export type PageCheck = {
  reply: ChatReply;
  /** Real news only: the news told in a few lines. */
  story: string | null;
  /** DailyMattr stories on the same or a nearby topic, closest first. Looser
   * than the chat's list: "what else have we covered around this". */
  related: RelatedPix[];
  /** Every checked claim, in the order the news makes them. */
  claims: PageClaim[];
  /** False, partly false or unconfirmed news: what is actually true. Null
   * for true news (its story is in `story`). */
  correction: Correction | null;
  /** Other ways to see this news ("Opposite sides", "Re-summarise", …):
   * question ids, answered by the chat API's `{ type: "question" }`. */
  views: ChatQuestion[];
};
