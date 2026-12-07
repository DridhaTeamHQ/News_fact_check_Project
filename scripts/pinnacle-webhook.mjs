// Shows or sets the WhatsApp number's webhook at Pinnacle (Partners API v3,
// "SetWebhook" / "GetWebhook"). Run from the project folder:
//
//   node --env-file=.env scripts/pinnacle-webhook.mjs get
//   node --env-file=.env scripts/pinnacle-webhook.mjs set https://<domain>/api/whatsapp/pinnacle
//
// `set` registers the URL with the custom header PINNACLE_WEBHOOK_HEADER
// (default x-nia-token) = PINNACLE_WEBHOOK_TOKEN, which Pinnacle then sends
// with every callback. A number has ONE webhook: `set` replaces the current
// one, so it stops if a different URL is already set, unless --replace is given.
//
// Needs PINNACLE_PHONE_NUMBER_ID, PINNACLE_API_KEY and (for set)
// PINNACLE_WEBHOOK_TOKEN in .env. Never prints the key or the token.

const [command, url, ...flags] = process.argv.slice(2);
const replace = flags.includes("--replace") || url === "--replace";
const base = (process.env.PINNACLE_API_URL || "https://partnersv1.pinbot.ai/v3").replace(/\/+$/, "");
const id = process.env.PINNACLE_PHONE_NUMBER_ID;
const apikey = process.env.PINNACLE_API_KEY;
const header = process.env.PINNACLE_WEBHOOK_HEADER || "x-nia-token";
const token = process.env.PINNACLE_WEBHOOK_TOKEN;

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** getwebhook answers with a list of one webhook. */
const first = (w) => (Array.isArray(w) ? w[0] : w);

/** The webhook as Pinnacle reports it, with header values hidden. */
const shown = (list) => {
  const w = first(list);
  return {
  webhook_url: w?.webhook_url ?? null,
    headers: Object.fromEntries(Object.entries(w?.headers ?? {}).map(([k, v]) => [k, v ? "(set)" : v])),
  };
};

async function call(path, method, body) {
  const res = await fetch(`${base}/${encodeURIComponent(id)}/${path}`, {
    method,
    headers: { apikey, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  // Pinnacle reports some failures (a wrong API key, for one) as HTTP 200
  // with {"status":"FAILED","message":…} in the body.
  const refused = /^fail/i.test(String(json?.status ?? "")) || Boolean(json?.error);
  // getwebhook on a number with none set: 404 "No callback URL found".
  if (path === "getwebhook" && res.status === 404 && /no callback url/i.test(text)) return { webhook_url: null, headers: {} };
  if (!res.ok || refused) throw new Error(`${method} ${path} failed: ${res.status} ${(json?.message ?? text).toString().slice(0, 300)}`);
  return json ?? text;
}

if (!id || !apikey) fail("Set PINNACLE_PHONE_NUMBER_ID and PINNACLE_API_KEY in .env first.");

try {
if (command === "get") {
  console.log(JSON.stringify(shown(await call("getwebhook", "GET")), null, 2));
} else if (command === "set") {
  if (!url || !/^https:\/\/[^\s/]+\/\S*$/.test(url)) fail("Give the webhook's full https:// URL, e.g. https://<domain>/api/whatsapp/pinnacle");
  if (!token || token.length < 24) fail("Set PINNACLE_WEBHOOK_TOKEN in .env to a long random value (24+ characters) first.");
  const current = await call("getwebhook", "GET").catch(() => null);
  const currentUrl = current && typeof current === "object" ? first(current)?.webhook_url : null;
  if (currentUrl && currentUrl !== url && !replace) {
    console.log("This number already has a webhook:");
    console.log(JSON.stringify(shown(current), null, 2));
    fail("Setting ours would replace it and that system would stop getting callbacks. Check it's unused, then run again with --replace.");
  }
  const result = await call("setwebhook", "POST", { webhook_url: url, headers: { [header]: token } });
  console.log(JSON.stringify(result, null, 2));
  console.log("Now:", JSON.stringify(shown(await call("getwebhook", "GET")), null, 2));
} else {
  fail("Usage: node --env-file=.env scripts/pinnacle-webhook.mjs get | set <https-url> [--replace]");
}
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
