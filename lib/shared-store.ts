import "server-only";

/* A small key-value store shared by every copy of the app: Upstash Redis,
 * through its REST API (no client library). On Vercel several copies run at
 * once and restart often, each with its own memory; with this they share
 * finished checks, follow-up news and the WhatsApp bookkeeping.
 *
 * Settings (added by Vercel's Upstash integration, either naming works):
 *   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN, or
 *   KV_REST_API_URL / KV_REST_API_TOKEN
 * Without them, or if Redis doesn't answer, this falls back to this copy's
 * own memory, so nothing breaks; it is only shared less. Never throws. */

const PREFIX = "nia:";
const TIMEOUT_MS = 3000;
const MAX_MEMORY = 5000;

const url = () => (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").replace(/\/+$/, "");
const token = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

export const sharedStoreConfigured = () => Boolean(url() && token());

/* ---------- this copy's memory: the fallback ---------- */

type MemoryEntry = { value: string; until: number };
const g = globalThis as typeof globalThis & { __niaStore?: Map<string, MemoryEntry> };
const memory = (g.__niaStore ??= new Map<string, MemoryEntry>());

function memGet(key: string): string | null {
  const hit = memory.get(key);
  if (!hit) return null;
  if (Date.now() > hit.until) {
    memory.delete(key);
    return null;
  }
  return hit.value;
}

function memSet(key: string, value: string, ttlSec: number) {
  memory.delete(key); // re-insert so the oldest are dropped first
  memory.set(key, { value, until: Date.now() + ttlSec * 1000 });
  while (memory.size > MAX_MEMORY) memory.delete(memory.keys().next().value!);
}

/* ---------- Redis ---------- */

let warned = false;

/** One Redis command; undefined when Redis isn't set up or didn't answer. */
async function redis(command: (string | number)[]): Promise<unknown> {
  if (!sharedStoreConfigured()) return undefined;
  try {
    const res = await fetch(url(), {
      method: "POST",
      headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
      body: JSON.stringify(command.map(String)),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    if (!res.ok || !body || body.error) throw new Error(`${res.status} ${body?.error ?? ""}`.trim());
    warned = false;
    return body.result ?? null;
  } catch (err) {
    if (!warned) console.error("[store] Redis unavailable, using this server's memory:", err instanceof Error ? err.message : err);
    warned = true;
    return undefined;
  }
}

/* ---------- the store ---------- */

/** The JSON value saved under `key`, or null. */
export async function getJSON<T>(key: string): Promise<T | null> {
  const k = PREFIX + key;
  const shared = await redis(["GET", k]);
  const raw = typeof shared === "string" ? shared : shared === undefined ? memGet(k) : null;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Save `value` as JSON under `key` for `ttlSec` seconds. */
export async function setJSON(key: string, value: unknown, ttlSec: number): Promise<void> {
  const k = PREFIX + key;
  const raw = JSON.stringify(value);
  memSet(k, raw, ttlSec); // this copy also keeps it: quicker, and there if Redis goes away
  await redis(["SET", k, raw, "EX", ttlSec]);
}

export async function remove(key: string): Promise<void> {
  const k = PREFIX + key;
  memory.delete(k);
  await redis(["DEL", k]);
}

/** Take `key` for `ttlSec` seconds: true if no one held it (a message not
 * handled yet, a person with no check running). */
export async function claim(key: string, ttlSec: number): Promise<boolean> {
  const k = PREFIX + key;
  const shared = await redis(["SET", k, "1", "EX", ttlSec, "NX"]);
  if (shared !== undefined) return shared === "OK";
  if (memGet(k) !== null) return false;
  memSet(k, "1", ttlSec);
  return true;
}

/** Add one to the counter at `key` (kept `ttlSec` seconds from its first
 * count) and return the new count. */
export async function increment(key: string, ttlSec: number): Promise<number> {
  const k = PREFIX + key;
  const shared = await redis(["INCR", k]);
  if (typeof shared === "number") {
    if (shared === 1) await redis(["EXPIRE", k, ttlSec]);
    return shared;
  }
  const n = Number(memGet(k) ?? 0) + 1;
  const hit = memory.get(k);
  memSet(k, String(n), hit ? Math.max(1, Math.ceil((hit.until - Date.now()) / 1000)) : ttlSec);
  return n;
}
