import { after } from "next/server";
import { respond } from "@/lib/chat";
import { CHECK_FAILED } from "@/lib/chat-text";
import {
  downloadMedia,
  failedDeliveries,
  markRead,
  masked,
  parseWebhook,
  sendConfigured,
  sendQuestionList,
  sendReply,
  sendText,
  verifyWebhook,
  type Incoming,
} from "@/lib/pinnacle";
import { sharedStoreConfigured } from "@/lib/shared-store";
import { endWork, firstTime, lastChecked, setLastChecked, startWork, withinHourlyLimit } from "@/lib/whatsapp-state";

/* Pinnacle's callback URL: every WhatsApp message a person sends to the
 * number arrives here. Register https://<domain>/api/whatsapp/pinnacle with
 * the custom header `x-nia-token: <PINNACLE_WEBHOOK_TOKEN>` (or append
 * ?token=<PINNACLE_WEBHOOK_TOKEN> to the URL). The same number sends
 * promotions: replies to those and opt-outs are skipped (lib/pinnacle.ts).
 * The request is answered 200 at once; the check (30–70 seconds) runs after
 * the response, and the replies go back through Pinnacle's send API
 * (lib/pinnacle.ts). Needs one long-running server process: see docs/chat-api.md. */

/** Room for a new check plus sending its replies. */
export const maxDuration = 300;

/** A message whose reply isn't ready by then gets "Checking this…" first. */
const ACK_AFTER_MS = 4000;

const CHECKING = "🔍 On it! Give me about a minute to check this for you…";
const BUSY = "⏳ Hang on, I'm still checking your last message! Send this one again once I've replied 🙏";
const TOO_MANY = "🙏 You've sent quite a few messages this hour. Take a short break and try again a little later.";

const hourlyLimit = () => Number(process.env.WHATSAPP_HOURLY_LIMIT) || 30;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const logError = (what: string) => (err: unknown) =>
  console.error(`[whatsapp] ${what}`, err instanceof Error ? err.message : err);

/** Answer one message: dedupe, rate-limit, run NIA, send the replies in order. */
async function handle(m: Incoming): Promise<void> {
  if (!(await firstTime(m.messageId))) return; // a retried callback, or one another copy took
  if (!(await withinHourlyLimit(m.from, hourlyLimit()))) {
    await sendText(m.from, TOO_MANY, m.messageId).catch(logError("rate limit reply"));
    return;
  }
  if (!(await startWork(m.from))) {
    await sendText(m.from, BUSY, m.messageId).catch(logError("busy reply"));
    return;
  }
  const started = Date.now();
  try {
    await markRead(m.messageId);
    // A photo is fetched from Pinnacle first; one that can't be is answered
    // "couldn't open that photo" by respond().
    const photo = m.media
      ? await downloadMedia(m.media.id).catch((err) => {
          logError(`photo download for ${masked(m.from)}`)(err);
          return null;
        })
      : null;
    const work = respond({
      type: m.type,
      // A question goes with the news it is about, so it can be checked again
      // if this server no longer has that news.
      text: m.type === "question" ? ((await lastChecked(m.from)) ?? "") : m.text,
      questionId: m.questionId,
      userId: m.from,
      messageId: m.messageId,
      ...(m.media
        ? { image: { data: photo?.bytes.toString("base64") ?? "", mimeType: photo?.mimeType || m.media.mimeType } }
        : {}),
    });
    if (m.type === "text" || m.type === "image") {
      const ready = await Promise.race([work.then(() => true, () => true), sleep(ACK_AFTER_MS).then(() => false)]);
      if (!ready) await sendText(m.from, CHECKING).catch(logError("checking reply"));
    }
    const { reply, checkedText } = await work;
    if (reply.kind === "check") await setLastChecked(m.from, checkedText ?? m.text);
    // Each message on its own: one that fails doesn't stop the rest.
    let sent = 0;
    for (const [i, message] of reply.messages.entries()) {
      await sendReply(m.from, message).then(
        () => sent++,
        logError(`message ${i + 1} of ${reply.messages.length} to ${masked(m.from)}`),
      );
    }
    if (reply.questions?.length) await sendQuestionList(m.from, reply.questions).catch(logError("question list"));
    if (sent === 0) throw new Error("no message of the reply could be sent");
    console.log(
      `[whatsapp] ${masked(m.from)} ${m.type} → ${reply.kind}, sent ${sent}/${reply.messages.length} in ${Math.round((Date.now() - started) / 1000)}s`,
    );
  } catch (err) {
    logError(`reply to ${masked(m.from)}`)(err);
    await sendText(m.from, CHECK_FAILED, m.messageId).catch(logError("failure reply"));
  } finally {
    await endWork(m.from);
  }
}

/** A check that the URL is reachable and the token is right (send it as the
 * custom header or ?token=). */
export async function GET(request: Request) {
  if (!verifyWebhook(request)) return new Response("Forbidden", { status: 403 });
  return Response.json({
    ok: true,
    service: "NIA WhatsApp webhook",
    sending: sendConfigured(),
    sharedStore: sharedStoreConfigured(),
  });
}

export async function POST(request: Request) {
  if (!process.env.PINNACLE_WEBHOOK_TOKEN) {
    return Response.json({ error: "PINNACLE_WEBHOOK_TOKEN is not set in .env." }, { status: 503 });
  }
  if (!verifyWebhook(request)) return Response.json({ error: "Not authorised." }, { status: 401 });
  const raw = await request.text();

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Send a JSON body." }, { status: 400 });
  }

  // WhatsApp's reports of messages it couldn't deliver (ours, or the
  // promotions'): logged, so a reply that never arrives can be explained.
  for (const f of failedDeliveries(body)) {
    console.error(`[whatsapp] delivery failed to ${masked(f.to)} (${f.messageId.slice(-12)}): ${f.errors || "no reason given"}`);
  }

  const messages = parseWebhook(body);
  if (messages.length && !sendConfigured()) {
    console.error("[whatsapp] PINNACLE_PHONE_NUMBER_ID / PINNACLE_API_KEY not set: replies can't be sent");
  }
  for (const m of messages) {
    if (m.skip) console.log(`[whatsapp] ${masked(m.from)} ${m.skip}: left for promotions, not answered`);
    else after(() => handle(m));
  }
  return Response.json({ ok: true, received: messages.length });
}
