import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import { startServer, launchOptions } from './harness.js';

/**
 * The storefront at "/", driven in a real browser: both flagship products render with their artwork, nothing overflows
 * sideways at phone and desktop widths, the page makes no third-party request, the member sign-in link is visible, and
 * The Long Game's preview leads to a page that cannot start a payment.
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
                                 btnVisible: br.width > 0 && br.height >= 44 && br.right <= innerWidth + 1, inside: r.left >= 0 && r.right <= innerWidth + 1 };
                    });
                    return { cards, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
                });
                expect(m.cards.map((c) => c.title)).toEqual(['The Blueprint', 'The Long Game']);
                expect(m.cards.map((c) => c.href)).toEqual(['/blueprint/', '/long-game/']);
                expect(m.cards[0].price).toMatch(/^\$99/);
                expect(m.cards[1].price).toMatch(/^\$29/);
                expect(m.cards[1].btn).toBe('Preview');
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

    test('the Long Game card leads to a preview page with its title, price and subtitle, and no way to pay', async () => {
        const page = await open('/', 390);
        try {
            await page.click('article.card a.pbtn[href="/long-game/"]');
            await page.waitForURL((u) => u.pathname === '/long-game/', { timeout: 15_000 });
            expect(await page.locator('h1').textContent()).toBe('The Long Game');
            expect(await page.locator('.sub').textContent()).toContain('11 Principles for Lifelong Sexual Health and Performance');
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
