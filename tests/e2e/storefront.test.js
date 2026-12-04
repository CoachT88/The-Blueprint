import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import { startServer, launchOptions } from './harness.js';

/**
 * The storefront at "/", driven in a real browser: both flagship products render with their artwork, nothing overflows
 * sideways at phone and desktop widths, the page makes no third-party request, the member sign-in link is visible, and
 * The Long Game card leads to a page whose calls to action are inert until production is verified.
 */
const WIDTHS = [['320', 320], ['390', 390], ['768', 768], ['1280', 1280]];

let srv, browser;
beforeAll(async () => { srv = await startServer(); browser = await chromium.launch(launchOptions()); }, 90_000);
afterAll(async () => { await browser?.close(); await srv?.close(); });

async function open(pathname, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.errors = []; page.foreign = []; page.notFound = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    /* A browser asks for /favicon.ico on its own and the site has never had one (every page, not just these); anything else that 404s is a defect. */
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) page.notFound.push(`${r.status()} ${r.url()}`); });
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    page.on('request', (r) => { if (!r.url().startsWith(srv.origin) && !/^(data|blob|about):/.test(r.url())) page.foreign.push(r.url()); });
    await page.goto(`${srv.origin}${pathname}`, { waitUntil: 'load', timeout: 60_000 });
    return page;
}

describe('/ shows The Blueprint and The Long Game', () => {
    for (const [tag, w] of WIDTHS) {
        test(`${tag}px: two cards with loaded artwork, a visible price and button each, no sideways scroll`, async () => {
            const page = await open('/', w);
            try {
                /* The artwork is lazy-loaded, as it should be: bring each card into view, then wait for its image. */
                for (const img of await page.locator('article.card img').all()) await img.scrollIntoViewIfNeeded();
                await page.waitForFunction(() => [...document.querySelectorAll('article.card img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 15_000 }).catch(() => {});
                await page.evaluate(() => scrollTo(0, 0));
                const m = await page.evaluate(() => {
                    const cards = [...document.querySelectorAll('article.card')].map((c) => {
                        const img = c.querySelector('img'), btn = c.querySelector('a.pbtn'), r = c.getBoundingClientRect();
                        const br = btn.getBoundingClientRect();
                        return { title: c.querySelector('h2').textContent.trim(), price: c.querySelector('.price').textContent.trim(),
                                 imgLoaded: img.complete && img.naturalWidth > 0, btn: btn.textContent.trim(), href: btn.getAttribute('href'),
                                 btnVisible: br.width > 0 && br.height >= 44 && br.right <= innerWidth + 1, inside: r.left >= 0 && r.right <= innerWidth + 1,
                                 btnTop: br.top + scrollY, btnLeftInCard: Math.round(br.left - r.left), btnW: Math.round(br.width), cardW: Math.round(r.width),
                                 btnBg: getComputedStyle(btn).backgroundColor, btnFg: getComputedStyle(btn).color, btnRadius: parseFloat(getComputedStyle(btn).borderTopLeftRadius),
                                 cardRadius: parseFloat(getComputedStyle(c).borderTopLeftRadius), cardBorder: getComputedStyle(c).borderLeftColor, frame: c.dataset.frame, topBar: getComputedStyle(c).borderTopColor, topBarW: getComputedStyle(c).borderTopWidth };
                    });
                    return { cards, scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
                             bodyBg: getComputedStyle(document.body).backgroundColor, bodyFg: getComputedStyle(document.body).color,
                             h1Font: getComputedStyle(document.querySelector('h1')).fontFamily, h1Case: getComputedStyle(document.querySelector('h1')).textTransform,
                             fontLoaded: document.fonts.check('800 20px "Barlow Condensed"') };
                });
                expect(m.cards.map((c) => c.title)).toEqual(['The Blueprint', 'The Long Game']);
                expect(m.cards.map((c) => c.href)).toEqual(['/blueprint/', '/long-game/']);
                expect(m.cards[0].price).toMatch(/^\$99/);
                expect(m.cards[1].price).toMatch(/^\$29/);
                expect(m.cards[0].btn).toBe('OPEN PLAYBOOK');
                expect(m.cards[1].btn).toBe('REVIEW THE TAPE');
                /* Film room: slate board, chalk text, chalk-orange buttons with slate text, sharp 2px edges, condensed uppercase headings. */
                expect(m.bodyBg).toBe('rgb(18, 20, 19)');
                expect(m.bodyFg).toBe('rgb(242, 239, 233)');
                expect(m.h1Font).toMatch(/^"?Barlow Condensed/);
                expect(m.h1Case).toBe('uppercase');
                expect(m.fontLoaded, 'the self-hosted condensed face did not load').toBe(true);
                for (const c of m.cards) {
                    expect(c.btnBg, c.title).toBe('rgb(232, 106, 36)');
                    expect(c.btnFg, c.title).toBe('rgb(18, 20, 19)');
                    expect(c.btnRadius, c.title).toBeLessThanOrEqual(4);
                    expect(c.cardRadius, c.title).toBeLessThanOrEqual(4);
                    expect(c.cardBorder, c.title).toMatch(/^rgba\(242, 239, 233, 0\.2[12]\d*\)$/);
                }
                expect(m.cards.map((c) => c.frame)).toEqual(['play', 'tape']);
                expect(m.cards[0].topBar).toBe('rgb(232, 106, 36)');
                expect(m.cards[1].topBar).toBe('rgb(242, 239, 233)');
                expect(m.cards.map((c) => c.topBarW)).toEqual(['4px', '4px']);
                /* The two buttons are built the same: same width as their cards' content, same inset, and on desktop the same row. */
                expect(m.cards[0].btnLeftInCard).toBe(m.cards[1].btnLeftInCard);
                expect(Math.abs(m.cards[0].btnW - m.cards[1].btnW)).toBeLessThanOrEqual(1);
                expect(m.cards[0].btnW).toBe(m.cards[0].cardW - 2 * (m.cards[0].btnLeftInCard));
                if (w >= 700) expect(Math.abs(m.cards[0].btnTop - m.cards[1].btnTop), 'the buttons are not on one line').toBeLessThanOrEqual(1);
                for (const c of m.cards) { expect(c.imgLoaded, `${c.title} artwork did not load`).toBe(true); expect(c.btnVisible, c.title).toBe(true); expect(c.inside, c.title).toBe(true); }
                expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
                expect(await page.locator('a[href="/app/"]', { hasText: 'Blueprint member sign in' }).first().isVisible()).toBe(true);
                expect(page.foreign, 'a third-party request was made').toEqual([]);
                expect(page.errors).toEqual([]);
                expect(page.notFound).toEqual([]);
            } finally { await page.close(); }
        }, 60_000);
    }

    test('the Blueprint card leads to the sales page, and its checkout offer is there', async () => {
        const page = await open('/', 390);
        try {
            await page.click('article.card a.pbtn[href="/blueprint/"]');
            await page.waitForURL((u) => u.pathname === '/blueprint/', { timeout: 15_000 });
            expect(await page.locator('#get').count()).toBeGreaterThan(0);
        } finally { await page.close(); }
    }, 60_000);

    test('the Long Game card leads to its product page with title, price, subtitle and both calls to action, inert, with no way to pay', async () => {
        const page = await open('/', 390);
        try {
            await page.click('article.card a.pbtn[href="/long-game/"]');
            await page.waitForURL((u) => u.pathname === '/long-game/', { timeout: 15_000 });
            expect(await page.locator('h1').textContent()).toBe('The Long Game');
            expect(await page.evaluate(() => getComputedStyle(document.querySelector('h1')).textTransform)).toBe('uppercase');
            expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(18, 20, 19)');
            const main = await page.locator('main').innerText();
            expect(main).toContain('Unlock The Long Game'.toUpperCase());
            expect(main).toContain('Read Principle 1 Free'.toUpperCase());
            expect(main.toLowerCase()).not.toMatch(/email me when|opens soon|not open yet|waitlist|coming soon/);
            /* Until production is verified both are disabled buttons: no link to follow, nothing to click through. */
            expect(await page.$$eval('main #unlock, main #free', (els) => els.map((e) => [e.tagName, e.disabled, e.hasAttribute('href')]))).toEqual([['BUTTON', true, false], ['BUTTON', true, false]]);
            /* The secondary action: a 2px chalk outline with chalk text on the slate board, never filled orange like a primary. */
            const sec = await page.evaluate(() => { const b = document.querySelector('button.pbtn-ghost'), cs = getComputedStyle(b); return { bw: cs.borderTopWidth, bc: cs.borderTopColor, fg: cs.color, bg: cs.backgroundColor, r: parseFloat(cs.borderTopLeftRadius) }; });
            expect(sec).toEqual({ bw: '2px', bc: 'rgb(242, 239, 233)', fg: 'rgb(242, 239, 233)', bg: 'rgba(0, 0, 0, 0)', r: 2 });
            expect(await page.locator('.sub').textContent()).toContain('11 Non-Negotiable Principles for Lifelong Sexual Health and Performance');
            expect(await page.locator('.price').textContent()).toContain('$29');
            expect(await page.locator('#get').count()).toBe(0);
            const hrefs = await page.$$eval('main a', (as) => as.map((a) => a.getAttribute('href')));
            expect(hrefs.filter((h) => /^https?:/.test(h))).toEqual([]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            expect(page.foreign).toEqual([]);
            expect(page.errors).toEqual([]);
            expect(page.notFound).toEqual([]);
        } finally { await page.close(); }
    }, 60_000);

    test('old links and the member forwarders still work from /', async () => {
        const get = await open('/#get', 390);
        try { await get.waitForURL((u) => u.pathname === '/blueprint/' && u.hash === '#get', { timeout: 15_000 }); } finally { await get.close(); }
        const rec = await open('/#access_token=abc&type=recovery', 390);
        try { await rec.waitForURL((u) => u.pathname === '/app/', { timeout: 15_000 }); } finally { await rec.close(); }
    }, 60_000);
});
