import "server-only";
import { createHmac } from "node:crypto";

/* What the WhatsApp webhook keeps between messages, in this server's memory
 * (one long-running process: pm2 fork mode, not cluster):
 * - message ids already handled, so a webhook retry doesn't run a check twice;
 * - who has a message being worked on, so one person runs one check at a time;
 * - how many messages each person sent this hour (each check costs OpenAI credits);
 * - each person's last checked forward or link, sent along with a follow-up
 *   question so it can be checked again if the server has lost that news.
 * Numbers are never kept as is: only a keyed hash, as in lib/chat-followup.ts. */

const SEEN_TTL_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const LAST_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 5000;

const g = globalThis as typeof globalThis & {
  __waSeen?: Map<string, number>;
  __waBusy?: Set<string>;
  __waCounts?: Map<string, number[]>;
  __waLast?: Map<string, { at: number; text: string }>;
};
const seen = (g.__waSeen ??= new Map<string, number>());
const busy = (g.__waBusy ??= new Set<string>());
const counts = (g.__waCounts ??= new Map<string, number[]>());
const last = (g.__waLast ??= new Map<string, { at: number; text: string }>());

const key = (from: string) =>
  createHmac("sha256", process.env.CHAT_API_KEY || "nia-chat").update(`wa:${from}`).digest("base64url");

/** Drop the oldest entries once a map grows past its cap. */
function trim<K, V>(map: Map<K, V>) {
  while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value!);
}

/** True the first time a message id is seen (within the last hour). */
export function firstTime(messageId: string): boolean {
  const now = Date.now();
  const at = seen.get(messageId);
  if (at !== undefined && now - at < SEEN_TTL_MS) return false;
  seen.set(messageId, now);
  trim(seen);
  return true;
}

/** Claim the person's one slot; false while an earlier message is still being handled. */
export function startWork(from: string): boolean {
  const k = key(from);
  if (busy.has(k)) return false;
  busy.add(k);
  return true;
}

export function endWork(from: string) {
  busy.delete(key(from));
}

/** Count one message for the person; false when they are over `limit` this hour. */
export function withinHourlyLimit(from: string, limit: number): boolean {
  const k = key(from);
  const now = Date.now();
  const recent = (counts.get(k) ?? []).filter((t) => now - t < HOUR_MS);
  if (recent.length >= limit) {
    counts.set(k, recent);
    return false;
  }
  recent.push(now);
  counts.delete(k); // re-insert so the least recent people are dropped first
  counts.set(k, recent);
  trim(counts);
  return true;
}

/** Remember the forward or link this person just had checked. */
export function setLastChecked(from: string, text: string) {
  const k = key(from);
  last.delete(k);
  last.set(k, { at: Date.now(), text });
  trim(last);
}

/** The forward or link this person last had checked, for 24 hours. */
export function lastChecked(from: string): string | undefined {
  const hit = last.get(key(from));
  if (!hit || Date.now() - hit.at > LAST_TTL_MS) return undefined;
  return hit.text;
}
