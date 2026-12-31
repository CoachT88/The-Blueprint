# Deploying The Blueprint

**A merge into `main` deploys the application to production, automatically.** Cloudflare Workers Builds builds `main` and publishes it to the live Worker; there is no separate release step. Confirmed on 2026-11-13: within minutes of the squash-merge of PR #210, `https://theblueprint.site/app/` and `/src/startingTier.js` were byte-identical to the merged files. So a merge approval is a production-deploy approval, and whatever a PR changes in `app/` and `src/` is live the moment it merges.

What a merge does **not** do: apply anything in `supabase/migrations/` (no workflow runs them), deploy edge functions (`.github/workflows/deploy-edge-functions.yml` runs only when `supabase/functions/**` changes on `main`), or turn EQ on (`EQ_SESSIONS_ENABLED` is whatever the merged file says, and it is `false`).

After every merge: confirm the new `main` SHA, that the live files match the merged ones (`curl -s https://theblueprint.site/app/ | sha256sum` against `sha256sum app/index.html`), and that `EQ_SESSIONS_ENABLED` and `EXTRA_SESSIONS_ENABLED` are still `false` (`curl -s https://theblueprint.site/app/ | grep -E '^let (EQ|EXTRA)_SESSIONS_ENABLED'`).

**Deployment target:** `wrangler.jsonc` names the live Cloudflare Worker `the-blueprint`. The earlier `theblueprint` Worker is retired; do not deploy to it. Before a production release, verify the Workers Builds production branch is `main`, the production **Deploy command** is `npx wrangler deploy` (not `npx wrangler preview`), and the required secrets exist on `the-blueprint`. Keep Worker Previews disabled until separately configured with isolated preview settings and safe secrets. Cloudflare Pages deployments do not by themselves verify this Worker's `/api` routes.

`wrangler.jsonc` sets `main: src/worker.js`, so **the Worker is what serves the
site**. It imports the handlers in `functions/api/` — those files are the single
implementation of each endpoint, not a second copy.

## Variables the Worker needs

Set in Cloudflare → Workers & Pages → **the-blueprint** (current production Worker; not the retired `theblueprint`) → Settings → Variables
and Secrets. A missing one does not fail loudly: the endpoint that needs it
returns 503 and the app just says the feature is unavailable. The Worker's logs
name the missing variable.

| Name | Kind | Used by | Notes |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | Secret | `/api/coach-tee` | Anthropic console → API keys |
| `SUPABASE_JWT_SECRET` | **Secret** | `/api/coach-tee` | Project Settings → API → JWT Secret. Coach Tee verifies each caller's token against this locally. Without it the endpoint returns **503**, not 401 |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret** | coach-tee, ko-fi | Bypasses row level security. Coach Tee reads the members table with it; without it coach-tee returns 503. Never put this in the client. **Worker only** — see the runtime note below |
| `KOFI_VERIFICATION_TOKEN` | Secret | `/api/kofi-webhook` | Ko-fi → Webhooks. Without it the webhook refuses every request rather than accepting forgeries |
| `SUPABASE_URL` | Optional | coach-tee, ko-fi | Public; already in the page source. coach-tee falls back to a built-in default and derives the expected JWT issuer from it, ko-fi requires it |
| `KOFI_ACCEPTED_TYPES` | Optional | `/api/kofi-webhook` | Comma-separated Ko-fi event types that grant access. Defaults to `Shop Order` |
| `KOFI_PRODUCT_CODE` | Optional | `/api/kofi-webhook` | The shop item that IS The Blueprint. Defaults to `75a70cb698`, the code in the checkout link. A verified order whose product cannot be matched is refused, so this is the value to change if the shop item is ever recreated. `KOFI_SHOP_ITEM_CODE` is still read as an alias |

Coach Tee no longer uses `SUPABASE_ANON_KEY`. It used to ask Supabase over
HTTP who a token belonged to, which meant a wrong anon key and an invalid
token produced the same 401 and were answered the same way. Tokens are
verified locally now, so that ambiguity is gone.

**The anon key is needed again, for checkout.** See the Stripe table below:
without it a signed-in buyer's purchase is not bound to their account.

## Variables Stripe checkout needs

Same place, same Worker. These are what the launch added.

| Name | Kind | Used by | Notes |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | **Secret** | both Stripe endpoints | A restricted key is enough and is what to use. It needs **Checkout Sessions: write** to create a session, **Checkout Sessions: read** because the webhook fetches `line_items` to prove the buyer bought our Price, and looks up the session behind a refunded or disputed payment (`GET /v1/checkout/sessions?payment_intent=`) to prove it was ours before writing or restoring anything, **Prices: read** for the pre-flight, and **Webhook Endpoints: read** so checkout can confirm Stripe holds an enabled endpoint before it sells anything (without it checkout stays closed and the log names this permission). Nothing else — not Customers, Charges or Refunds write |
| `STRIPE_WEBHOOK_SECRET` | **Secret** | `/api/stripe-webhook` | Stripe → Webhooks → the endpoint → signing secret, one `whsec_` value. Without it the webhook returns **503** and refuses every request rather than accepting forgeries. During a secret roll Stripe sends several `v1=` signatures in one header and the handler accepts any that verifies, so the window is survivable, but the variable itself still has to be updated |
| `STRIPE_PRICE_ID` | Secret | both | The Price object for the $99 one-time product. The webhook grants access **only** for this Price, and treats a refund or dispute as The Blueprint's only if its Checkout Session bought this Price. **Changing it later:** a won dispute on a purchase made at the old Price is then treated as another product's and does not restore access automatically; restore that member by hand. Out-of-order refunds and disputes are unaffected, because they belong to new purchases at the current Price |
| `STRIPE_PRICE_CENTS` | Secret | both | `9900`. Checked against the live Price before a session opens, so a dashboard price change closes checkout instead of charging an amount the webhook will refuse |
| `STRIPE_CURRENCY` | Optional | both | Defaults to `usd` |
| `STRIPE_LIVEMODE` | Secret | `/api/stripe-webhook` | `true` on production. A test-mode event arriving at a live endpoint, or the reverse, is rejected with 401 and nothing is written |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret** | `/api/stripe-webhook` | Already above for coach-tee and ko-fi. The webhook writes `purchases`, `members` and `payment_events` with it |
| `SUPABASE_URL` | **Required here** | both Stripe endpoints | Optional for coach-tee, required for these. The session endpoint verifies the buyer's token against it; the webhook writes through it |
| `SUPABASE_ANON_KEY` | **Required here** | `/api/create-checkout-session` | Public, and already in the page source. Used only to ask Supabase to verify a buyer's access token. **A missing anon key does not fail loudly:** checkout still works, but `identifyBuyer` returns nulls, no `client_reference_id` is set, and the purchase binds by email instead of to the account. Set it |
| `STRIPE_API_VERSION` | Optional | both | Sent as `Stripe-Version` **only if set**. Set it only to match a webhook endpoint deliberately pinned in the dashboard; leave it unset to use the account default. Pinning a version the account cannot serve fails every call |
| `STRIPE_RETURN_URL` | Optional | `/api/create-checkout-session` | Defaults to `https://theblueprint.site/welcome/?session_id={CHECKOUT_SESSION_ID}` |
| `STRIPE_CHECKOUT_OPEN` | **Secret** | `/api/create-checkout-session` | Exactly `true` opens checkout to the public. **Unset, blank or anything else keeps it closed**, whatever else is configured. Set it last, after a live payment has been seen to grant access. A private first payment can go through a Stripe Payment Link for the same Price (the webhook identifies the product by its Price, not by how the session was created). A hosted link offers the account's default payment methods, so pay that test by card, keep the link unshared, and deactivate it afterwards |
| `STRIPE_TEAM_PRICE_ID` | Secret | team checkout, checkout status, webhook | The bundle's Price object (The Blueprint plus Bedroom Athlete). Unset means there is no bundle. The webhook grants, refunds and disputes the bundle by this id. **Once one bundle has been sold, never unset it, even after closing the bundle's checkout:** a refund that arrives before its completion, or a dispute later won, would be treated as another product's |
| `STRIPE_TEAM_PRICE_CENTS` | Secret | same | What that Price charges, `10900` for $109. Three things must agree: this, the Stripe Price, and `completeTeam.price` in `tools/storefront/products.json`. Same rule: never unset it after a sale. While it is missing or not a number, the webhook answers 500 to a bundle payment, and to a bundle refund or dispute it still has to identify, so Stripe keeps resending them; fix the value and the next retry is processed |
| `COMPLETE_TEAM_ENABLED` | Secret | `/api/create-team-checkout-session` | Exactly `true`, lower case, opens the bundle's checkout. Unset or anything else answers 503. **Do not set it until Bedroom Athlete recognises the bundle Price**, or a buyer pays for two products and receives one |
| `COMPLETE_TEAM_PARTNER_WEBHOOK_URL` | Secret | `/api/create-team-checkout-session` | The exact `https` URL of Bedroom Athlete's own Stripe webhook endpoint, copied from the Stripe dashboard (never this site's endpoint). **This is what keeps the bundle from selling when the partner endpoint is missing or disabled:** the checkout answers 503 unless Stripe holds an enabled endpoint at exactly this URL that receives `checkout.session.completed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.funds_withdrawn` and `charge.dispute.closed`, or `*`. A pass is remembered for 60 seconds. It cannot tell whether Bedroom Athlete's code recognises the bundle Price, so the rule above still applies |

**After every deploy, and before enabling a webhook endpoint in Stripe:**
`node tools/launch/check-stripe-config.mjs` (add `--base URL --mode test` for a test Worker). It is
read-only, never opens a checkout, and fails by naming the missing variable. A missing variable
answers 503 and looks like nothing is wrong; in December 2026 the live Worker had no `SUPABASE_URL`
and no `STRIPE_LIVEMODE`, so its webhook answered 503 to Stripe until Stripe disabled the endpoint.

**Can the guard read Stripe's webhook configuration with the live key?** Run
`tools/launch/check-live-webhook.mjs` on your own machine with the Worker's key in your own shell
(the usage note at the top of the file shows how; the key is read from the environment only and is
never printed). It makes one read-only request and says which of three things is wrong: the key
lacks **Webhook Endpoints: Read**, no endpoint exists for the host, or the endpoint is disabled.

**Checkout will not open unless fulfilment is in place.** `/api/create-checkout-session`
answers 503 ("unavailable") unless `STRIPE_CHECKOUT_OPEN` is exactly `true` (the owner's last, deliberate
switch: leave it unset until a live payment has been seen to fulfil) and unless `STRIPE_WEBHOOK_SECRET`, `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY` and `STRIPE_LIVEMODE` are all set, `STRIPE_LIVEMODE` is exactly `true`
or `false` and agrees with the key (`sk_live_`/`rk_live_` = `true`), and Stripe itself lists an
**enabled** webhook endpoint for this host's `/api/stripe-webhook` that receives
`checkout.session.completed`. A sale that cannot be fulfilled is not taken, and an endpoint Stripe
disables takes the checkout down with it. The log line says which condition failed (variable names
only). A positive endpoint answer is cached for 60 seconds; a negative one never is.

**Dispute handling needs the Blueprint endpoint subscribed to three events.** Checkout and the launch
tools do not check for them, so confirm them in Stripe → Webhooks → the endpoint:

- `charge.dispute.created` ends access when a chargeback opens. An inquiry (a `warning_` status) moves
  no money and leaves access alone. Without this event a chargeback is noticed later, by the two below.
- `charge.dispute.funds_withdrawn` ends access when an inquiry becomes a chargeback and the money is
  taken. Without it, that access ends only when the dispute closes as lost.
- `charge.dispute.closed` restores access when a dispute is won and ends it when one is lost. Without
  it, a buyer who wins is not let back in, and an inquiry that becomes a chargeback, with
  `funds_withdrawn` missing too, never ends access.

**Checkout is immediate card payments only.** Each session this endpoint creates is limited to
`card` (Apple Pay and Google Pay are card) with Link switched off for that session. The account's
default payment methods include delayed ones, and the webhook grants access only to a session that is
already paid; it does not handle `checkout.session.async_payment_succeeded`, so a delayed method
would charge a buyer and grant nothing. The restriction is per session: no account-wide payment
method setting is changed, and other products' checkouts are untouched. Current Stripe API versions
reject `payment_method_types` and want `allowed_payment_method_types`; the endpoint tries that first,
falls back to the old name only if Stripe does not know it, and refuses to hand out a session that
Stripe reports would offer anything other than card. **Before offering any other method**, add
`checkout.session.async_payment_succeeded` handling to the webhook.

### The Complete Coaching Team (off)

`/api/create-team-checkout-session` sells both products in one payment. It runs every check above
against its own Price, and it needs `STRIPE_CHECKOUT_OPEN` as well as `COMPLETE_TEAM_ENABLED`, so
closing `STRIPE_CHECKOUT_OPEN` closes both checkouts at once. The storefront has a separate switch,
`completeTeam.enabled` in `tools/storefront/products.json`, because its pages are static files the
Worker's variables cannot change.

**To open it, in this order:** Bedroom Athlete recognises the bundle Price and is deployed; apply
`supabase/migrations/20261231090000_purchase_product.sql`; set `STRIPE_TEAM_PRICE_ID` and
`STRIPE_TEAM_PRICE_CENTS`; set `COMPLETE_TEAM_PARTNER_WEBHOOK_URL`, with that endpoint enabled in
Stripe; set `COMPLETE_TEAM_ENABLED`; then a PR that sets `completeTeam.enabled` to
`true` and runs `node tools/build-storefront.mjs` and `node tools/sync-site-nav.mjs`.

**To close it:** unset `COMPLETE_TEAM_ENABLED` (the checkout answers 503 at once), then a PR that sets
`completeTeam.enabled` back to `false` and runs the same two commands, which removes the card, `/team/`
and its sitemap entry. Only then may `COMPLETE_TEAM_PARTNER_WEBHOOK_URL` be unset; leaving it is
harmless. Leave the two Price variables set, and leave Bedroom Athlete's endpoint enabled in Stripe:
refunds and disputes of bundles already sold still go to it. Existing buyers keep access.

The browser never sees any of these. The publishable `pk_live_` key in
`index.html` is public by design and can do nothing on its own.

**The buyer's identity never comes from the request body.**
`client_reference_id` decides which account an entitlement attaches to, so a
caller who could name it could attach someone else's purchase to their own
account. It is read from a Supabase-verified access token or not at all.

**Nothing about anyone's health goes to Stripe.** The only metadata sent is
`metadata[product]`, `blueprint` or `complete-team`: no assessment answers, no measurements, no
session history, no photographs.

Rollback for the Stripe launch is `docs/stripe-launch-rollback.md`. It is a
revert of the launch merge, not a flag flip.

## Reconciling Stripe with the ledger

`tools/launch/reconcile-stripe-ledger.mjs` compares what Stripe says was paid,
refunded or disputed with what `public.purchases` says, and lists every
disagreement. It exists because the ledger is written from webhook events and
access follows the ledger: a lost event (Stripe stops retrying after about 3
days, or an endpoint sits disabled) leaves the two apart until someone looks.

It is read-only: GET requests to Stripe only, no database access, no file
written, and no part of the key is ever printed. It sits under `tools/`, which
`.assetsignore` excludes, so it is not part of the deployed site.

**When:** daily for the first week after launch, then after any Stripe
incident (an endpoint disabled or failing, an outage, a deploy that touched the
webhook).

**1. Export the ledger.** In the Supabase SQL editor run

```sql
select provider, provider_ref, email, amount_cents, currency, status, created_at, resolved_at
from public.purchases where provider = 'stripe';
```

then use the editor's CSV export and save it somewhere outside the repository,
for example `C:\Users\you\Downloads\ledger.csv` (it holds member emails).

**2. Create a separate read-only Stripe key.** In Stripe: Developers, API keys,
Create restricted key. Name it for this tool and give it **Read** on exactly:
Checkout Sessions, PaymentIntents, Charges and Refunds, Disputes. Leave
everything else at None. The dashboard labels may differ slightly from these.
Never reuse the Worker's key here: this key stays on your computer, and can be
deleted in Stripe the moment you no longer need it.

**3. Run it (Windows PowerShell).** The key is held for this window only:

```powershell
$k = Read-Host "Stripe read-only key" -AsSecureString          # typing is not echoed
$env:STRIPE_SECRET_KEY = [System.Net.NetworkCredential]::new("", $k).Password
node tools\launch\reconcile-stripe-ledger.mjs C:\Users\you\Downloads\ledger.csv --price-id price_XXXX
echo "exit code: $LASTEXITCODE"
Remove-Item Env:\STRIPE_SECRET_KEY; Remove-Variable k          # clear it afterwards
```

`price_XXXX` is the Blueprint Price id, and at least one Price is required: this
Stripe account also sells another product, so the tool refuses to run without
it. Find it in Stripe: Product catalog, open the Blueprint product, copy the
Price's API ID (you can set `STRIPE_PRICE_ID` instead of passing `--price-id`).
Optional: `--since-days 30` (default 90).

**After the first Complete Team bundle sale, run it with BOTH Prices.** A ledger
row is explained by a payment of any listed Price, so list every Price you sell,
repeating `--price-id` (or separating them with commas in `STRIPE_PRICE_ID`):

```powershell
node tools\launch\reconcile-stripe-ledger.mjs C:\Users\you\Downloads\ledger.csv `
  --price-id price_XXXX --price-id price_YYYY --team-price-id price_YYYY
```

`price_YYYY` is the bundle's Price id. Run with only one Price, the other
Price's ledger rows are reported as "in the ledger but not found at Stripe"
(kind 7), and a payment of the unlisted Price is not checked at all. With
several Prices the report adds one line per Price, with how many Stripe
payments and how many ledger rows matched it; a Price showing 0 payments is
the sign that it is wrong or missing.

`--team-price-id` (or `STRIPE_TEAM_PRICE_ID`) is optional and must be one of the
listed Prices. If your ledger export also has a `product` column (add it to the
SQL's select list once the product-column migration is applied), each row's label is checked: blank
for the standard Price, `complete-team` for the bundle. A wrong label is
reported as kind 8 (label only) and still exits 1. Without the column the tool
says so in one line and skips this check; that is not a failure.

**Exit code:** `0` ledger and Stripe agree, `1` mismatches found, `2` it could
not run (key, file or Stripe problem, explained in the output). Each mismatch
prints the payment id, Stripe's state, the ledger's state and a masked email,
with the action. For a lost event the action is always to resend it from the
endpoint's delivery log in Stripe; do not edit ledger rows by hand. Ledger rows
Stripe cannot see in the window are informational and do not change the exit code.

## What each Coach Tee failure means

The status code says whose fault it is, and that distinction is deliberate.
Telling a signed-in member to sign in, when the real problem is a missing
secret, is an outage this endpoint has already had once.

| The member sees | It means | Where to look |
|---|---|---|
| **401** Sign in to talk to Coach Tee | No token, a forged or expired one | Nothing to fix server-side |
| **403** Coach Tee is for Blueprint members | Real session, no row in `members` | Did their purchase reach the webhook? |
| **503** temporarily unavailable, this is our end | Missing secret, project key change, or Supabase unwell | Worker logs name the variable |
| **429** today's limit | Over 100 questions in a day | `coach_usage` table |

A 401 means the token itself is wrong: absent, forged, expired, not yet
valid, not a logged-in session (`aud`), or carrying no issuer or subject.
A mismatched **issuer** is a 503 rather than a 401, because by then the
signature has already verified: the token is from this project, so a
disagreeing issuer can only mean `SUPABASE_URL` and `SUPABASE_JWT_SECRET`
point at different places.

If **every** member suddenly gets 503, read the Worker log: it names the
missing or unusable variable directly. If every member gets 401, that is not
a configuration problem, because configuration problems cannot produce a 401
any more.

## Keep auto-reload off on Anthropic credits

Credits without auto-reload are a hard ceiling on abuse: the worst case is that
the balance runs out and the endpoint starts failing. Turn it on only alongside
a spend cap.

## Invoking the notification sender

`/functions/v1/send-notifications` has two independent gates, in two different
headers. Both must pass. Getting them the wrong way round produces a 401 that
looks the same either way, which is why this table exists.

| Header | Value | Checked by | What it is for |
|---|---|---|---|
| `Authorization` | `Bearer <SUPABASE_ANON_KEY>` | Supabase's gateway, before the function runs | Satisfying the platform's `verify_jwt`. Not a secret |
| `x-cron-secret` | `<CRON_SECRET>` | The function, in `_shared/cronAuth.js` | **This is the authentication.** Keep it secret |

The anon key is public: it is in the page source. It is there only because
`verify_jwt` is on and the gateway wants a valid project JWT. The service role
key would also pass, and should not be used: it bypasses row level security,
and `cron.job` stores its command as plain text in the database.

`verify_jwt` stays **on**. The deploy command carries no `--no-verify-jwt`, and
there is no `supabase/config.toml` turning it off. Both gates, always.

Both values live in Supabase Vault and are read by name at call time, so
`cron.job.command` holds no secret. See `supabase/notifications.sql`.

### The backend admin key lives in two different places

This caused a production failure worth writing down, because the two runtimes
behave differently and the variable has the same job in both.

| Runtime | What runs there | Where the admin key comes from |
|---|---|---|
| **Cloudflare Worker** | `/api/coach-tee`, `/api/kofi-webhook` | `SUPABASE_SERVICE_ROLE_KEY`, set by hand. Cloudflare has no reserved prefixes |
| **Supabase Edge Function** | `send-notifications` | `SUPABASE_SECRET_KEYS`, injected automatically. `SUPABASE_`-prefixed names **cannot** be set by hand |

On a project using the newer API key system, Supabase stopped injecting
`SUPABASE_SERVICE_ROLE_KEY` into edge functions, and the reserved prefix means
it cannot be added. The notification function was handed `undefined`, every
query went out unauthenticated, row level security refused the read, and it
reported `read_failed` — an error pointing squarely at the database, which was
the one place nothing was wrong.

`send-notifications` now reads `SUPABASE_SECRET_KEYS` first and falls back to
`SUPABASE_SERVICE_ROLE_KEY`, so it works hosted, locally and self-hosted. If
the key inside that map is not called `default`, set `SUPABASE_SECRET_KEY_NAME`
to its name. Missing entirely is a **503** with `service-key-not-configured`,
and the function's startup log names the shape it found without printing any
value.

The Worker is unaffected and needs no change. Its value is a legacy
`service_role` JWT and still works because legacy keys remain enabled on this
project. **If legacy JWT keys are ever disabled**, three things break together:
the Worker's service-role calls, Coach Tee's `SUPABASE_JWT_SECRET` verification
(user tokens become asymmetric, which the code reports as a 503
`alg-mismatch`), and the cron's anon-JWT gateway credential. No code change is
needed for that day: on Cloudflare the variable is just a name, so an
`sb_secret_…` value can be pasted into the existing `SUPABASE_SERVICE_ROLE_KEY`.

### Function secrets

Set in Supabase → Edge Functions → Secrets, not on the Worker:

| Name | Used for |
|---|---|
| `CRON_SECRET` | Matched against the `x-cron-secret` header |
| `VAPID_SUBJECT` | `mailto:` contact on every push |
| `VAPID_PUBLIC_KEY` | Must match the key in `app/index.html`. A test pins this |
| `VAPID_PRIVATE_KEY` | Signs each push. Its public half is the one above |

A missing `CRON_SECRET` returns **503**, not 401: an unset secret is a deploy
fault and reporting it as "unauthorized" sends whoever is debugging it looking
in the wrong place.

### The VAPID pair must match

`app/index.html` carries the public half; Supabase holds both. If they disagree
every send fails with 403 `VapidPkHashMismatch` and nothing arrives. Supabase
only shows a SHA256 digest of a secret, which is enough to check:

```bash
node -e "console.log(require('crypto').createHash('sha256').update('<key from app/index.html>').digest('hex'))"
```

The result must match the `VAPID_PUBLIC_KEY` digest in the dashboard.
`tests/sendNotifications.test.js` pins this, so editing the key in the app
without changing the secret fails the build.
