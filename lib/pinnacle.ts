import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { QUESTIONS_BUTTON, QUESTIONS_PROMPT, type ChatMessage, type ChatQuestion } from "./chat-text";

/* The only Pinnacle-specific code: reading Pinnacle's callback and sending
 * replies through Pinnacle's Partners API (Pinbot).
 *
 * Pinnacle relays Meta's WhatsApp Cloud API webhook payload unchanged
 * ("Pinnacle WhatsApp Solution Cloud Callback API V3"), for every incoming
 * message and every outgoing message's status on the number, promotions
 * included. Replies go to POST https://partnersv1.pinbot.ai/v3/{phone_number_id}/messages
 * with an `apikey` header and Cloud API message bodies ("Pinnacle Partners API
 * Documentation Version 3"). The webhook is registered with POST …/setwebhook,
 * whose custom `headers` Pinnacle sends with every callback: see
 * scripts/pinnacle-webhook.mjs.
 *
 * Settings (.env):
 *   PINNACLE_PHONE_NUMBER_ID the number's phone_number_id (from Pinnacle's panel)
 *   PINNACLE_API_KEY         the number's WABA API key (the one used for promotions)
 *   PINNACLE_API_URL         optional, default https://partnersv1.pinbot.ai/v3
 *   PINNACLE_WEBHOOK_TOKEN   a long random secret, registered as a custom header
 *                            Pinnacle sends with every callback (or put in the
 *                            callback URL as ?token=…)
 *   PINNACLE_WEBHOOK_HEADER  the custom header's name (default x-nia-token)
 *   PINNACLE_DRY_RUN         "true": log replies instead of sending them (testing) */

/** One message a person sent, ready for respond() in lib/chat.ts. */
export type Incoming = {
  from: string; // the sender's WhatsApp number (wa_id)
  messageId: string;
  type: string; // "text", "question", or a media type ("image", …)
  text: string;
  questionId?: string;
  /** A photo: its media id (download it with downloadMedia), type and caption. */
  media?: { id: string; mimeType: string; caption: string };
  /** Not for NIA: the number also sends promotions, and replies to them
   * (template buttons, other buttons, STOP and the like) are left to the
   * promotions side. Skipped messages are not answered or marked read. */
  skip?: "promotion-reply" | "opt-out";
};

/** A whole message asking to stop receiving messages. */
const OPT_OUT =
  /^\s*(stop|stop (all|promotions?|messages?|msgs?)|unsubscribe|opt[\s-]?out|remove me|no more (messages|msgs)|don'?t message me)\s*[.!]*\s*$/i;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** WhatsApp's reports of messages it could not deliver (`statuses` with
 * status "failed"), for the logs: why a reply never reached the reader. */
export function failedDeliveries(body: unknown): { to: string; messageId: string; errors: string }[] {
  const b = obj(body);
  const values = b.entry
    ? arr(b.entry).flatMap((e) => arr(obj(e).changes).map((c) => obj(obj(c).value)))
    : [b];
  return values.flatMap((value) =>
    arr(value.statuses)
      .map(obj)
      .filter((s) => str(s.status).toLowerCase() === "failed")
      .map((s) => ({
        to: str(s.recipient_id),
        messageId: str(s.id ?? s.Id),
        errors: arr(s.errors)
          .map(obj)
          .map((e) => [e.code, e.title, obj(e.error_data).details ?? e.message].filter(Boolean).join(" · "))
          .join("; "),
      })),
  );
}

/** Media WhatsApp can send; respond() answers these with "coming soon" or
 * "I can check text messages and news links". */
const MEDIA = new Set(["image", "video", "audio", "voice", "document", "sticker", "location", "contacts"]);

/** The messages in a callback. Delivery and read updates (`statuses`),
 * reactions and system messages carry nothing to answer, and are skipped. */
export function parseWebhook(body: unknown): Incoming[] {
  const b = obj(body);
  // The Cloud API shape: entry[].changes[].value; also accept `value` on its own.
  const values = b.entry
    ? arr(b.entry).flatMap((e) => arr(obj(e).changes).map((c) => obj(obj(c).value)))
    : [b];
  const out: Incoming[] = [];
  for (const value of values) {
    const meta = obj(value.metadata);
    const ownNumber = str(meta.display_phone_number ?? meta.Display_phone_number).replace(/\D/g, "");
    for (const raw of arr(value.messages)) {
      const m = obj(raw);
      const from = str(m.from);
      // Pinnacle's own text sample spells it "Id".
      const messageId = str(m.id ?? m.Id);
      const type = str(m.type);
      if (!from || !messageId) continue;
      if (ownNumber && from.replace(/\D/g, "") === ownNumber) continue; // never answer ourselves
      if (type === "text") {
        const text = str(obj(m.text).body);
        out.push({ from, messageId, type: "text", text, ...(OPT_OUT.test(text) ? { skip: "opt-out" as const } : {}) });
      } else if (type === "interactive") {
        const i = obj(m.interactive);
        const reply = obj(i.list_reply ?? i.button_reply);
        const id = str(reply.id);
        // A row from NIA's question list. NIA sends no other list or reply
        // buttons, so any other one answers a promotion.
        if (id.startsWith("q:")) out.push({ from, messageId, type: "question", text: "", questionId: id });
        else out.push({ from, messageId, type: "text", text: str(reply.title), skip: "promotion-reply" });
      } else if (type === "button") {
        // A quick-reply button on a template message: NIA sends no templates.
        out.push({ from, messageId, type: "text", text: str(obj(m.button).text), skip: "promotion-reply" });
      } else if (type === "image") {
        const image = obj(m.image);
        const id = str(image.id);
        const caption = str(image.caption);
        out.push({
          from,
          messageId,
          type,
          text: caption,
          ...(id ? { media: { id, mimeType: str(image.mime_type) || "image/jpeg", caption } } : {}),
        });
      } else if (MEDIA.has(type)) {
        out.push({ from, messageId, type, text: "" });
      }
      // reaction, system, unsupported, …: nothing to answer
    }
  }
  return out;
}

const sameSecret = (given: string, expected: string) => {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return expected.length > 0 && timingSafeEqual(a, b);
};

/** The header Pinnacle sends the secret in: set as one of the custom
 * `headers` when the webhook is registered. */
const tokenHeader = () => process.env.PINNACLE_WEBHOOK_HEADER || "x-nia-token";

/** The callback comes from Pinnacle: the secret token in the custom header
 * registered with the webhook, or in the callback URL as ?token=. Pinnacle
 * doesn't sign callbacks. */
export function verifyWebhook(request: Request): boolean {
  const expected = process.env.PINNACLE_WEBHOOK_TOKEN ?? "";
  return (
    sameSecret(request.headers.get(tokenHeader()) ?? "", expected) ||
    sameSecret(new URL(request.url).searchParams.get("token") ?? "", expected)
  );
}

export const dryRun = () => process.env.PINNACLE_DRY_RUN === "true";

const sendUrl = () => {
  const id = process.env.PINNACLE_PHONE_NUMBER_ID;
  const base = (process.env.PINNACLE_API_URL || "https://partnersv1.pinbot.ai/v3").replace(/\/+$/, "");
  return id ? `${base}/${encodeURIComponent(id)}/messages` : null;
};

export const sendConfigured = () => dryRun() || Boolean(sendUrl() && process.env.PINNACLE_API_KEY);

/** A number with its middle hidden, for logs. */
export const masked = (n: string) => (n.length > 6 ? `${n.slice(0, 4)}…${n.slice(-2)}` : "…");

class SendError extends Error {}

/** POST one Cloud API message body to Pinnacle. Throws SendError when it is
 * refused; `timeoutMs`: longer for messages with a photo, which Pinnacle may
 * fetch before it answers. */
async function post(payload: Obj, timeoutMs = 15_000): Promise<void> {
  const body: Obj = { messaging_product: "whatsapp", ...payload };
  if (dryRun()) {
    console.log(`[whatsapp] dry run → ${JSON.stringify(body.to ? { ...body, to: masked(str(body.to)) } : body)}`);
    return;
  }
  const url = sendUrl();
  const apiKey = process.env.PINNACLE_API_KEY;
  if (!url || !apiKey) throw new SendError("PINNACLE_PHONE_NUMBER_ID or PINNACLE_API_KEY is not set");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok || refused(text)) throw new SendError(`send failed: ${res.status} ${text.slice(0, 300)}`);
}

/** Pinnacle reports some failures (a wrong API key, for one) as HTTP 200 with
 * {"status":"FAILED","message":…} in the body. */
export function refused(text: string): boolean {
  try {
    const b = obj(JSON.parse(text));
    return /^fail/i.test(str(b.status)) || Boolean(b.error);
  } catch {
    return false;
  }
}

const TEXT_MAX = 4096; // a text message's body
const BODY_MAX = 1024; // an interactive message's body

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** Send plain text, as a reply to `replyTo` when given. */
export async function sendText(to: string, text: string, replyTo?: string, previewUrl = false): Promise<void> {
  await post({
    recipient_type: "individual",
    to,
    type: "text",
    text: { body: clip(text, TEXT_MAX), preview_url: previewUrl },
    ...(replyTo ? { context: { message_id: replyTo } } : {}),
  });
}

/** Send one of NIA's replies. One link button (the DailyMattr card, with its
 * photo) goes as a call-to-action link message; several buttons, or an
 * interactive message Pinnacle refuses, go as `plainText` with the links
 * written out. */
export async function sendReply(to: string, m: ChatMessage): Promise<void> {
  const button = m.buttons?.length === 1 ? m.buttons[0] : null;
  if (button && m.text.length <= BODY_MAX) {
    try {
      await post({
        recipient_type: "individual",
        to,
        type: "interactive",
        interactive: {
          type: "cta_url",
          ...(m.image ? { header: { type: "image", image: { link: m.image } } } : {}),
          body: { text: m.text },
          action: { name: "cta_url", parameters: { display_text: button.label, url: button.url } },
        },
        ...(m.replyTo ? { context: { message_id: m.replyTo } } : {}),
      }, m.image ? 40_000 : 15_000);
      return;
    } catch (err) {
      // Refused, or no answer in time (a slow photo fetch): the same reply as
      // text, with its link written out. A timed-out card may still arrive,
      // so the reader may see both; better than neither.
      console.error("[whatsapp] link button not sent, sending plain text", err instanceof Error ? err.message : err);
    }
  }
  const links = Boolean(m.buttons?.length);
  await sendText(to, links && m.plainText ? m.plainText : m.text, m.replyTo, links);
}

/** The follow-up questions, as a list message. */
export async function sendQuestionList(to: string, questions: ChatQuestion[]): Promise<void> {
  await post({
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: QUESTIONS_PROMPT },
      action: {
        button: QUESTIONS_BUTTON,
        sections: [
          {
            title: "Questions",
            rows: questions.slice(0, 10).map((q) => ({
              id: q.id.slice(0, 200),
              title: clip(q.title, 24),
              description: clip(q.description, 72),
            })),
          },
        ],
      },
    },
  });
}

const MEDIA_MAX_BYTES = 10 * 1024 * 1024;

/** A photo someone sent, from Pinnacle: POST …/downloadMedia/{id} answers with
 * the file itself. Throws when it can't be fetched. */
export async function downloadMedia(mediaId: string): Promise<{ bytes: Buffer; mimeType: string }> {
  const id = process.env.PINNACLE_PHONE_NUMBER_ID;
  const apiKey = process.env.PINNACLE_API_KEY;
  if (!id || !apiKey) throw new Error("PINNACLE_PHONE_NUMBER_ID or PINNACLE_API_KEY is not set");
  const base = (process.env.PINNACLE_API_URL || "https://partnersv1.pinbot.ai/v3").replace(/\/+$/, "");
  const res = await fetch(
    `${base}/downloadMedia/${encodeURIComponent(mediaId)}?phone_number_id=${encodeURIComponent(id)}`,
    { method: "POST", headers: { apikey: apiKey }, signal: AbortSignal.timeout(30_000) },
  );
  const mimeType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!res.ok || /json|text/.test(mimeType)) {
    throw new Error(`media download failed: ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0) throw new Error("media download failed: empty file");
  if (bytes.length > MEDIA_MAX_BYTES) throw new Error(`media too large: ${bytes.length} bytes`);
  return { bytes, mimeType };
}

/** Mark the person's message read and show the typing indicator. Never throws. */
export async function markRead(messageId: string): Promise<void> {
  // Pinnacle documents the read receipt but not Meta's typing indicator: if a
  // read with the indicator is refused, send plain reads from then on.
  if (typingIndicator) {
    try {
      await post({ status: "read", message_id: messageId, typing_indicator: { type: "text" } });
      return;
    } catch (err) {
      if (!(err instanceof SendError) || /authenticat|unauthori[sz]ed|\b401\b/i.test(err.message)) {
        console.error("[whatsapp] mark read", err instanceof Error ? err.message : err); // network: not the indicator's fault
        return;
      }
      typingIndicator = false;
      console.error("[whatsapp] typing indicator refused, sending plain read receipts", err.message);
    }
  }
  try {
    await post({ status: "read", message_id: messageId });
  } catch (err) {
    console.error("[whatsapp] mark read", err instanceof Error ? err.message : err);
  }
}

let typingIndicator = true;
