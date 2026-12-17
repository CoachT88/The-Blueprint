import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import { startServer, launchOptions } from './harness.js';

/**
 * The storefront at "/" and The Blueprint's page at /blueprint/, driven in a real browser from a 320px phone to a 1440px
 * desktop: both products render with their screenshots, nothing overflows sideways, every button is a full touch target,
 * the first button is on a phone's first screen (an in-app browser's shorter one included), the menus work with JavaScript
 * off, each product link goes where it says, and neither page makes a third-party request.
 */
const SIZES = [[320, 640], [360, 740], [390, 844], [390, 664], [430, 932], [768, 1024], [1024, 900], [1440, 900]];
/* Where the first button has to be on the first screen without scrolling: the phones people buy on (390x664 is the same
   phone inside an app's browser, with its toolbars), and the tablet and laptops. At 320px, a width now found only on the
   oldest small phones, the hero and the first card's text are taller than a short screen; the button is the first thing
   after them, and the test still holds it above the screenshots. */
const FIRST_SCREEN = new Set(['360x740', '390x844', '390x664', '430x932', '768x1024', '1024x900', '1440x900']);
const BA = 'https://bedroomathlete.theblueprint.site/';

let srv, browser;
beforeAll(async () => { srv = await startServer(); browser = await chromium.launch(launchOptions()); }, 90_000);
afterAll(async () => { await browser?.close(); await srv?.close(); });

async function open(pathname, width, height = 900, options = {}) {
    const page = await browser.newPage({ viewport: { width, height }, ...options });
    page.errors = []; page.foreign = []; page.notFound = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    /* A browser asks for /favicon.ico on its own and the site has never had one (every page, not just these); anything else that 404s is a defect. */
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) page.notFound.push(`${r.status()} ${r.url()}`); });
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    page.on('request', (r) => { if (!r.url().startsWith(srv.origin) && !/^(data|blob|about):/.test(r.url())) page.foreign.push(r.url()); });
    await page.goto(`${srv.origin}${pathname}`, { waitUntil: 'load', timeout: 60_000 });
    return page;
}

/** Lazy images load as they near the screen: bring each one into view, wait for all, then go back to the top. */
async function loadImages(page, selector) {
    for (const img of await page.locator(selector).all()) await img.scrollIntoViewIfNeeded();
    await page.waitForFunction((s) => [...document.querySelectorAll(s)].every((i) => i.complete && i.naturalWidth > 0), selector, { timeout: 15_000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => scrollTo(0, 0));
}

/** The header and footer links and buttons showing at this width, with their sizes. */
const touchTargets = () => [...document.querySelectorAll('.st-brand, .st-nav > a, .st-drop > summary, .st-buy, .st-menu > summary, .st-foot nav a')]
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => { const r = el.getBoundingClientRect(); return { what: el.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) }; });

describe('/ sells Bedroom Athlete and The Blueprint', () => {
    for (const [w, h] of SIZES) {
        test(`${w}x${h}: two cards with loaded screenshots, a price and a button each, the button before the screenshots, no sideways scroll`, async () => {
            const page = await open('/', w, h);
            try {
                await loadImages(page, 'article.card img');
                const targets = await page.evaluate(touchTargets);
                const m = await page.evaluate(() => {
                    const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
                    const cs = (el) => getComputedStyle(el);
                    const cards = [...document.querySelectorAll('article.card')].map((c) => {
                        const btn = c.querySelector('a.pbtn');
                        return {
                            label: c.querySelector('.card-label').textContent.trim(), title: c.querySelector('h2').textContent.trim(),
                            price: c.querySelector('.price').textContent.trim(), btn: btn.textContent.trim(), href: btn.getAttribute('href'),
                            priceLineTops: [...c.querySelectorAll('.price-lines span')].map((s) => Math.round(s.getBoundingClientRect().top)),
                            card: box(c), button: box(btn), media: box(c.querySelector('.card-media')),
                            imgs: [...c.querySelectorAll('img')].map((i) => i.complete && i.naturalWidth > 0),
                            btnBg: cs(btn).backgroundColor, btnFg: cs(btn).color, btnRadius: cs(btn).borderTopLeftRadius,
                            cardBg: cs(c).backgroundColor, cardRadius: cs(c).borderTopLeftRadius, stripe: cs(c).borderTopColor, stripeW: cs(c).borderTopWidth,
                        };
                    });
                    return {
                        cards, scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
                        bodyBg: cs(document.body).backgroundColor, bodyFg: cs(document.body).color, bodyFont: cs(document.body).fontFamily,
                        h1Font: cs(document.querySelector('h1')).fontFamily, h1Case: cs(document.querySelector('h1')).textTransform,
                        fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight}`),
                        menu: document.querySelector('.st-menu').getClientRects().length > 0, nav: document.querySelector('.st-nav').getClientRects().length > 0,
                    };
                });
                expect(m.cards.map((c) => [c.label, c.title, c.href])).toEqual([['01 / The Mindset', 'Bedroom Athlete', BA], ['02 / The Training', 'The Blueprint', '/blueprint/']]);
                expect(m.cards[0].price).toBe('$29One-time payment for full access Free preview');
                expect(m.cards[1].price).toBe('$99One-time payment No subscription');
                for (const c of m.cards) expect(c.priceLineTops[1], `${c.title}: the price lines should stack`).toBeGreaterThan(c.priceLineTops[0]);
                expect(m.cards.map((c) => c.btn)).toEqual(['Start reading free', 'Explore the training app']);
                /* The palette: a near-black ground, off-white text, a red accent for the mindset and a blue one for the training,
                   pure white on both buttons, 8px cards and 4px buttons; Barlow Condensed headings, Barlow text, both served here. */
                expect(m.bodyBg).toBe('rgb(11, 14, 20)');
                expect(m.bodyFg).toBe('rgb(245, 247, 250)');
                expect(m.bodyFont).toMatch(/^"?Barlow"?,/);
                expect(m.h1Font).toMatch(/^"?Barlow Condensed/);
                expect(m.h1Case).toBe('uppercase');
                for (const f of ['Barlow 400', 'Barlow 700', 'Barlow Condensed 700', 'Barlow Condensed 800']) expect(m.fonts, `${f} did not load`).toContain(f);
                expect(m.cards.map((c) => [c.btnBg, c.stripe])).toEqual([['rgb(220, 53, 69)', 'rgb(220, 53, 69)'], ['rgb(37, 99, 235)', 'rgb(37, 99, 235)']]);
                for (const c of m.cards) {
                    expect([c.btnFg, c.btnRadius, c.cardBg, c.cardRadius, c.stripeW], c.title).toEqual(['rgb(255, 255, 255)', '4px', 'rgb(20, 25, 35)', '8px', '4px']);
                    expect(c.imgs, `${c.title} screenshots`).toEqual([true, true]);
                    expect(c.button.h, c.title).toBeGreaterThanOrEqual(44);
                    expect(c.button.bottom, `${c.title}: the button must come before the screenshots`).toBeLessThanOrEqual(c.media.top);
                    expect(c.card.left >= 0 && c.card.right <= m.innerW, `${c.title} card is cut off`).toBe(true);
                }
                if (FIRST_SCREEN.has(`${w}x${h}`)) expect(m.cards[0].button.bottom, 'the first button is below the first screen').toBeLessThanOrEqual(h);
                if (w >= 860) {
                    /* Side by side, with the prices, buttons and screenshot panels on one line, and on a laptop both buttons on the first screen. */
                    expect(Math.abs(m.cards[0].card.top - m.cards[1].card.top)).toBeLessThanOrEqual(1);
                    expect(Math.abs(m.cards[0].button.top - m.cards[1].button.top), 'the buttons are not on one line').toBeLessThanOrEqual(1);
                    expect(Math.abs(m.cards[0].media.top - m.cards[1].media.top), 'the screenshot panels are not on one line').toBeLessThanOrEqual(1);
                    expect(m.cards[1].button.bottom).toBeLessThanOrEqual(h);
                } else {
                    expect(m.cards[1].card.top).toBeGreaterThan(m.cards[0].card.bottom);
                }
                /* Below 960px the products, Customer access and help live in one Menu; from 960px they are in the bar. */
                expect([m.menu, m.nav]).toEqual(w < 960 ? [true, false] : [false, true]);
                for (const t of targets) expect(t.h >= 44 && t.w >= 44, `"${t.what}" is ${t.w}x${t.h}, under 44px`).toBe(true);
                expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
                expect(page.foreign, 'a third-party request was made').toEqual([]);
                expect(page.errors).toEqual([]);
                expect(page.notFound).toEqual([]);
            } finally { await page.close(); }
        }, 60_000);
    }

    test('the Blueprint card leads to the sales page, and its checkout offer is there', async () => {
        const page = await open('/', 390, 844);
        try {
            await page.click('article.card a.pbtn[href="/blueprint/"]');
            await page.waitForURL((u) => u.pathname === '/blueprint/', { timeout: 15_000 });
            expect(await page.locator('#get').count()).toBeGreaterThan(0);
        } finally { await page.close(); }
    }, 60_000);

    test('the whole Bedroom Athlete card, screenshots included, opens the book on its own site', async () => {
        const page = await open('/', 390, 844);
        try {
            /* Answered here, so the test never reaches the live book. */
            await page.route(`${BA}**`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Bedroom Athlete</title>' }));
            const media = page.locator('article.card.mindset .card-media');
            await media.scrollIntoViewIfNeeded();
            const b = await media.boundingBox();
            await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);   // the screenshots, not the button: the button's link covers the card
            await page.waitForURL(BA, { timeout: 15_000 });
            expect(await page.title()).toBe('Bedroom Athlete');
        } finally { await page.close(); }
    }, 60_000);

    test('old links and the member forwarders still work from /', async () => {
        const get = await open('/#get', 390);
        try { await get.waitForURL((u) => u.pathname === '/blueprint/' && u.hash === '#get', { timeout: 15_000 }); } finally { await get.close(); }
        const rec = await open('/#access_token=abc&type=recovery', 390);
        try { await rec.waitForURL((u) => u.pathname === '/app/', { timeout: 15_000 }); } finally { await rec.close(); }
    }, 60_000);
});

describe('/blueprint/ in the same design, with its screenshots and checkout', () => {
    for (const [w, h] of SIZES) {
        test(`${w}x${h}: the hero button, its screenshot and all four gallery screenshots load, the checkout button is offered, no sideways scroll`, async () => {
            const page = await open('/blueprint/', w, h);
            try {
                await loadImages(page, 'img');
                const targets = await page.evaluate(touchTargets);
                const m = await page.evaluate(() => {
                    const cs = (el) => getComputedStyle(el);
                    const hero = document.querySelector('.hero .btn'), r = hero.getBoundingClientRect();
                    const buy = document.getElementById('buy-onsite'), stBuy = document.querySelector('.st-buy');
                    return {
                        hero: { text: hero.textContent.trim(), href: hero.getAttribute('href'), bottom: Math.round(r.bottom + scrollY), h: Math.round(r.height), bg: cs(hero).backgroundColor, fg: cs(hero).color, radius: cs(hero).borderTopLeftRadius },
                        imgs: [...document.querySelectorAll('img')].map((i) => [i.getAttribute('src'), i.complete && i.naturalWidth > 0]),
                        buy: { hidden: buy.hidden, text: buy.textContent.trim() },
                        stBuy: stBuy.getClientRects().length > 0,
                        bodyBg: cs(document.body).backgroundColor, h1Font: cs(document.querySelector('h1')).fontFamily,
                        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
                    };
                });
                expect(m.imgs).toEqual([
                    ['/img/app-today-480.jpg', true], ['/img/app-today-2026.jpg', true], ['/img/app-sessions-2026.jpg', true],
                    ['/img/app-recovery-2026.jpg', true], ['/img/app-guided-practice-2026.jpg', true],
                ]);
                expect(m.hero).toMatchObject({ text: 'Get The Blueprint, $99', href: '#get', bg: 'rgb(37, 99, 235)', fg: 'rgb(255, 255, 255)', radius: '4px' });
                expect(m.hero.h).toBeGreaterThanOrEqual(44);
                if (FIRST_SCREEN.has(`${w}x${h}`)) expect(m.hero.bottom, 'the hero button is below the first screen').toBeLessThanOrEqual(h);
                expect(m.buy).toEqual({ hidden: false, text: 'Start The Blueprint, $99' });
                expect(m.stBuy, 'the header buy button shows from 560px').toBe(w >= 560);
                expect(m.bodyBg).toBe('rgb(11, 14, 20)');
                expect(m.h1Font).toMatch(/^"?Barlow Condensed/);
                for (const t of targets) expect(t.h >= 44 && t.w >= 44, `"${t.what}" is ${t.w}x${t.h}, under 44px`).toBe(true);
                expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
                expect(page.foreign, 'a third-party request was made').toEqual([]);
                expect(page.errors).toEqual([]);
                expect(page.notFound).toEqual([]);
            } finally { await page.close(); }
        }, 60_000);
    }
});

describe('the menus work without JavaScript, on both pages', () => {
    for (const p of ['/', '/blueprint/']) {
        test(`${p} on a phone: Menu opens a sheet with both products, both ways back in and the help pages, by tap or keyboard`, async () => {
            const page = await open(p, 390, 844, { javaScriptEnabled: false });
            try {
                const summary = page.locator('.st-menu > summary'), sheet = page.locator('.st-sheet');
                expect(await page.locator('.st-nav').isVisible()).toBe(false);
                expect(await sheet.isVisible()).toBe(false);
                await summary.click();
                await sheet.waitFor({ state: 'visible', timeout: 5_000 });
                const links = await sheet.locator('a').evaluateAll((as) => as.map((a) => { const r = a.getBoundingClientRect(); return { t: a.querySelector('b').textContent, href: a.getAttribute('href'), h: r.height, l: r.left, r: r.right }; }));
                expect(links.map((l) => [l.t, l.href])).toEqual([
                    ['Bedroom Athlete', BA], ['The Blueprint', '/blueprint/'], ['Blueprint member sign in', '/app/'], ['Bedroom Athlete access', BA],
                    ['Safety', '/safety/'], ['FAQ and privacy', '/faq/'], ['Support', '/support/'],
                ]);
                for (const l of links) expect(l.h >= 44 && l.l >= 0 && l.r <= 390, `${l.t}: ${l.h}px tall, ${l.l} to ${l.r}`).toBe(true);
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
                await summary.focus();
                await page.keyboard.press('Enter');
                expect(await page.locator('.st-menu').getAttribute('open')).toBeNull();
                await page.keyboard.press('Enter');
                expect(await page.locator('.st-menu').getAttribute('open')).not.toBeNull();
            } finally { await page.close(); }
        }, 60_000);

        test(`${p} on a desktop: Customer access opens with Blueprint member sign in and Bedroom Athlete access`, async () => {
            const page = await open(p, 1440, 900, { javaScriptEnabled: false });
            try {
                expect(await page.locator('.st-menu').isVisible()).toBe(false);
                expect(await page.locator('.st-nav > a').evaluateAll((as) => as.map((a) => [a.textContent, a.getAttribute('href')])))
                    .toEqual([['Bedroom Athlete', BA], ['The Blueprint', '/blueprint/']]);
                await page.locator('.st-drop > summary').click();
                const pop = page.locator('.st-pop');
                await pop.waitFor({ state: 'visible', timeout: 5_000 });
                const links = await pop.locator('a').evaluateAll((as) => as.map((a) => { const r = a.getBoundingClientRect(); return { t: a.querySelector('b').textContent, href: a.getAttribute('href'), h: r.height, r: r.right }; }));
                expect(links.map((l) => [l.t, l.href])).toEqual([['Blueprint member sign in', '/app/'], ['Bedroom Athlete access', BA]]);
                for (const l of links) expect(l.h >= 44 && l.r <= 1440, `${l.t}: ${l.h}px tall, right edge ${l.r}`).toBe(true);
            } finally { await page.close(); }
        }, 60_000);
    }
});

describe('The Long Game is gone', () => {
    test('/long-game/ answers 404, and neither shop page links to it or names it', async () => {
        expect((await fetch(`${srv.origin}/long-game/`)).status).toBe(404);
        for (const p of ['/', '/blueprint/']) {
            const page = await open(p, 1440, 900);
            try {
                expect(await page.locator('a[href*="long-game"]').count(), p).toBe(0);
                expect(await page.evaluate(() => document.documentElement.textContent), p).not.toMatch(/long game/i);
            } finally { await page.close(); }
        }
    }, 60_000);
});
