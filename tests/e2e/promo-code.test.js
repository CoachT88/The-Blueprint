import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import { startServer, launchOptions } from './harness.js';

/**
 * THE PROMOTION-CODE FIELD ON THE $99 PAGE, DRIVEN.
 *
 * tests/checkoutMount.test.js reads the source: the request body is a code
 * and nothing else. This file runs the page: is the field there, does a
 * linked code arrive in it, does the request carry what was typed, and does
 * each way the Worker can refuse a code leave the buyer somewhere sensible
 * (the regular $99 checkout one click away) rather than at a dead end.
 *
 * The Worker and Stripe are stubbed at the network edge; what is under test
 * is the page. The Worker's own behaviour is in tests/promotionCode.test.js.
 */

const PAGE = '/blueprint/index.html';
let srv, browser;
beforeAll(async () => { srv = await startServer(); browser = await chromium.launch(launchOptions()); }, 90_000);
afterAll(async () => { await browser?.close(); await srv?.close(); });

/** Open the page with Stripe.js and the session endpoint stubbed. */
async function open({ width = 390, query = '', session = { status: 200, body: { clientSecret: 'cs_secret_stub' } } } = {}) {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    const requests = [];
    let answer = session;
    await page.addInitScript(() => {
        /* A Stripe.js that mounts nothing, so the test never leaves the page. */
        window.Stripe = () => ({ initEmbeddedCheckout: async () => ({ mount() { window.__mounted = true; } }) });
    });
    await page.route('**/api/create-checkout-session', async (route) => {
        const req = route.request();
        requests.push({ method: req.method(), body: req.postData() });
        await route.fulfill({ status: answer.status, contentType: 'application/json',
            body: JSON.stringify(answer.body) });
    });
    await page.goto(`${srv.origin}${PAGE}${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#buy-onsite:not([hidden])', { timeout: 10_000 });
    return { page, requests, answerWith: (next) => { answer = next; } };
}

const visible = (page, sel) => page.locator(sel).isVisible();

describe('the code field', () => {
    test('IT IS COLLAPSED BY DEFAULT AND OPENS ON REQUEST', async () => {
        const { page } = await open();
        expect(await visible(page, '#code-toggle')).toBe(true);
        expect(await visible(page, '#promo-code')).toBe(false);
        await page.click('#code-toggle');
        expect(await visible(page, '#promo-code')).toBe(true);
        expect(await page.evaluate(() => document.activeElement.id), 'focus moves to the field').toBe('promo-code');
        await page.close();
    });

    test('A LINKED CODE ARRIVES IN THE FIELD, ALREADY OPEN, UNDER ANY OF THE THREE LINK NAMES', async () => {
        for (const name of ['promo', 'promo_code', 'discount_code']) {
            const { page } = await open({ query: `?${name}=finish2026` });
            expect(await page.inputValue('#promo-code'), name).toBe('FINISH2026');
            expect(await visible(page, '#promo-code'), name).toBe(true);
            expect(await page.textContent('#code-msg'), name).toMatch(/Code added/);
            await page.close();
        }
    });

    test('A CODE LINK STAYS ON THE SALES PAGE: ?code= IS THE AUTH CALLBACK AND GOES TO /app/', async () => {
        /* The regression this pins: the first version read ?code=, and the
           forwarder in <head> sent every such visitor to the app. */
        for (const name of ['promo', 'promo_code', 'discount_code']) {
            const { page } = await open({ query: `?${name}=FINISH2026` });
            expect(new URL(page.url()).pathname, name).toBe('/blueprint/index.html');
            await page.close();
        }
        const page = await browser.newPage();
        await page.goto(`${srv.origin}${PAGE}?code=FINISH2026`, { waitUntil: 'domcontentloaded' });
        await page.waitForURL(/\/app\//, { timeout: 10_000 });
        await page.close();
    });

    test('A LINK CANNOT SMUGGLE ANYTHING BUT LETTERS AND DIGITS INTO THE FIELD', async () => {
        const { page } = await open({ query: '?promo=' + encodeURIComponent('<img src=x onerror=alert(1)>FINISH2026') });
        expect(await page.inputValue('#promo-code')).toBe('IMGSRCXONERRORALERT1FINISH2026'.slice(0, 32));
        expect(await page.locator('#code-msg img').count()).toBe(0);
        await page.close();
    });

    test('NO SIDEWAYS SCROLL AT 320px WITH THE FIELD OPEN', async () => {
        const { page } = await open({ width: 320, query: '?promo=FINISH2026' });
        const over = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        expect(over).toBe(false);
        await page.close();
    });
});

describe('what the request carries', () => {
    test('NO CODE: A POST WITH NO BODY, EXACTLY AS BEFORE CODES EXISTED', async () => {
        const { page, requests } = await open();
        await page.click('#buy-onsite');
        await page.waitForFunction(() => window.__mounted === true);
        expect(requests).toHaveLength(1);
        expect(requests[0].method).toBe('POST');
        expect(requests[0].body, 'a request without a code sent a body').toBeNull();
        await page.close();
    });

    test('A TYPED CODE IS SENT AS { code } IN UPPER CASE, AND NOTHING ELSE', async () => {
        const { page, requests } = await open();
        await page.click('#code-toggle');
        await page.fill('#promo-code', ' finish-2026 ');
        await page.click('#buy-onsite');
        await page.waitForFunction(() => window.__mounted === true);
        expect(JSON.parse(requests[0].body)).toEqual({ code: 'FINISH2026' });
        expect(await visible(page, '#code-row'), 'the code row is hidden once checkout is open').toBe(false);
        await page.close();
    });
});

describe('when the Worker refuses the code', () => {
    test('AN INACTIVE CODE SAYS SO, IS NOT A CHECKOUT ERROR, AND THE REGULAR PRICE IS ONE CLICK AWAY', async () => {
        const { page, requests, answerWith } = await open({
            query: '?promo=BADCODE',
            session: { status: 422, body: { error: 'That code is not active.', code: 'code_invalid' } } });
        await page.click('#buy-onsite');
        await page.waitForFunction(() => /not active/.test(document.getElementById('code-msg').textContent));
        expect(await page.textContent('#code-msg')).toMatch(/clear the box to continue at \$99/);
        expect(await visible(page, '#checkout-error'), 'a code problem was shown as a checkout failure').toBe(false);
        expect(await page.isDisabled('#buy-onsite'), 'the buyer is stuck').toBe(false);
        expect(await page.textContent('#buy-onsite')).toBe('Start The Blueprint, $99');

        /* Clear the box and continue at the regular price. */
        answerWith({ status: 200, body: { clientSecret: 'cs_secret_stub' } });
        await page.fill('#promo-code', '');
        await page.click('#buy-onsite');
        await page.waitForFunction(() => window.__mounted === true);
        expect(requests).toHaveLength(2);
        expect(requests[1].body, 'the retry still carried the cleared code').toBeNull();
        await page.close();
    });

    test('"CODES UNAVAILABLE" IS NOT BLAMED ON THE CODE', async () => {
        const { page } = await open({ query: '?promo=FINISH2026',
            session: { status: 503, body: { error: 'Codes are unavailable right now.', code: 'code_unavailable' } } });
        await page.click('#buy-onsite');
        await page.waitForFunction(() => /unavailable/.test(document.getElementById('code-msg').textContent));
        expect(await page.textContent('#code-msg')).toMatch(/Codes are unavailable right now/);
        expect(await visible(page, '#checkout-error')).toBe(false);
        await page.close();
    });

    test('A GENUINE CHECKOUT FAILURE STILL SHOWS THE CHECKOUT ERROR', async () => {
        const { page } = await open({ session: { status: 502, body: { error: 'Checkout is unavailable right now.' } } });
        await page.click('#buy-onsite');
        await page.waitForSelector('#checkout-error:not([hidden])');
        expect(await page.textContent('#checkout-diagnostic')).toMatch(/HTTP 502/);
        await page.close();
    });
});
