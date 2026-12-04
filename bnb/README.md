# Built, Not Bought: paywall

A $29 one-time purchase. No accounts, no passwords. Access is a signed,
long-lived `httpOnly` cookie, and the paid chapters are only ever sent to a
browser that holds one.

This folder is **its own Worker** (`bnb`, test copy `bnb-test`). It is separate
from the repository root's `wrangler.jsonc`, which is the live
theblueprint.site Worker. Nothing here is deployed by that Worker's
auto-deploy: the root `.assetsignore` excludes `bnb/`.

## How it works

| Step | What happens |
|---|---|
| Buy | The button `POST`s `/api/checkout`; the Worker creates a Stripe Checkout Session (payment mode, $29, email only) and the browser goes to Stripe. |
| Success | Stripe redirects to `/api/checkout/success?session_id=…`. The Worker **asks Stripe** for that session and requires: paid, `livemode` matching this Worker's mode, our metadata, $29 USD. Only then it records `{email, sessionId}` in KV, sets the cookie, and emails an unlock link. |
| Read | The page calls `/api/book/content`. With a valid cookie it gets the paid chapters (HTML) and their tool code; without one, `401`. The public `index.html` contains Chapter 1 and the checkout only. |
| Another device | The emailed link opens a page with a button (so mail scanners that pre-fetch links cannot burn a device slot). Pressing it sets the same cookie. Each purchase has **3 device slots**. |
| Lost access | "Restore my access" takes the purchase email and mails a fresh link. The answer is identical whether or not the email exists, and is rate limited. |
| Tool data | Stays in the reader's `localStorage` (`bnb-*` keys). The server never sees it. |

Cookie: `bnb_access`, 400 days (Chrome's maximum), `HttpOnly; Secure; SameSite=Lax`,
HMAC-SHA256 signed. It names a purchase and a device; removing the device from
the KV record revokes the cookie. Unlock links are signed, 30 days, and a link
and a cookie cannot stand in for each other (`typ` is inside the signature).

## Test credentials cannot reach production

Four independent guards, because one is not enough:

1. **Separate Workers and KV.** `bnb-test` and `bnb` share no binding. Secrets
   are set per Worker (`--env test` or none).
2. **`MODE` is pinned in `wrangler.jsonc`** (`test` for `env.test`, `live` at the
   top level) and the Worker refuses to run if the Stripe key's prefix
   (`sk_test_`/`rk_test_` vs `sk_live_`/`rk_live_`) disagrees. It answers 503 and
   never calls Stripe.
3. **Every session is checked against the mode**: a `livemode` mismatch, or a
   session id of the wrong family, is rejected.
4. **The test-only overrides** (`STRIPE_API_BASE`, `RESEND_API_BASE`, used by the
   end-to-end suite) make a live Worker refuse to start if set.

A different `SIGNING_SECRET` per Worker also means a cookie or link minted on
the test Worker is worthless on production.

## One-time setup (test Worker first)

All from this folder. `npm install` once.

```bash
npm install
```

1. **KV.** Create a namespace for each Worker and paste the ids into `wrangler.jsonc` (`REPLACE_WITH_…`).
   ```bash
   npx wrangler kv namespace create BNB --env test
   npx wrangler kv namespace create BNB            # production, later
   ```
2. **Stripe, test mode.** Dashboard → toggle *Test mode* → Developers → API keys → create a **restricted key** with
   only *Checkout Sessions: Write* and *Read*. (A `sk_test_` key also works.)
3. **Resend.** Verify a sending domain, create an API key. `MAIL_FROM` must be on that domain.
4. **Secrets and vars for the test Worker.**
   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY --env test      # the test key
   npx wrangler secret put RESEND_API_KEY --env test
   openssl rand -base64 48 | npx wrangler secret put SIGNING_SECRET --env test
   ```
   Add to `env.test.vars` in `wrangler.jsonc`: `MAIL_FROM`, `SUPPORT_EMAIL`, and `PUBLIC_BASE_URL`
   (the `bnb-test` workers.dev URL, known after the first deploy; deploy once, then set it and deploy again).
5. **Upload the paid chapters.** They are *not* in git (this repo is public).
   ```bash
   node tools/split.mjs /path/to/original-index.html      # writes paid/ (gitignored)
   tools/push-content.sh test
   ```
6. **Deploy.** `npx wrangler deploy --env test`.
7. **Try it.** Buy with card `4242 4242 4242 4242`, any future date and CVC. Check: you land on Principle 2; the
   email arrives; the link works in a private window; a 4th browser is refused; "Restore my access" mails a new link;
   `curl -i https://<bnb-test url>/api/book/content` is `401`.

## Promoting to production

Only after the test Worker behaves. Production is a *second, independent setup*, not a copy of test:

1. Create the production KV namespace; put its id at the top level of `wrangler.jsonc`.
2. Set `PUBLIC_BASE_URL` (the real https domain), `MAIL_FROM`, `SUPPORT_EMAIL` in top-level `vars`.
3. Stripe **live** restricted key, a **new** `SIGNING_SECRET`, and the Resend key, as secrets on the `bnb` Worker (no `--env`).
4. `tools/push-content.sh prod`, then `npx wrangler deploy`.
5. Make one real $29 purchase with your own card and refund it.

## Checks

```bash
npm test                              # unit + Worker tests (fake KV, stubbed Stripe/Resend)
node test/e2e/flow.mjs                # real browser against `wrangler dev`; needs paid/ from the split
BNB_ORIGINAL=/path/to/original.html npm test   # also exercises the splitter
```

## Known limits (decisions for you)

- **No Stripe webhook.** Access is granted on the success redirect. A buyer who pays and closes the tab before the
  redirect completes has paid but has no record, and "Restore" will not find them. A `checkout.session.completed`
  webhook calling the same `recordPurchase` closes this; it is not built.
- **The 3-device cap is soft.** KV has no atomic update and is eventually consistent; near-simultaneous redemptions
  can exceed 3. A Durable Object per purchase would make it exact.
- **Freeing a slot is manual.** Edit the purchase's record: `wrangler kv key get --binding BNB "purchase:<pid>"`,
  remove a device, `kv key put` it back. The removed device's cookie stops working immediately. The email index
  is `email:<sha256 of lowercased email>`.
- **A browser clearing cookies after 400 days** needs "Restore my access".
- **The paid text is only as private as wherever you keep the original file.** Keep `paid/` and the source out of git.
