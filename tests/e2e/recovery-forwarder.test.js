import { describe, test, expect } from 'vitest';
import { openApp } from './harness.js';

/**
 * The root page must not swallow a password reset link.
 *
 * THE REPORTED DEFECT. On iPhone, tapping the reset link in the email lands
 * the member on the sales page at `/`, not on `/app/`. The sales page has no
 * recovery handling of any kind, so the member is shown the product they
 * already own and has no way to set a password. On desktop the same link
 * reaches `/app/` and works.
 *
 * WHY THE PLATFORMS DIFFER IS NOT ESTABLISHED, and these tests do not claim
 * to establish it. `_appUrl()` asks for `origin + '/app/'` on every platform,
 * which the recovery suite pins, so the divergence is downstream of our
 * client: a Supabase Site URL fallback when the redirect is not allow-listed,
 * or an iOS mail client rewriting the link. The forwarder is correct under
 * either, because in both cases the member arrives at `/` still holding the
 * token.
 *
 * WHAT THESE TESTS COVER, which the recovery suite cannot: the navigation
 * itself. Every case here starts at `/` and asserts where the browser ends
 * up, with the credential carried across intact. Two of them follow it all
 * the way through to the screen the member needs, so the forward is proven to
 * arrive somewhere useful rather than merely to happen.
 *
 * The negative cases matter as much as the positive ones. A forwarder that
 * fires on an ordinary marketing link would push prospects off the page that
 * sells to them, which is a worse bug than the one being fixed.
 */

const SALES = 'The Blueprint | Sexual Performance Guides, Daily Tips and Training';
/* "/" is now the Coach Tee storefront; the Blueprint sales page lives at /blueprint/. */
const STORE = 'Coach Tee: guides, training and tools for sexual health and performance';
const APP = 'THE BLUEPRINT | Session Pilot';

/** Land at `entry`, let any client-side forward settle, report where we are. */
async function landing(entry, after) {
    const app = await openApp({ entry });
    try {
        const o = await app.page.evaluate(() => ({
            path: window.location.pathname,
            search: window.location.search,
            hash: window.location.hash,
            title: document.title,
        }));
        return after ? { ...o, ...(await after(app)) } : o;
    } finally {
        await app.close();
    }
}

describe('a recovery link that arrives at the root is forwarded', () => {
    test('A LEGACY FRAGMENT LINK REACHES THE SET NEW PASSWORD SCREEN', async () => {
        /* The whole defect, end to end: start where the iPhone member starts,
           and finish on the form. Nothing in this test touches the recovery
           code directly; the app boots from the forwarded URL on its own. */
        const o = await landing('/#access_token=abc123&refresh_token=r1&type=recovery',
            async (app) => await app.page.evaluate(() => ({
                modal: document.getElementById('password-reset-modal').classList.contains('show'),
                recovery: _recoveryMode,
            })));
        expect(o.path).toBe('/app/');
        expect(o.title).toBe(APP);
        /* The token survived the hop. Dropping the fragment would forward the
           member to an app that cannot help them, which looks fixed and is
           not. */
        expect(o.hash).toContain('access_token=abc123');
        expect(o.hash).toContain('type=recovery');
        expect(o.modal).toBe(true);
        expect(o.recovery).toBe(true);
    }, 120_000);

    test('A SPENT LINK WITH THE ERROR IN THE FRAGMENT REACHES THE MESSAGE', async () => {
        /* The shape production actually produces. supabase-js runs on its
           default implicit flow, so a spent or expired link comes back as
           `#error=...&error_code=otp_expired&...` in the FRAGMENT. A forwarder
           that only inspected the query would leave this member, the one this
           whole change exists for, sitting on the sales page. */
        const o = await landing(
            '/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
            async (app) => await app.page.evaluate(() => ({
                authVisible: !document.getElementById('auth-screen').classList.contains('hidden'),
                authErr: document.getElementById('auth-error').textContent,
                modal: document.getElementById('password-reset-modal').classList.contains('show'),
            })));
        expect(o.path).toBe('/app/');
        expect(o.authVisible).toBe(true);
        expect(o.authErr).toContain('expired');
        expect(o.modal).toBe(false);
    }, 120_000);

    test('AN EXPIRED LINK IN THE QUERY REACHES THE MESSAGE THAT SAYS SO', async () => {
        /* The PKCE shape. Not what we are configured for today, which is why
           the fragment case above is the one that matters, but it costs
           nothing to keep working if the client is ever moved. */
        const o = await landing(
            '/?error_code=otp_expired&error=access_denied&error_description=Email+link+is+invalid+or+has+expired',
            async (app) => await app.page.evaluate(() => ({
                authVisible: !document.getElementById('auth-screen').classList.contains('hidden'),
                authErr: document.getElementById('auth-error').textContent,
                modal: document.getElementById('password-reset-modal').classList.contains('show'),
            })));
        expect(o.path).toBe('/app/');
        expect(o.authVisible).toBe(true);
        expect(o.authErr).toContain('expired');
        /* No form, because there is no session to change a password with. */
        expect(o.modal).toBe(false);
    }, 120_000);

    test('a PKCE code in the query is forwarded, query intact', async () => {
        /* The modern flow puts a code in the query rather than a token in the
           fragment. supabase-js on /app/ exchanges it; the root page only has
           to deliver it. */
        const o = await landing('/?code=pkce-abc-123');
        expect(o.path).toBe('/app/');
        expect(o.search).toBe('?code=pkce-abc-123');
    }, 120_000);

    test('a fragment token with NO type=recovery is still forwarded', async () => {
        /* `type` is not always `recovery`. A magic link, an email
           confirmation and a signup callback all arrive as a fragment token
           with a different type, and they belong in the app too. Without this
           case the `access_token` branch is untested, because every other
           fixture carries `type=recovery` as well and the first branch
           matches first. */
        const o = await landing('/#access_token=tok&refresh_token=r1&type=magiclink');
        expect(o.path).toBe('/app/');
        expect(o.hash).toContain('access_token=tok');
        expect(o.hash).toContain('type=magiclink');
    }, 120_000);

    test('query AND fragment both survive, in the right order', async () => {
        const o = await landing('/?code=pkce-1#access_token=tok&type=recovery');
        expect(o.path).toBe('/app/');
        expect(o.search).toBe('?code=pkce-1');
        expect(o.hash).toContain('access_token=tok');
    }, 120_000);

    test('BACK CANNOT BOUNCE THE MEMBER BETWEEN THE TWO PAGES', async () => {
        /* A leftover '/' entry in history would forward again the moment Back
           reached it: a loop the member cannot escape. There is no such
           entry, so Back leaves the site instead.

           What this test does NOT prove, measured rather than assumed:
           swapping `replace` for `assign` changes nothing here. A navigation
           begun before the source document has finished loading is done with
           replacement whichever API asks for it, and this script runs in
           <head>. `replace` is kept because it states the intent and stays
           correct if the script ever moves after load, not because this test
           defends it. */
        const o = await landing('/#access_token=abc&type=recovery', async (app) => {
            await app.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
            await app.page.waitForTimeout(400);
            return { backUrl: app.page.url() };
        });
        expect(o.path).toBe('/app/');
        /* The sales page is not behind the app. What is behind it is the tab's
           own blank start page, which is to say nothing. */
        expect(o.backUrl).not.toMatch(/\/$|\/index\.html$/);
        expect(o.backUrl).not.toContain('access_token');
    }, 120_000);
});

describe('ordinary navigation to the storefront and the sales page is untouched', () => {
    test('A PLAIN VISIT STAYS ON THE STOREFRONT', async () => {
        const o = await landing('/');
        expect(o.path).toBe('/');
        expect(o.title).toBe(STORE);
    }, 120_000);

    test('THE BLUEPRINT SALES PAGE AT /blueprint/ IS NOT FORWARDED', async () => {
        const o = await landing('/blueprint/');
        expect(o.path).toBe('/blueprint/');
        expect(o.title).toBe(SALES);
    }, 120_000);

    test('A MARKETING LINK WITH A DISCOUNT CODE STAYS PUT', async () => {
        /* The reason the match is anchored to a parameter boundary instead of
           being a substring search for 'code='. A prospect sent off the sales
           page and into an app they cannot sign into is a worse outcome than
           the defect this change fixes. */
        const o = await landing('/?discount_code=LAUNCH20');
        expect(o.path).toBe('/');
        expect(o.title).toBe(STORE);
    }, 120_000);

    test('campaign parameters stay put', async () => {
        const o = await landing('/?utm_source=ig&utm_campaign=spring&ref=partner');
        expect(o.path).toBe('/');
        expect(o.title).toBe(STORE);
    }, 120_000);

    test('an in-page anchor stays put', async () => {
        const o = await landing('/blueprint/#pricing');
        expect(o.path).toBe('/blueprint/');
        expect(o.title).toBe(SALES);
        expect(o.hash).toBe('#pricing');
    }, 120_000);
});
