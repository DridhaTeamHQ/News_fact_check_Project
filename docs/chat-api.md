# NIA chat API (WhatsApp bot backend)

One endpoint. Your WhatsApp bot posts the message a person sent; the API answers with the bot's replies, ready to send, plus the check result as data. The web demo at `/verify` shows exactly these replies.

```
POST /api/v1/chat
Authorization: Bearer <CHAT_API_KEY>      (or  X-API-Key: <CHAT_API_KEY>)
Content-Type: application/json
```

`CHAT_API_KEY` is set in `.env` (see `.env.example`). Without the right key the API answers `401`.

## Request

| Field       | Type    | Notes |
|-------------|---------|-------|
| `text`      | string  | The message text. Up to 5,000 characters. |
| `type`      | string  | `"text"` (default), `"welcome"`, `"question"` (a follow-up question, see below), or the WhatsApp message type for media: `"image"`, `"video"`, `"audio"`, `"document"`, `"sticker"`, … |
| `image`     | object  | With `type: "image"`: the photo, as `{ "data": "<base64>", "mimeType": "image/jpeg" }` (JPEG, PNG, WebP or GIF, up to about 10 MB). Send its caption, if any, in `text`. |
| `questionId`| string  | With `type: "question"`: the `id` of the question the person picked. Optionally send the news it is about in `text` (the forward or link that was checked): if the server no longer has that news, it is checked again and the question still gets its answer. |
| `userId`    | string  | Recommended. Who is chatting: the sender's WhatsApp number (`wa_id`). With it, NIA remembers the person's latest news and answers their typed questions about it (see "Conversation memory"). Without it, every message stands alone. |
| `messageId` | string  | Optional. The WhatsApp message id (`wamid…`). The first reply comes back with `replyTo` set to it, so you can send it as a reply to the person's message. |
| `force`     | boolean | Optional. `true` checks again instead of using a result saved in the last 6 hours. |

What the API does with it:

| The person sent                                  | Reply `kind`  |
|--------------------------------------------------|---------------|
| A greeting (`hi`, `hello`, `start`, `help`, …), an empty message, or `type: "welcome"` | `welcome`: the NIA intro |
| A forward or any news text (15+ characters)      | `check`: the verdict with its percentage; for real news, the news itself and its articles |
| Only a news link (`https://…` or `www.…`)        | `check`: the article checked against other outlets |
| A photo (`type: "image"` with `image`)           | `check`: the claim read from the photo (a screenshot of a forward, a news card, a poster; any language, translated to English) is checked like a forward, and the first message opens with "Here's what I read in your photo". `not-news` when the photo makes no claim (a greeting, a selfie). Whether the picture itself is old or edited is not checked. |
| `type: "image"` without `image`, or a photo that can't be read | `error`: asks to send the photo again |
| Other media                                      | `unsupported`: "I can check text messages, photos and news links" |
| Something with no news in it                     | `not-news`: asks for a forward or a link |
| A link with no readable article                  | `error`: asks for the article's own page |
| `type: "question"` with a `questionId`           | `answer`: the answer |
| A question about news the server no longer has (and no `text` sent with it) | `error`: asks to send the news again |

## The replies

A checked message gets up to four messages:

**1. The verdict**, as a reply to the person's message. It opens with the verdict and a percentage, then one short paragraph and one tip:

```
❌ *FALSE* · *100% fake*

🎯 *Hey, you've spotted fake news!*

This forward is *not real*. No demonetisation of ₹500 notes has been announced. *News24Online* has fact-checked this.

✅ Don't forward this message.
```

The first line is one of:

| Verdict      | First line                    | N is the share of the message's claims that are… |
|--------------|-------------------------------|---------------------------------------------------|
| False        | `❌ *FALSE* · *N% fake*`       | false or reported nowhere |
| Partly false | `⚠️ *PARTLY FALSE* · *N% fake*` | false or reported nowhere |
| Unverified   | `❓ *UNVERIFIED* · *N% confirmed*` | confirmed by trusted sources (no percentage when none is) |
| Mostly true  | `✅ *MOSTLY TRUE* · *N% true*` | confirmed by trusted sources |
| True         | `✅ *TRUE* · *N% true*`        | confirmed by trusted sources |

When nothing in the message could be checked, the line has no percentage. When a fact-checker settled it but few claims were found false, the line says who instead, e.g. `❌ *FALSE* · debunked by PIB Fact Check`.

**2. The news itself (real news only)**: when the verdict is true or mostly true, the next message tells the news in 3 to 5 sentences, written from the sources' own words (the same evidence as the follow-up answers). Fake, partly false and unverified checks don't get it.

```
📰 *Here's the news*

Japan has expressed interest in securing a steady supply of rare earth minerals from Andhra Pradesh, India. A Japanese delegation led by Ambassador Keiichi Ono met with the Andhra Pradesh government to discuss this. …
```

**3. DailyMattr first**: when a DailyMattr post covers this same news, it gets a message of its own, before any other article. The message has the post's photo in `image` (send it as the image header), its headline, the start of the story, and a "Read on DailyMattr" button:

```
📲 *Read the full story on DailyMattr* 👇

*Piyush Goyal to visit Egypt on November 15–16 to strengthen trade, investment ties*

• Union Commerce Minister Piyush Goyal will visit Egypt on November 15–16 to strengthen trade and investment ties.
```

The intro depends on the verdict: "Read the full story on DailyMattr" (true), "Here's the real story on DailyMattr" (false), or "DailyMattr on this news" (unverified). This works for links too: a checked article is matched to DailyMattr's post on the same news, and a DailyMattr link leads with its own post. `check.dailyMattr` gives the post's `title`, `url` and `image`, or `null` when DailyMattr hasn't covered it.

**4. Then the articles**: up to 3 more headlines, each with a "Read" button. What counts depends on the verdict:

- **True / mostly true**: only this story's own coverage. That's other DailyMattr posts on it, then other outlets ("Also reported by 👇", or "Read the full story 👇" when DailyMattr hasn't covered it).
- **False, partly false, unverified**: only DailyMattr stories about the **exact thing the claim is about**: the same event, scheme, ban or decision, or an official denial or fact-check of it. One quick model call checks each candidate. A similar but different scheme, another state or the same general topic doesn't count. For example, "Tamil Nadu approves a state laptop scheme" is not shown for a fake "PM Free Laptop Yojana" forward.
- **Nothing related**: when no story qualifies, no news message is sent. The reply is just the verdict.

A checked **link** gets the same verdict line, the article's headline and a one-sentence reason, then (real news only) the news itself, then up to 3 other outlets' reports with Read buttons.

## Conversation memory

With a `userId`, the last news a person had checked is their **current news**, and messages they type about it are answered from it:

| The person sends (after a check)              | NIA                                               |
|-----------------------------------------------|---------------------------------------------------|
| "who is Piyush Goyal", "why is he going there?", "explain more", "is this real?" | `answer`: answered from the current news only |
| A short message ("why?", "and then?")         | `answer`: about the current news                  |
| A forward, a news link, or "Is it true that RBI banned ₹2000 notes?" | `check`: a new check, which becomes the current news |

- **Telling them apart:** a question-like message gets one quick model call to decide whether it's about the current news or a new claim. Anything with no news in it also goes to the current news.
- **New news replaces the old:** the earlier news is forgotten completely. Its question list then answers "send the news again".
- **Answers stay grounded:** they come only from that news's own evidence. If the news doesn't cover the question, NIA says so and suggests sending a forward or link to check.
- **Privacy and lifetime:** the person's number is never stored as is, only a keyed hash, in the server's memory, for 24 hours.

## Follow-up questions

A `check` reply for **real news** (verdict `true` or `mostly-true`) has 4 `questions` about that news: Tell me more about this · Explain like I'm 5 · Give me the 5 W's · Show me opposite sides. (The reply already tells the news itself.) Fake, partly false and unverified results get no questions (no `questions` field). Send them after the messages as a WhatsApp **list message**: body `"Want to know more? Pick a question 👇"`, button `"Ask about this news"`, one row per question (row `id` = question `id`, `title`, `description`).

When the person picks a row, WhatsApp sends your webhook `interactive.list_reply.id`. Post it back:

```json
{ "type": "question", "questionId": "q:eli5:WQSQjjkg34DQ", "messageId": "wamid…", "text": "<the forward or link that was checked>" }
```

`text` is optional. With it, a question about news the server no longer has (see below) checks that news again and answers, instead of asking the person to send it again. That takes about a second while the check is still saved, and as long as a new check otherwise.

The reply has `kind: "answer"` and one message with the answer. The questions are **not** sent again: the list message stays in the chat, and the person scrolls back up and taps it for another question (a WhatsApp list can be tapped any number of times).

```
🧒 *Explain like I'm 5*

*No*, the big boss in India is *not* giving free laptops to all students. But in one place called Tamil Nadu, the boss there is giving free laptops to some college kids. …
```

Answers are written by GPT (`OPENAI_API_KEY`, the same model as the fact check) from **that one news item only**: the checked message, the verdict and the sources' own words. They never bring in other news or facts from memory, and never contradict the verdict. An answer takes 2 to 6 seconds. The news story in a real-news reply is written the same way, and adds about that long to a new check.

Each check's evidence is kept in the server's memory for 24 hours. After that, or after a restart, a question sent without `text` gets `kind: "error"` asking the person to send the news again.

## Response

Always JSON with `kind` and `messages`. Send the messages in order.

```json
{
  "kind": "check",
  "messages": [
    {
      "text": "❌ *FALSE* · *100% fake*\n\n🎯 *Hey, you've spotted fake news!*\n\nThis forward is *not real*. …\n\n✅ Don't forward this message.",
      "replyTo": "wamid.HBgM…"
    },
    {
      "text": "📲 *Here's the real story on DailyMattr* 👇\n\n*<the DailyMattr headline on this exact news>*\n\n• <the start of the story>",
      "image": "https://…/pix-media/….png",
      "buttons": [
        { "label": "Read on DailyMattr", "url": "https://www.dailymattr.com/news/…-19316" }
      ],
      "plainText": "📲 *Here's the real story on DailyMattr* 👇\n\n…\n\n🔗 Read on DailyMattr\nhttps://www.dailymattr.com/news/…-19316"
    }
  ],
  "check": {
    "input": "message",
    "verdict": "false",
    "verdictWord": "False",
    "percent": 100,
    "percentOf": "fake",
    "reason": "…one plain sentence…",
    "claim": "PM Modi to announce demonetisation of ₹500 notes from midnight tomorrow",
    "topic": "finance",
    "fakeCaught": true,
    "factScore": 0,
    "fakePercent": 100,
    "sources": [{ "title": "…", "source": "News24Online", "url": "https://…", "kind": "fact-check" }],
    "checkedAt": "2026-11-14T07:42:14.037Z",
    "cached": false
  }
}
```

- `text` uses WhatsApp formatting (`*bold*`, `_italic_`), so it can be sent as is.
- `sources` (on the message that lists the other articles): `{ "label", "items": [{ "title", "source", "url" }], "open"? }`, every other article on the news, up to 10; `text` and `buttons` carry the first 3. A chat that can fold a list (the web demo) shows `label` with a down arrow in place of the text and buttons, and the whole list once it is opened (`open: true`: it starts opened). On WhatsApp, ignore it.
- `buttons`: up to 3 link buttons, each label 20 characters or fewer (WhatsApp's limit). `plainText` is the same message with the links written out, for when you send plain text.
- `check` is present only when `kind` is `"check"`.
  - `verdict`: `false`, `partly-false`, `unverified`, `mostly-true` or `true`.
  - `percent` and `percentOf` (`"fake"`, `"true"` or `"confirmed"`) are the numbers in the verdict line. Both are `null` when nothing was checkable, and for an unverified result with no claim confirmed.
  - `fakeCaught` is `true` when the verdict is `false` or `partly-false`.
  - `input` is `"message"` or `"link"`; `topic` is `null` for links.
- `questions` (on `check` replies only): `[{ "id", "title", "description" }]`, sized for a WhatsApp list (title ≤ 24 characters, description ≤ 72).

Status codes:

| Status | Meaning |
|--------|---------|
| `200`  | Messages to send (also for `not-news`, `unsupported` and `error` replies). |
| `502`  | The check itself failed. The body still has an apology in `messages` you can send, and you can retry. |
| `400`  | Bad body. |
| `401`  | Wrong or missing key. |
| `503`  | A key is missing from `.env`. |

## Timing

A new check takes **30–70 seconds**. The same forward again within 6 hours takes about a second. WhatsApp's webhook wants a quick `200`, so:

1. When the webhook receives the message, answer WhatsApp `200` at once and queue the work.
2. Mark the message read and show the typing indicator.
3. Call `POST /api/v1/chat` (allow a 120-second timeout).
4. Send each item in `messages`, in order.

## Sending with the WhatsApp Cloud API

- **Reply to the person's message**: for a message with `replyTo`, add `"context": { "message_id": "<replyTo>" }`.
- **No buttons**: send a `text` message with `text.body` = `text`.
- **With an `image`** (the DailyMattr post): send it as an `interactive` `cta_url` message with `header: { "type": "image", "image": { "link": "<image>" } }`, the text as the body, and the "Read on DailyMattr" button.
- **With buttons**: the Cloud API allows **one** link button per message (`interactive` type `cta_url`; body up to 1,024 characters). You can either:
  - send `text` with the first button as a `cta_url`, or
  - send `plainText` as a normal text message, which shows all links.

  Three link buttons on one message, as in the demo, need an approved message template.

## WhatsApp through Pinnacle (built in)

This app can talk to WhatsApp itself, through Pinnacle, with no separate bot: `app/api/whatsapp/pinnacle/route.ts` is the callback URL, and `lib/pinnacle.ts` sends the replies.

Register the webhook with Pinnacle (Partners API v3 `POST /v3/{phone_number_id}/setwebhook`):

```bash
node --env-file=.env scripts/pinnacle-webhook.mjs get     # what is set now
node --env-file=.env scripts/pinnacle-webhook.mjs set https://<domain>/api/whatsapp/pinnacle
```

`set` sends `{ "webhook_url": "<url>", "headers": { "x-nia-token": "<PINNACLE_WEBHOOK_TOKEN>" } }`; Pinnacle sends those headers with every callback. A number has one webhook, so `set` stops if another URL is already registered (another system may rely on it) unless you add `--replace`.

- **Settings**: `PINNACLE_PHONE_NUMBER_ID`, `PINNACLE_API_KEY` (the number's WABA key, the same one promotions use), `PINNACLE_WEBHOOK_TOKEN`, and optionally `PINNACLE_WEBHOOK_HEADER`, `PINNACLE_API_URL`, `WHATSAPP_HOURLY_LIMIT` and `PINNACLE_DRY_RUN` (see `.env.example`). On Vercel, also add Upstash Redis (`KV_REST_API_URL`/`KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`) so all copies of the app share retries, rate limits, cached checks and follow-up questions (`lib/shared-store.ts`); without it each copy uses its own memory. The webhook's `GET` reports `"sharedStore": true` once it is set.
- **Format**: Pinnacle relays Meta's Cloud API webhook payload unchanged ("Pinnacle WhatsApp Solution Cloud Callback API V3"): `entry[].changes[].value.messages[]` for incoming messages, `statuses[]` for outgoing ones. Replies go to `POST https://partnersv1.pinbot.ai/v3/{phone_number_id}/messages` with an `apikey` header and Cloud API message bodies ("Partners API Documentation Version 3").
- **Shared with promotions**: Pinnacle relays every incoming and outgoing message on the number, so not every callback is for NIA. Template quick-reply buttons, reply buttons and list rows that aren't NIA's questions, and opt-outs (`STOP`, `unsubscribe`, `opt out`, …) are skipped: not answered, not marked read. Campaign delivery and read updates are ignored. Pinnacle confirms the webhook doesn't change campaign reports, the panel's chat inbox or opt-out handling.
- **Verification**: a callback is accepted with the token in the `x-nia-token` header (or as `?token=`). Pinnacle doesn't sign callbacks. A GET with the token answers `{ ok, sending }`, to check the URL is reachable.
- **Not in Pinnacle's docs**: link-button (`cta_url`) messages and the typing indicator. If Pinnacle refuses a link button, the message goes as plain text with the link written out; if it refuses the typing indicator, plain read receipts are sent from then on.
- **What happens to a message**: the callback is answered `200` at once. Then, after the response:
  1. A retried callback (same message id) is ignored.
  2. A person over `WHATSAPP_HOURLY_LIMIT` messages this hour is asked to wait. A person whose last message is still being checked is asked to send the new one again later.
  3. The message is marked read (and the typing indicator shown, where Pinnacle allows it).
  4. A photo is downloaded from Pinnacle (`POST https://partnersv1.pinbot.ai/v3/downloadMedia/{media_id}?phone_number_id=…` answers with the file) and passed to `respond()` with its caption; the claim read from it is what a later question checks again.
  5. NIA's reply is built by `respond()` (the same as `/api/v1/chat`). If it isn't ready after 4 seconds, "Checking this for you…" is sent first.
  6. The replies are sent in order: one link button as a `cta_url` message (with the DailyMattr photo as its header), several links as `plainText`, then the follow-up questions as a list message. A tapped question is sent to `respond()` with the person's last checked forward or link, so it still gets an answer after a restart.
- **Testing without sending**: `PINNACLE_DRY_RUN=true` logs each outgoing message body instead of sending it.
- **Hosting**: one always-on Node process (`npm run build && npm start` under pm2 in fork mode, or systemd), behind HTTPS. Not a cluster and not serverless: the checks, chat memory and rate limits live in that process's memory.

## Good to know

- Each new news item is checked on its own. The only conversation kept is each person's current news (with `userId`), in memory for 24 hours, keyed by a hash of their number.
- Saved results live in the server's memory and are lost when it restarts.
- `/api/v1/chat` has no rate limit per user (the built-in Pinnacle route has one). Each new check spends OpenAI credits, so add one in your bot if needed.
- Example:

  ```bash
  curl -X POST http://localhost:3000/api/v1/chat -H "X-API-Key: $CHAT_API_KEY" -H "Content-Type: application/json" -d '{"text":"hi"}'
  ```
