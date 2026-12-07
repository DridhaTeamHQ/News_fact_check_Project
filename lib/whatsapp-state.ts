import "server-only";
import { createHmac } from "node:crypto";
import { claim, getJSON, increment, remove, setJSON } from "./shared-store";

/* What the WhatsApp webhook keeps between messages, in the shared store
 * (lib/shared-store.ts: Redis, shared by every copy of the app; this copy's
 * memory without it):
 * - message ids already handled, so a webhook retry, or the same callback
 *   reaching two copies, doesn't run a check twice;
 * - who has a message being worked on, so one person runs one check at a time;
 * - how many messages each person sent this hour (each check costs OpenAI credits);
 * - each person's last checked forward or link, sent along with a follow-up
 *   question so it can be checked again if that news is no longer saved.
 * Numbers are never kept as is: only a keyed hash, as in lib/chat-followup.ts. */

const SEEN_TTL_S = 60 * 60;
const BUSY_TTL_S = 5 * 60; // longer than any check, so a crashed one frees the slot
const HOUR_S = 60 * 60;
const LAST_TTL_S = 24 * 60 * 60;

const key = (from: string) =>
  createHmac("sha256", process.env.CHAT_API_KEY || "nia-chat").update(`wa:${from}`).digest("base64url");

/** True the first time a message id is seen (within the last hour). */
export function firstTime(messageId: string): Promise<boolean> {
  return claim(`wa:seen:${messageId}`, SEEN_TTL_S);
}

/** Claim the person's one slot; false while an earlier message is still being handled. */
export function startWork(from: string): Promise<boolean> {
  return claim(`wa:busy:${key(from)}`, BUSY_TTL_S);
}

export function endWork(from: string): Promise<void> {
  return remove(`wa:busy:${key(from)}`);
}

/** Count one message for the person; false when they are over `limit` this
 * clock hour. */
export async function withinHourlyLimit(from: string, limit: number): Promise<boolean> {
  const hour = Math.floor(Date.now() / (HOUR_S * 1000));
  return (await increment(`wa:count:${key(from)}:${hour}`, HOUR_S)) <= limit;
}

/** Remember the forward or link this person just had checked. */
export function setLastChecked(from: string, text: string): Promise<void> {
  return setJSON(`wa:last:${key(from)}`, text, LAST_TTL_S);
}

/** The forward or link this person last had checked, for 24 hours. */
export async function lastChecked(from: string): Promise<string | undefined> {
  return (await getJSON<string>(`wa:last:${key(from)}`)) ?? undefined;
}
