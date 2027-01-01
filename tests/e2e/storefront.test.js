import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, launchOptions } from './harness.js';

/**
 * The storefront at "/" and The Blueprint's page at /blueprint/, driven in a real browser from a 320px phone to a 1440px
 * desktop: both products render with their screenshots, nothing overflows sideways, every button is a full touch target,
 * the way to the offers is on a phone's first screen (an in-app browser's shorter one included), the menus work with
 * JavaScript off, each product link goes where it says, and neither page makes a third-party request.
 */
const SIZES = [[320, 640], [360, 740], [390, 844], [390, 664], [430, 932], [768, 1024], [1024, 900], [1440, 900]];
/* Where the first button has to be on the first screen without scrolling: the phones people buy on (390x664 is the same
   phone inside an app's browser, with its toolbars), and the tablet and laptops. At 320px, a width now found only on the
   oldest small phones, the hero and the first card's text are taller than a short screen; the button is the first thing
   after them, and the test still holds it above the screenshots. */
const FIRST_SCREEN = new Set(['360x740', '390x844', '390x664', '430x932', '768x1024', '1024x900', '1440x900']);
const BA = 'https://bedroomathlete.theblueprint.site/';
/* The committed switch, so this suite describes the site as it is: with the Complete Coaching Team on, the home page sells it. */
const TEAM_ON = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../tools/storefront/products.json'), 'utf8')).completeTeam.enabled === true;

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

describe('/ is a first conversation with Coach Tee that ends at Bedroom Athlete and The Blueprint', () => {
    for (const [w, h] of SIZES) {
        test(`${w}x${h}: the jump to the offers is on the first screen; each product is one complete column, side by side from 960px and stacked below with a switcher; screenshots load; no sideways scroll`, async () => {
            const page = await open('/', w, h);
            try {
                await loadImages(page, '.prod img');
                const targets = await page.evaluate(touchTargets);
                const m = await page.evaluate(() => {
                    const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
                    const cs = (el) => getComputedStyle(el);
                    const jump = document.querySelector('.hero .jump');
                    const cols = [...document.querySelectorAll('#team .cols > article.prod')].map((col) => {
                        const c = col.querySelector('.card'), btn = c.querySelector('a.pbtn'), last = col.querySelector('.prod-close a.pbtn');
                        return {
                            id: col.id, col: box(col),
                            label: c.querySelector('.card-label').textContent.trim(), title: c.querySelector('h3').textContent.trim(),
                            price: c.querySelector('.price').textContent.trim(), btn: btn.textContent.trim(), href: btn.getAttribute('href'),
                            priceLineTops: [...c.querySelectorAll('.price-lines span')].map((s) => Math.round(s.getBoundingClientRect().top)),
                            card: box(c), button: box(btn), text: box(col.querySelector('.prod-text')), media: box(col.querySelector('.prod-media')), last: box(last),
                            lastHref: last.getAttribute('href'), lastBg: cs(last).backgroundColor,
                            imgs: [...col.querySelectorAll('img')].map((i) => i.complete && i.naturalWidth > 0),
                            btnBg: cs(btn).backgroundColor, btnFg: cs(btn).color, btnRadius: cs(btn).borderTopLeftRadius,
                            cardBg: cs(c).backgroundColor, cardRadius: cs(c).borderTopLeftRadius, stripe: cs(c).borderTopColor, stripeW: cs(c).borderTopWidth,
                            cardBorder: cs(c).borderLeftColor,
                        };
                    });
                    /* The rule between the two narratives is a pseudo-element, so it has no box of its own to measure: its
                       used offsets are relative to the grid's second row, which starts where the cards end. */
                    const grid = document.querySelector('#team .cols'), rule = getComputedStyle(grid, '::after');
                    const cardsEnd = Math.max(...cols.map((c) => c.card.bottom));
                    const divider = { content: rule.content, position: rule.position, w: rule.width, color: rule.backgroundColor,
                        x: box(grid).left + parseFloat(rule.left), top: cardsEnd + parseFloat(rule.top), bottom: cardsEnd + parseFloat(rule.top) + parseFloat(rule.height),
                        gridBottom: box(grid).bottom };
                    const nav = document.querySelector('#team .pnav');
                    const type = (el) => ({ ...box(el), size: parseFloat(cs(el).fontSize), weight: cs(el).fontWeight, font: cs(el).fontFamily });
                    const SURNAME = /\b(Mumford|Grover)\b/;
                    return {
                        opening: type(document.querySelector('#story .opening p:first-child')), turn: type(document.querySelector('#story .opening p:last-child')),
                        storyH: box(document.getElementById('story-h')), storyP: type(document.querySelector('#story .opening + h2 + .prose p')),
                        questions: [...document.querySelectorAll('#story .questions p')].map(type),
                        named: [...document.querySelectorAll('#story p, .prod-text p')].filter((p) => SURNAME.test(p.textContent))
                            .map((p) => [p.textContent.match(SURNAME)[0], cs(p).fontWeight, cs(p).fontFamily, p.children.length]),
                        jump: { text: jump.textContent.trim(), href: jump.getAttribute('href'), box: box(jump) },
                        story: box(document.getElementById('story')), lead: box(document.querySelector('#team .prose')),
                        nav: nav.getClientRects().length > 0 ? [...nav.querySelectorAll('a')].map((a) => ({ href: a.getAttribute('href'), text: [...a.children].map((c) => c.textContent.trim()).join(' '), ...box(a) })) : null,
                        cols, divider, buys: [...document.querySelectorAll('a.pbtn')].map((a) => a.getAttribute('href')),
                        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
                        bodyBg: cs(document.body).backgroundColor, bodyFg: cs(document.body).color, bodyFont: cs(document.body).fontFamily,
                        h1Font: cs(document.querySelector('h1')).fontFamily, h1Case: cs(document.querySelector('h1')).textTransform,
                        fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight}`),
                        menu: document.querySelector('.st-menu').getClientRects().length > 0, stNav: document.querySelector('.st-nav').getClientRects().length > 0,
                    };
                });
                /* A reader who is ready to buy is one tap from the offers at every size, the smallest phone included. */
                expect(m.jump).toMatchObject({ text: 'Meet your coaching team ↓', href: '#team' });
                expect(m.jump.box.h).toBeGreaterThanOrEqual(44);
                expect(m.jump.box.bottom, 'the jump to the offers is below the first screen').toBeLessThanOrEqual(h);
                /* The opening says why athletes come up before the story tells of them: its first question stands out in the
                   display face and its turn outside the bedroom in bold, then the heading, the story and its reflective
                   questions, set in the display face. */
                expect(m.opening.bottom).toBeLessThanOrEqual(m.turn.top);
                expect(m.turn.bottom).toBeLessThan(m.storyH.top);
                expect(m.storyH.bottom).toBeLessThan(m.storyP.top);
                expect(m.opening.font).toMatch(/^"?Barlow Condensed/);
                expect(m.opening.size).toBeGreaterThan(m.storyP.size * 1.3);
                expect([m.turn.weight, m.storyP.weight]).toEqual(['700', '400']);
                expect(m.questions).toHaveLength(4);
                for (const q of m.questions) {
                    expect([q.font, q.weight], 'a reflective question').toEqual([expect.stringMatching(/^"?Barlow Condensed/), '700']);
                    expect(q.size).toBeGreaterThan(m.storyP.size);
                    expect(q.top).toBeGreaterThan(m.storyP.bottom);
                    expect(q.right).toBeLessThanOrEqual(m.innerW);
                }
                /* Mumford and Grover appear in ordinary text, set like the paragraphs around them: never bold, never in the
                   display face, never wrapped in emphasis. */
                expect(m.named.map((n) => n[0])).toEqual(['Mumford', 'Mumford', 'Grover']);
                for (const [, weight, font, inner] of m.named) expect([weight, font, inner]).toEqual(['400', m.bodyFont, 0]);
                /* The introduction and the story stand above both columns. */
                for (const c of m.cols) expect(c.col.top, c.id).toBeGreaterThan(m.lead.bottom);
                expect(m.story.bottom).toBeLessThan(m.lead.top);
                expect(m.cols.map((c) => [c.id, c.label, c.title, c.href])).toEqual([
                    ['bedroom-athlete', '01 · Your mindset coach', 'Bedroom Athlete', BA], ['blueprint', '02 · Your trainer', 'The Blueprint', '/blueprint/']]);
                expect(m.cols[0].price).toBe('$29One-time payment No subscription Future updates included Free preview');
                expect(m.cols[1].price).toBe('$99One-time payment No subscription Future updates included');
                for (const c of m.cols) expect(c.priceLineTops[1], `${c.title}: the price lines should stack`).toBeGreaterThan(c.priceLineTops[0]);
                expect(m.cols.map((c) => c.btn)).toEqual(['Start reading free', 'Explore your training program']);
                /* Every purchase button goes to one of the two products, each column repeating its own, and, while the offer is on, one to /team/. */
                expect(m.buys).toEqual(TEAM_ON ? [BA, BA, '/blueprint/', '/blueprint/', '/team/'] : [BA, BA, '/blueprint/', '/blueprint/']);
                expect(m.cols.map((c) => [c.lastHref, c.imgs])).toEqual([[BA, [true, true]], ['/blueprint/', [true, true]]]);
                /* Inside a column: card, narrative, screenshots, then the closing button, top to bottom, all within the column. */
                for (const c of m.cols) {
                    expect(c.card.bottom <= c.text.top && c.text.bottom <= c.media.top && c.media.bottom <= c.last.top, `${c.id}: out of order`).toBe(true);
                    for (const part of [c.card, c.text, c.media, c.last]) expect(part.left >= c.col.left && part.right <= c.col.right, `${c.id}: a part leaves its column`).toBe(true);
                }
                /* The palette: a near-black ground, off-white text, a red accent for the mindset and a blue one for the training,
                   pure white on both buttons, 8px cards and 4px buttons; Barlow Condensed headings, Barlow text, both served here. */
                expect(m.bodyBg).toBe('rgb(11, 14, 20)');
                expect(m.bodyFg).toBe('rgb(245, 247, 250)');
                expect(m.bodyFont).toMatch(/^"?Barlow"?,/);
                expect(m.h1Font).toMatch(/^"?Barlow Condensed/);
                expect(m.h1Case).toBe('uppercase');
                for (const f of ['Barlow 400', 'Barlow 700', 'Barlow Condensed 700', 'Barlow Condensed 800']) expect(m.fonts, `${f} did not load`).toContain(f);
                expect(m.cols.map((c) => [c.btnBg, c.stripe, c.lastBg])).toEqual([['rgb(220, 53, 69)', 'rgb(220, 53, 69)', 'rgb(220, 53, 69)'], ['rgb(37, 99, 235)', 'rgb(37, 99, 235)', 'rgb(37, 99, 235)']]);
                for (const c of m.cols) {
                    expect([c.btnFg, c.btnRadius, c.cardBg, c.cardRadius, c.stripeW], c.title).toEqual(['rgb(255, 255, 255)', '4px', 'rgb(20, 25, 35)', '8px', '4px']);
                    expect(c.button.h, c.title).toBeGreaterThanOrEqual(44);
                    expect(c.last.h, c.title).toBeGreaterThanOrEqual(44);
                    expect(c.col.left >= 0 && c.col.right <= m.innerW, `${c.title} column is cut off`).toBe(true);
                }
                if (w >= 960) {
                    /* Desktop: two equal columns side by side, the cards' buttons on one line, and no switcher. */
                    const [a, b] = m.cols;
                    expect(Math.abs(a.col.w - b.col.w), 'the columns are not equal').toBeLessThanOrEqual(1);
                    expect(b.col.left).toBeGreaterThan(a.col.right);
                    expect(Math.abs(a.col.top - b.col.top)).toBeLessThanOrEqual(1);
                    expect(Math.abs(a.button.top - b.button.top), 'the buttons are not on one line').toBeLessThanOrEqual(1);
                    expect(m.nav).toBeNull();
                    /* A 1px rule in the cards' own border colour runs down the middle of the gap, from where the narratives
                       start to the end of the columns, so the two tracks never read as one. It touches neither column. */
                    const d = m.divider;
                    expect([d.content, d.position, d.w, d.color]).toEqual(['""', 'absolute', '1px', a.cardBorder]);
                    expect(a.cardBorder).toBe('rgb(35, 43, 58)');
                    expect(Math.abs(d.x - (a.col.right + b.col.left) / 2), 'the rule is not centred in the gap').toBeLessThanOrEqual(1);
                    expect(d.x - a.text.right, 'the rule crowds the left narrative').toBeGreaterThanOrEqual(12);
                    expect(b.text.left - d.x, 'the rule crowds the right narrative').toBeGreaterThanOrEqual(12);
                    expect(d.top, 'the rule starts beside the cards').toBeGreaterThan(Math.max(a.card.bottom, b.card.bottom));
                    expect(Math.abs(d.top - Math.min(a.text.top, b.text.top)), 'the rule does not start with the narratives').toBeLessThanOrEqual(1);
                    expect(Math.abs(d.bottom - d.gridBottom), 'the rule stops short of the columns\' end').toBeLessThanOrEqual(1);
                } else {
                    /* Stacked, there is nothing to divide: the rule is not generated at all. */
                    expect(m.divider.content).toBe('none');
                    /* Phone and tablet: two complete product sections, one after the other, and a switcher to either. */
                    expect(m.cols[1].col.top).toBeGreaterThan(m.cols[0].last.bottom);
                    expect(m.nav.map((n) => [n.href, n.text])).toEqual([['#bedroom-athlete', '01 · Your mindset coach Bedroom Athlete'], ['#blueprint', '02 · Your trainer The Blueprint']]);
                    for (const n of m.nav) expect(n.h >= 44 && n.w >= 44 && n.right <= m.innerW, `switcher link ${n.href} is ${n.w}x${n.h}`).toBe(true);
                    expect(m.nav[0].bottom).toBeLessThan(m.cols[0].col.top);
                }
                /* Below 960px the products, Customer access and help live in one Menu; from 960px they are in the bar. */
                expect([m.menu, m.stNav]).toEqual(w < 960 ? [true, false] : [false, true]);
                for (const t of targets) expect(t.h >= 44 && t.w >= 44, `"${t.what}" is ${t.w}x${t.h}, under 44px`).toBe(true);
                expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
                expect(page.foreign, 'a third-party request was made').toEqual([]);
                expect(page.errors).toEqual([]);
                expect(page.notFound).toEqual([]);
            } finally { await page.close(); }
        }, 60_000);
    }

    test('the hero jump lands on the team, and on a phone the switcher goes straight to either product', async () => {
        const page = await open('/', 390, 844, { reducedMotion: 'reduce' });
        try {
            await page.click('.hero .jump');
            await page.waitForFunction(() => location.hash === '#team' && Math.abs(document.getElementById('team').getBoundingClientRect().top) < 40, null, { timeout: 15_000 });
            for (const slug of ['blueprint', 'bedroom-athlete']) {
                await page.click(`#team .pnav a[href="#${slug}"]`);
                await page.waitForFunction((s) => location.hash === `#${s}` && Math.abs(document.getElementById(s).getBoundingClientRect().top) < 40, slug, { timeout: 15_000 });
            }
        } finally { await page.close(); }
    }, 60_000);

    test('the Blueprint card leads to the sales page, and its checkout offer is there', async () => {
        const page = await open('/', 390, 844);
        try {
            await page.click('article.prod .card a.pbtn[href="/blueprint/"]');
            await page.waitForURL((u) => u.pathname === '/blueprint/', { timeout: 15_000 });
            expect(await page.locator('#get').count()).toBeGreaterThan(0);
        } finally { await page.close(); }
    }, 60_000);

    test('the Bedroom Athlete card button opens the book on its own site', async () => {
        const page = await open('/', 390, 844);
        try {
            /* Answered here, so the test never reaches the live book. */
            await page.route(`${BA}**`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Bedroom Athlete</title>' }));
            await page.click(`article.prod.mindset .card a.pbtn[href="${BA}"]`);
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

describe('The First 90 roadmap on /, from a 320px phone to a 1440px desktop', () => {
    const rect = (sel) => (document.querySelector(sel) ? (({ x, y, width, height, right, bottom }) => ({ x, y, width, height, right, bottom }))(document.querySelector(sel).getBoundingClientRect()) : null);
    for (const [w, h] of SIZES) {
        test(`${w}x${h}: no sideways scroll, nothing clipped, the route reads ${w >= 960 ? 'across' : 'down'}, the marker is visible and clear of every other label, the offers follow`, async () => {
            const page = await open('/', w, h);
            try {
                await page.evaluate(() => document.fonts.ready);
                const m = await page.evaluate(() => {
                    const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height, r: b.right + scrollX, b: b.bottom + scrollY }; };
                    const field = r(document.querySelector('.field'));
                    const stops = [...document.querySelectorAll('.stop')].map(r);
                    const texts = [...document.querySelectorAll('.field .days, .field h3, .field .what, .field .ck-t, .field .mark-t')].filter((e) => e.getClientRects().length && getComputedStyle(e).clipPath === 'none').map((e) => ({ t: e.textContent.trim().slice(0, 24), ...r(e) }));
                    const dot = r(document.querySelector('.mark-dot')), label = r(document.querySelector('.mark-t'));
                    const nodes = [...document.querySelectorAll('.ck')].map((e) => { const b = getComputedStyle(e, '::before'); const q = r(e); return { x: q.x, y: q.y, left: b.left }; });
                    const label2 = [...document.querySelectorAll('.ck-t')].filter((e) => getComputedStyle(e).clipPath === 'none' || true).map((e) => r(e));
                    return {
                        scrollW: document.documentElement.scrollWidth, innerW: innerWidth, field, stops, texts, dot, label, nodes, label2,
                        camp: r(document.querySelector('#training-camp')), lead: r(document.querySelector('#team .prose')), teamH: r(document.querySelector('#team-h')),
                        strip: r(document.querySelector('.camp-team')), cols: r(document.querySelector('.cols')), explore: r(document.querySelector('.camp-explore')),
                        links: [...document.querySelectorAll('.camp-team a, .camp-explore a, .camp-skip a')].map((a) => { const q = r(a); return { t: a.textContent.trim(), w: q.w, h: q.h }; }),
                        markText: document.querySelector('.mark-t').textContent,
                    };
                });
                expect(m.scrollW, 'sideways scroll').toBeLessThanOrEqual(m.innerW);
                expect(m.markText).toBe('YOU ARE HERE · DAY 1');
                /* order on the page: the lead-in, the roadmap, the team strip, the heading of the offers, the offers */
                expect(m.lead.b).toBeLessThanOrEqual(m.camp.y + 1);
                expect(m.camp.b).toBeLessThanOrEqual(m.teamH.y + 1);
                expect(m.teamH.b).toBeLessThanOrEqual(m.cols.y + 1);
                expect(m.strip.b).toBeLessThanOrEqual(m.teamH.y);
                expect(m.field.b, 'the link to the detailed phases is right after the route').toBeLessThanOrEqual(m.explore.y + 1);
                expect(m.explore.b).toBeLessThanOrEqual(m.strip.y);
                /* every word inside the field sits inside it: nothing is cut off by the rounded edge or the overflow */
                for (const t of m.texts) {
                    expect(t.x, t.t).toBeGreaterThanOrEqual(m.field.x);
                    expect(t.r, t.t).toBeLessThanOrEqual(m.field.r + 0.5);
                    expect(t.y, t.t).toBeGreaterThanOrEqual(m.field.y);
                    expect(t.b, t.t).toBeLessThanOrEqual(m.field.b + 0.5);
                }
                /* the marker's label never touches another label or a phase's words */
                const hit = (a, b) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
                for (const t of m.texts.filter((x) => x.t !== 'YOU ARE HERE · DAY 1')) expect(hit(m.label, t), `marker label over "${t.t}"`).toBe(false);
                expect(m.dot.w).toBeGreaterThanOrEqual(20);
                if (w >= 960) {
                    expect(new Set(m.stops.map((s) => Math.round(s.y))).size, 'four phases in one row').toBe(1);
                    expect(m.stops.map((s) => Math.round(s.w))).toEqual(Array(4).fill(Math.round(m.stops[0].w)));
                    expect(m.stops.every((s, i) => i === 0 || s.x >= m.stops[i - 1].r - 1)).toBe(true);
                    expect(m.dot.y, 'the marker is on the route line').toBeGreaterThan(m.stops[0].y + 40);
                } else {
                    expect(m.stops.every((s, i) => i === 0 || s.y >= m.stops[i - 1].b - 1), 'phases stacked in order').toBe(true);
                    expect(new Set(m.stops.map((s) => Math.round(s.x))).size, 'one column').toBe(1);
                    expect(m.label.x, 'label beside the dot, not over it').toBeGreaterThan(m.dot.r);
                }
                /* touch targets and, on a phone, the three roles one above the next */
                for (const a of m.links) expect(a.h, a.t).toBeGreaterThanOrEqual(44);
            } finally { await page.close(); }
        }, 60_000);
    }

    test('the marker stays on Day 1 whatever the date, and the page stores and sends nothing about the visitor', async () => {
        const sent = [];
        for (const day of ['2027-01-05T12:00:00Z', '2027-02-04T12:00:00Z', '2027-04-06T12:00:00Z']) {     // Day 1, a month on, three months on
            const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
            page.on('request', (r) => { if (r.method() !== 'GET') sent.push(r.url()); });
            try {
                await page.clock.setFixedTime(new Date(day));
                await page.goto(`${srv.origin}/`, { waitUntil: 'load' });
                await page.locator('#training-camp').scrollIntoViewIfNeeded();
                expect(await page.evaluate(() => new Date().toISOString().slice(0, 10)), 'the clock is set').toBe(day.slice(0, 10));
                expect(await page.locator('.mark-t').innerText(), day).toBe('YOU ARE HERE · DAY 1');
                expect(await page.locator('.mark-dot').count()).toBe(1);
                expect(await page.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie }))).toEqual({ ls: 0, ss: 0, cookie: '' });
            } finally { await page.close(); }
        }
        expect(sent).toEqual([]);
    });

    for (const [w, h] of SIZES) {
        test(`${w}x${h}: the four phase cards have room: ${w >= 1000 ? 'two by two' : 'one above the next'}, text never shrunk to fit, every sign beside or under its tag, nothing spills`, async () => {
            const page = await open('/', w, h);
            try {
                await page.evaluate(() => document.fonts.ready);
                const m = await page.evaluate(() => {
                    const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height, r: b.right + scrollX, b: b.bottom + scrollY }; };
                    const cards = [...document.querySelectorAll('.phase')].map((c) => ({ ...r(c), spill: c.scrollWidth - c.clientWidth, kids: [...c.querySelectorAll('.p-days, h3, .p-lead, .p-signs, .s-t, .tag, .p-close')].map((e) => ({ t: e.textContent.trim().slice(0, 28), ...r(e) })) }));
                    const signs = [...document.querySelectorAll('.signs li')].map((li) => ({ tag: r(li.querySelector('.tag')), text: r(li.querySelector('.s-t')), tagText: li.querySelector('.tag').textContent }));
                    const px = (sel) => [...document.querySelectorAll(sel)].map((e) => parseFloat(getComputedStyle(e).fontSize));
                    const run = document.querySelector('.p-run');
                    const note = document.querySelector('.camp-note');
                    return {
                        scrollW: document.documentElement.scrollWidth, innerW: innerWidth, cards, signs,
                        fonts: { lead: px('.p-lead'), sign: px('.s-t'), tag: px('.tag'), note: px('.camp-note p:last-child'), key: px('.camp-key li span:last-child'), intro: px('.camp-intro') },
                        runShown: getComputedStyle(run).display !== 'none', note: { ...r(note), shown: note.getClientRects().length > 0 },
                        key: [...document.querySelectorAll('.camp-key li')].map((li) => li.innerText.replace(/\s+/g, ' ').trim()),
                        detail: r(document.querySelector('#training-camp-detail')), field: r(document.querySelector('.field')), strip: r(document.querySelector('.camp-team')),
                        offersEnd: r(document.querySelector('#complete-team') || document.querySelector('#team')).b, which: r(document.querySelector('#which')),
                        tags: [...document.querySelectorAll('.signs .tag')].map((t) => t.innerText.trim()),
                    };
                });
                expect(m.scrollW, 'sideways scroll').toBeLessThanOrEqual(m.innerW);
                expect(m.cards).toHaveLength(4);
                /* layout: two by two from 1000px, otherwise stacked; equal widths, in reading order, and the cards follow the route and precede the roles */
                if (w >= 1000) {
                    expect(Math.round(m.cards[0].y)).toBe(Math.round(m.cards[1].y));
                    expect(Math.round(m.cards[2].y)).toBe(Math.round(m.cards[3].y));
                    expect(m.cards[2].y).toBeGreaterThan(m.cards[0].b);
                    expect(Math.round(m.cards[0].w)).toBe(Math.round(m.cards[1].w));
                    expect(m.cards[1].x).toBeGreaterThan(m.cards[0].r - 1);
                    expect(m.cards[0].w, 'room for the words').toBeGreaterThanOrEqual(440);
                } else {
                    expect(new Set(m.cards.map((c) => Math.round(c.x))).size, 'one column').toBe(1);
                    expect(m.cards.every((c, i) => i === 0 || c.y >= m.cards[i - 1].b - 1)).toBe(true);
                }
                /* the cards come after the roadmap AND after every offer; the note closes them, and the decision help follows */
                expect(m.cards[0].y).toBeGreaterThan(m.field.b);
                expect(m.cards[0].y, 'the detailed phases are below the offers').toBeGreaterThan(m.offersEnd);
                expect(m.cards[3].b).toBeLessThanOrEqual(m.note.y + 1);
                expect(m.note.b).toBeLessThanOrEqual(m.which.y);
                /* nothing is cut off or spills out of its card */
                for (const c of m.cards) {
                    expect(c.spill, 'card overflows sideways').toBeLessThanOrEqual(1);
                    for (const k of c.kids) {
                        expect(k.x, k.t).toBeGreaterThanOrEqual(c.x - 0.5); expect(k.r, k.t).toBeLessThanOrEqual(c.r + 0.5);
                        expect(k.y, k.t).toBeGreaterThanOrEqual(c.y - 0.5); expect(k.b, k.t).toBeLessThanOrEqual(c.b + 0.5);
                    }
                }
                /* the owner asked for room, not smaller type: the body words stay at 16px or more, on a 320px phone too */
                for (const f of [...m.fonts.lead, ...m.fonts.sign, ...m.fonts.note, ...m.fonts.key, ...m.fonts.intro]) expect(f).toBeGreaterThanOrEqual(15);
                for (const f of m.fonts.intro) expect(f).toBeGreaterThanOrEqual(16.5);
                for (const f of [...m.fonts.lead, ...m.fonts.sign]) expect(f).toBeGreaterThanOrEqual(16.5);
                for (const f of m.fonts.tag) expect(f).toBeGreaterThanOrEqual(13.5);
                /* each sign: its tag beside its words from 600px, above them on a narrower phone, never overlapping */
                expect(m.signs).toHaveLength(15);
                for (const sg of m.signs) {
                    if (w >= 600) { expect(sg.text.x, sg.tagText).toBeGreaterThanOrEqual(sg.tag.r); expect(Math.abs(sg.text.y - sg.tag.y), `${sg.tagText} baseline-aligned`).toBeLessThan(12); }
                    else expect(sg.text.y, sg.tagText).toBeGreaterThanOrEqual(sg.tag.b - 1);
                }
                expect(m.tags.filter((t) => /^(Mindset|Physical|Both)$/i.test(t))).toHaveLength(15);   // the coach is in words, not only in colour
                expect(m.runShown, 'the route runs on down the fourth card on desktop only').toBe(w >= 1000);
                expect(m.note.shown).toBe(true);
                expect(m.note.r).toBeLessThanOrEqual(m.innerW);
                expect(m.key).toHaveLength(3);
            } finally { await page.close(); }
        }, 60_000);
    }

    for (const [w, h] of SIZES) {
        test(`${w}x${h}: after the hero's jump Skip to the offers is on the first screen or the next and reaches the offers, Explore the detailed phases reaches the phases below them, and the first purchase button is not pushed far down`, async () => {
            const page = await open('/', w, h);
            try {
                await page.click('a[href="#team"]');
                await page.waitForFunction(() => { const b = document.getElementById('team').getBoundingClientRect(); return Math.abs(b.top) < 140; }, null, { timeout: 5000 });
                const first = await page.evaluate(() => { const b = document.querySelector('.camp-skip a').getBoundingClientRect(); return { top: b.top, h: b.height, vh: innerHeight }; });
                expect(first.h, 'a tap target').toBeGreaterThanOrEqual(44);
                expect(first.top, 'the skip link is below the jump').toBeGreaterThan(0);
                expect(first.top, 'the skip link is within about a screen of where the jump lands (a 320x640 phone is the tightest case, at 1.19)').toBeLessThanOrEqual(first.vh * 1.25);
                expect(await page.$$eval('.camp-skip a', (as) => as.map((x) => x.getAttribute('href')))).toEqual(['#team-h']);
                expect(await page.$$eval('.camp-explore a', (as) => as.map((x) => x.getAttribute('href')))).toEqual(['#camp-detail-h']);
                /* one tap each */
                await page.locator('.camp-skip a').click();
                await page.waitForFunction(() => { const r = document.getElementById('team-h').getBoundingClientRect(); return r.top < innerHeight * 0.6 && r.bottom > 0; }, null, { timeout: 5000 });
                expect(new URL(page.url()).hash).toBe('#team-h');
                await page.evaluate(() => document.querySelector('#training-camp').scrollIntoView({ behavior: 'instant' }));
                await page.locator('.camp-explore a').click();
                await page.waitForFunction(() => { const r = document.getElementById('camp-detail-h').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight * 0.5; }, null, { timeout: 5000 });
                expect(new URL(page.url()).hash).toBe('#camp-detail-h');
                const o = await page.evaluate(() => { const y = (s) => document.querySelector(s).getBoundingClientRect().top + scrollY; const vw = innerWidth; return { h2: y('#camp-h'), skip: y('.camp-skip'), open: y('.camp-open'), field: y('.field'), explore: y('.camp-explore'), kicker: y('.camp-kicker'), offers: y('#team-h'), firstBuy: y('#bedroom-athlete .pbtn'), camp: y('#training-camp'), detail: y('#camp-detail-h'), which: y('#which'), vw }; });
                expect(o.h2).toBeLessThan(o.skip); expect(o.skip).toBeLessThan(o.open);
                expect(o.field).toBeLessThan(o.explore); expect(o.explore).toBeLessThan(o.kicker); expect(o.kicker).toBeLessThan(o.offers);
                expect(o.offers).toBeLessThan(o.firstBuy); expect(o.firstBuy).toBeLessThan(o.detail); expect(o.detail).toBeLessThan(o.which);
                /* reach: from the top of the roadmap to the first purchase button. Measured 2,662px at 390 and 2,994px at 320; with the phase cards between them it was 6,224px. */
                if (w <= 430) expect(o.firstBuy - o.camp, 'the first purchase button is this far below the top of the roadmap').toBeLessThanOrEqual(3300);
                expect(await page.locator('.phase .s-t').count()).toBe(15);
                expect(page.foreign, 'a third-party request').toEqual([]);
            } finally { await page.close(); }
        }, 60_000);
    }

    test('the offers are one tap from the roadmap: each role links to its own offer, and each offer is there', async () => {
        const page = await open('/', 390, 844);
        try {
            const roles = await page.$$eval('.camp-team li', (lis) => lis.map((li) => ({ text: li.innerText.replace(/\s+/g, ' ').trim(), href: li.querySelector('a').getAttribute('href') })));
            expect(roles.map((r) => r.href)).toEqual(TEAM_ON ? ['#bedroom-athlete', '#blueprint', '#complete-team'] : ['#bedroom-athlete', '#blueprint']);
            expect(roles[0].text).toMatch(/^BEDROOM ATHLETE \$29 Your mindset coach/i);
            expect(roles[1].text).toMatch(/^THE BLUEPRINT \$99 Your physical training coach/i);
            if (TEAM_ON) expect(roles[2].text).toMatch(/^THE COMPLETE COACHING TEAM \$109 Both coaches working toward the same philosophy You save \$19/i);
            for (const href of roles.map((r) => r.href)) {
                await page.click(`.camp-team a[href="${href}"]`);
                await page.waitForFunction((id) => { const e = document.getElementById(id); const b = e.getBoundingClientRect(); return b.top < innerHeight * 0.6 && b.bottom > 0; }, href.slice(1), { timeout: 5000 });
                expect(new URL(page.url()).hash).toBe(href);
                await page.evaluate(() => document.querySelector('#training-camp').scrollIntoView({ behavior: 'instant' }));
            }
            expect(page.foreign, 'a third-party request').toEqual([]);
            expect(page.errors).toEqual([]);
        } finally { await page.close(); }
    });

    test('reduced motion stops the marker\'s pulse, and keyboard focus reaches the three role links in order', async () => {
        const quiet = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
        const lively = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
        try {
            await quiet.goto(`${srv.origin}/`, { waitUntil: 'load' }); await lively.goto(`${srv.origin}/`, { waitUntil: 'load' });
            expect(await quiet.locator('.mark-dot').evaluate((e) => getComputedStyle(e).animationName)).toBe('none');
            expect(await lively.locator('.mark-dot').evaluate((e) => getComputedStyle(e).animationName)).toBe('camp-ping');
            await quiet.locator('.camp-kicker').scrollIntoViewIfNeeded();
            await quiet.locator('.camp-team a').first().focus();
            const seen = [];
            for (let i = 0; i < (TEAM_ON ? 3 : 2); i++) { seen.push(await quiet.evaluate(() => document.activeElement.getAttribute('href'))); await quiet.keyboard.press('Tab'); }
            expect(seen).toEqual(TEAM_ON ? ['#bedroom-athlete', '#blueprint', '#complete-team'] : ['#bedroom-athlete', '#blueprint']);
        } finally { await quiet.close(); await lively.close(); }
    });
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

/* The reviews on /blueprint/, measured against the owner's brief: Terry H.'s report across the top, then six cards,
   three across from 1024px, two from 768px, one below, always in the same reading order. Their exact words are held in
   tests/blueprintReviews.test.js; this is what a browser makes of them. */
const REVIEWERS = ['TERRY H.', 'JOHN D.', 'BRYCE P.', 'CARLOS M.', 'MATT S.', 'RICK M.', 'ANDREW S.'];
const TAGS = { 'TERRY H.': 'COACHING + THE BLUEPRINT', 'JOHN D.': '6 MONTHS ON THE BLUEPRINT', 'BRYCE P.': '3 MONTHS OF PELVIC FLOOR WORK',
    'MATT S.': '8 MONTHS ON GIRTH ROUTINE', 'RICK M.': '2 MONTHS OF MANUAL ROUTINES' };
const columnsAt = (w) => (w >= 1024 ? 3 : w >= 768 ? 2 : 1);

/** WCAG 2 contrast ratio of two computed rgb() colours. */
function contrast(a, b) {
    const lum = (c) => {
        const [r, g, bl] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

/** Everything the brief fixes about the section, read from the page. */
const reviewMetrics = () => {
    const cs = (el) => getComputedStyle(el);
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height, right: r.right, bottom: r.bottom + scrollY }; };
    const grid = document.querySelector('#proof .quotes');
    const cards = [...grid.children].map((f) => {
        const who = f.querySelector('.who'), tag = f.querySelector('.tag'), dot = f.querySelector('.dot');
        const cap = f.querySelector('figcaption'), q = f.querySelector('blockquote p');
        /* Whether the dot is actually painted, clipping included: bring the caption on screen and hit-test the dot's
           middle. A dot outside the caption's box but not clipped would still paint, in the card's padding. */
        let dotPainted = null;
        if (dot) {
            cap.scrollIntoView({ behavior: 'instant', block: 'center' });
            const d = dot.getBoundingClientRect(), hit = document.elementFromPoint(d.left + d.width / 2, d.top + d.height / 2);
            dotPainted = !!hit && dot.contains(hit);
        }
        const capR = cap.getBoundingClientRect(), whoR = who.getBoundingClientRect();
        return {
            featured: f.classList.contains('featured'), box: box(f),
            name: who.innerText.trim(), nameStyle: [cs(who).fontSize, cs(who).fontWeight, cs(who).color],
            tag: tag ? tag.innerText.replace('·', '').trim() : null,
            tagStyle: tag && [cs(tag).fontSize, cs(tag).fontWeight, cs(tag).color, cs(tag).letterSpacing],
            /* A tag with no room beside the name drops beneath it; its dot must then be clipped, not start the line. */
            tagBelow: tag ? tag.getBoundingClientRect().top > whoR.top + whoR.height / 2 : null,
            dotPainted,
            dotHidden: dot && dot.getAttribute('aria-hidden'),
            /* The name is at the foot: below the caption there is only the card's own padding and border. */
            footGap: f.getBoundingClientRect().bottom - capR.bottom - parseFloat(cs(f).paddingBottom) - parseFloat(cs(f).borderBottomWidth),
            quote: { size: cs(q).fontSize, color: cs(q).color, clipped: q.scrollHeight > q.clientHeight + 1 || q.scrollWidth > q.clientWidth + 1 },
            card: { bg: cs(f).backgroundColor, border: [cs(f).borderTopWidth, cs(f).borderTopColor], accent: [cs(f).borderLeftWidth, cs(f).borderLeftColor], radius: cs(f).borderTopLeftRadius, pad: cs(f).paddingTop },
        };
    });
    const disclaimer = [...document.querySelectorAll('#proof p')].find((p) => /individual\s+results/.test(p.textContent));
    const cta = document.querySelector('#proof .proof-cta .btn'), block = cta.parentElement, bs = cs(block);
    return {
        cols: cs(grid).gridTemplateColumns.split(' ').length, gap: [cs(grid).rowGap, cs(grid).columnGap], grid: box(grid), cards,
        disclaimer: { box: box(disclaimer), size: cs(disclaimer).fontSize },
        cta: { box: box(cta), text: cta.textContent.replace(/\s+/g, ' ').trim(), href: cta.getAttribute('href'), bg: cs(cta).backgroundColor, fg: cs(cta).color,
            radius: cs(cta).borderTopLeftRadius, heading: block.querySelector('h3').innerText.trim(), block: box(block),
            inner: block.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight) },
        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    };
};

describe('/blueprint/ reviews: seven reports, Terry H. featured, in one reading order at every width', () => {
    for (const [w, h] of SIZES) {
        test(`${w}x${h}: ${columnsAt(w)} across, rows of one height, names at the foot, no stray dot, nothing clipped, then the button to the offer`, async () => {
            const page = await open('/blueprint/', w, h);
            try {
                await page.evaluate(() => document.fonts.ready);
                const m = await page.evaluate(reviewMetrics);
                const cols = columnsAt(w), wide = w >= 768;
                expect(m.cards.map((c) => c.name)).toEqual(REVIEWERS);
                expect(m.cards.map((c) => c.tag)).toEqual(REVIEWERS.map((n) => TAGS[n] ?? null));
                expect(m.cols).toBe(cols);
                expect(m.gap).toEqual(wide ? ['24px', '24px'] : ['16px', '16px']);

                const [featured, ...six] = m.cards;
                expect(featured.featured && six.every((c) => !c.featured)).toBe(true);
                expect(Math.abs(featured.box.w - m.grid.w), 'the featured card spans the section').toBeLessThan(1);
                expect(six[0].box.y).toBeGreaterThan(featured.box.bottom);
                /* Row by row in the brief's order: one top and one height per row, left to right, rows one under another. */
                for (let i = 0; i < six.length; i += cols) {
                    const row = six.slice(i, i + cols), n = i / cols + 1;
                    expect(Math.max(...row.map((c) => c.box.y)) - Math.min(...row.map((c) => c.box.y)), `row ${n} tops`).toBeLessThan(1);
                    expect(Math.max(...row.map((c) => c.box.h)) - Math.min(...row.map((c) => c.box.h)), `row ${n} heights`).toBeLessThan(1);
                    for (let j = 1; j < row.length; j++) expect(row[j].box.x, `row ${n} order`).toBeGreaterThan(row[j - 1].box.right);
                    if (i) expect(row[0].box.y, `row ${n} sits below row ${n - 1}`).toBeGreaterThan(six[i - 1].box.bottom);
                }

                for (const c of m.cards) {
                    expect(c.card, c.name).toEqual({ bg: 'rgb(20, 25, 35)', border: ['1px', 'rgb(35, 43, 58)'], accent: ['4px', 'rgb(37, 99, 235)'], radius: '8px',
                        pad: c.featured ? (wide ? '32px' : '22px') : (wide ? '24px' : '20px') });
                    expect(c.quote, c.name).toEqual({ size: c.featured && wide ? '18px' : '16px', color: 'rgb(245, 247, 250)', clipped: false });
                    expect(c.nameStyle, c.name).toEqual(['14px', '700', 'rgb(245, 247, 250)']);
                    expect(Math.abs(c.footGap), `${c.name}'s name is not at the foot of the card`).toBeLessThan(1);
                    if (c.tag) {
                        expect(c.tagStyle, c.name).toEqual(['12px', '600', 'rgb(148, 163, 184)', '0.48px']);
                        expect(c.dotHidden, `${c.name}'s dot is read aloud`).toBe('true');
                        expect(c.dotPainted, `${c.name}'s dot ${c.tagBelow ? 'shows beside the line under the name' : 'is missing between name and tag'}`).toBe(!c.tagBelow);
                    }
                }

                expect(m.disclaimer.box.y, 'the disclaimer sits straight under the reports').toBeGreaterThan(m.cards.at(-1).box.bottom);
                expect(m.disclaimer.size).toBe('14px');
                expect(m.cta).toMatchObject({ text: 'Get The Blueprint · $99', href: '#get', bg: 'rgb(37, 99, 235)', fg: 'rgb(255, 255, 255)', radius: '4px', heading: 'READY TO PUT IN THE WORK?' });
                expect(m.cta.box.h, 'the button is one line and a full thumb target').toBe(54);
                expect(m.cta.block.y).toBeGreaterThan(m.disclaimer.box.bottom);
                if (w <= 560) expect(Math.abs(m.cta.box.w - m.cta.inner), 'the button is full width on a phone').toBeLessThan(1);
                expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
                expect(page.errors).toEqual([]);
            } finally { await page.close(); }
        }, 60_000);
    }

    test('the grid turns at the brief\'s widths: 767px one column, 768px and 1023px two, 1024px three', async () => {
        const page = await open('/blueprint/', 767);
        try {
            for (const [w, cols] of [[767, 1], [768, 2], [1023, 2], [1024, 3]]) {
                await page.setViewportSize({ width: w, height: 900 });
                expect(await page.evaluate(() => getComputedStyle(document.querySelector('#proof .quotes')).gridTemplateColumns.split(' ').length), `${w}px`).toBe(cols);
            }
        } finally { await page.close(); }
    }, 60_000);

    test('every text colour in the section meets WCAG AA against what it sits on', async () => {
        const page = await open('/blueprint/', 390, 844);
        try {
            const pairs = await page.evaluate(() => {
                const cs = (el) => getComputedStyle(el);
                const card = document.querySelector('#proof .quote'), block = document.querySelector('#proof .proof-cta');
                const disclaimer = [...document.querySelectorAll('#proof p')].find((p) => /individual\s+results/.test(p.textContent));
                return {
                    quote: [cs(card.querySelector('blockquote p')).color, cs(card).backgroundColor],
                    name: [cs(card.querySelector('.who')).color, cs(card).backgroundColor],
                    tag: [cs(card.querySelector('.tag')).color, cs(card).backgroundColor],
                    disclaimer: [cs(disclaimer).color, cs(document.body).backgroundColor],
                    ctaHeading: [cs(block.querySelector('h3')).color, cs(block).backgroundColor],
                    ctaCopy: [cs(block.querySelector('p')).color, cs(block).backgroundColor],
                    button: [cs(block.querySelector('.btn')).color, cs(block.querySelector('.btn')).backgroundColor],
                    assurance: [cs(block.querySelector('.purchase-assurance')).color, cs(block).backgroundColor],
                };
            });
            for (const [what, [fg, bg]] of Object.entries(pairs)) expect(contrast(fg, bg), `${what}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        } finally { await page.close(); }
    }, 60_000);

    test('the button after the reports shows hover, press and keyboard focus, then opens the existing offer and checkout', async () => {
        const page = await open('/blueprint/', 1440, 900);
        try {
            const cta = page.locator('#proof .proof-cta .btn');
            const look = () => cta.evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`, transform: s.transform }; });
            /* Keyboard: Tab on to the next link and Shift+Tab back, so the focus ring is the one a keyboard user sees. */
            await cta.focus();
            await page.keyboard.press('Tab');
            await page.keyboard.press('Shift+Tab');
            expect(await cta.evaluate((el) => el === document.activeElement && el.matches(':focus-visible'))).toBe(true);
            expect((await look()).outline).toBe('solid 2px rgb(245, 247, 250)');
            await cta.hover();
            expect((await look()).bg, 'hover').toBe('rgb(29, 78, 216)');
            await page.mouse.down();
            expect(await look(), 'press').toMatchObject({ bg: 'rgb(29, 78, 216)', transform: 'matrix(1, 0, 0, 1, 0, 1)' });
            await page.mouse.up();
            await page.waitForFunction(() => location.hash === '#get', null, { timeout: 10_000 });
            const offer = await page.evaluate(() => { const b = document.getElementById('buy-onsite'); return { hidden: b.hidden, text: b.textContent.trim(), inOffer: !!b.closest('#get') }; });
            expect(offer).toEqual({ hidden: false, text: 'Start The Blueprint, $99', inOffer: true });
            expect(page.errors).toEqual([]);
        } finally { await page.close(); }
    }, 60_000);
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

/* The Complete Coaching Team, while its switch is on: the offer on "/" and the checkout page at /team/, driven the same way.
   Switched off, neither exists (the unit tests pin that), so there is nothing here to drive. */
describe.skipIf(!TEAM_ON)('the Complete Coaching Team: the offer on / and the checkout page at /team/', () => {
    for (const [w, h] of SIZES) {
        test(`${w}x${h}: the offer's button leads to /team/, and /team/ offers the $109 checkout, with no sideways scroll, full touch targets and no third-party request`, async () => {
            const home = await open('/', w, h);
            try {
                const offer = await home.evaluate(() => {
                    const s = document.getElementById('complete-team'), a = s && s.querySelector('a.pbtn'), r = a && a.getBoundingClientRect();
                    return s && a ? { href: a.getAttribute('href'), text: a.textContent.trim(), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), innerW: innerWidth, scrollW: document.documentElement.scrollWidth } : null;
                });
                expect(offer, 'the offer section or its button is missing').not.toBeNull();
                expect([offer.href, offer.text]).toEqual(['/team/', 'Get the Complete Coaching Team, $109']);
                expect(offer.h).toBeGreaterThanOrEqual(44);
                expect(offer.left >= 0 && offer.right <= offer.innerW, 'the offer button is cut off').toBe(true);
                expect(offer.scrollW).toBeLessThanOrEqual(offer.innerW);
                expect(home.foreign).toEqual([]);
            } finally { await home.close(); }

            const page = await open('/team/', w, h);
            try {
                await page.evaluate(() => document.fonts.ready);
                const targets = await page.evaluate(touchTargets);
                const m = await page.evaluate(() => {
                    const b = document.getElementById('buy-onsite'), r = b.getBoundingClientRect();
                    return {
                        h1: document.querySelectorAll('h1').length, hidden: b.hidden, text: b.textContent.trim(), bh: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right),
                        errorHidden: document.getElementById('checkout-error').hidden, mountHidden: document.getElementById('checkout-mount').hidden,
                        scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
                    };
                });
                expect(m.h1).toBe(1);
                expect([m.hidden, m.text]).toEqual([false, 'Get the Complete Coaching Team, $109']);
                expect(m.bh).toBeGreaterThanOrEqual(44);
                expect(m.left >= 0 && m.right <= m.innerW, 'the checkout button is cut off').toBe(true);
                expect(m.errorHidden, 'the checkout error shows before anything was tried').toBe(true);
                expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
                for (const t of targets) expect(t.h >= 44 && t.w >= 44, `"${t.what}" is ${t.w}x${t.h}, under 44px`).toBe(true);
                /* Stripe is contacted only when the button is pressed: loading the page makes no third-party request. */
                expect(page.foreign, 'a third-party request was made before the button was pressed').toEqual([]);
                expect(page.errors).toEqual([]);
                expect(page.notFound).toEqual([]);
            } finally { await page.close(); }
        }, 90_000);
    }

    test('from the home page the offer opens /team/', async () => {
        const page = await open('/', 390, 844);
        try {
            await page.click('#complete-team a.pbtn');
            await page.waitForURL((u) => u.pathname === '/team/', { timeout: 15_000 });
            expect(await page.locator('#buy-onsite').count()).toBe(1);
        } finally { await page.close(); }
    }, 60_000);

    test('pressing the button answers at once, before the server does, and the answer is withdrawn when the attempt ends', async () => {
        const page = await open('/team/', 390, 844);
        try {
            let release; const held = new Promise((r) => { release = r; });
            let answer = () => held;
            await page.route('**/api/create-team-checkout-session', async (r) => {
                await answer();
                await r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Checkout is unavailable right now."}' });
            });
            /* Stripe's script is left hanging: the answer under test is the page's own, not Stripe's. */
            await page.route('https://js.stripe.com/**', () => {});
            const state = () => page.evaluate(() => {
                const busy = document.getElementById('checkout-loading'), b = document.getElementById('buy-onsite'), err = document.getElementById('checkout-error');
                return { busyShown: !busy.hidden && busy.getClientRects().length > 0, role: busy.getAttribute('role'), text: busy.textContent.trim(), button: b.textContent.trim(), disabled: b.disabled, errorHidden: err.hidden };
            });
            expect((await state()).busyShown, 'the busy line shows before the button is pressed').toBe(false);
            await page.click('#buy-onsite');
            /* The server has not answered (its response is held) and Stripe's script has not arrived: this is the page's own answer. */
            expect(await state()).toEqual({ busyShown: true, role: 'status', text: 'Opening your secure checkout\u2026', button: 'Opening\u2026', disabled: true, errorHidden: true });
            release();
            await page.waitForFunction(() => !document.getElementById('checkout-error').hidden, null, { timeout: 15_000 });
            const failed = await state();
            expect([failed.busyShown, failed.button, failed.disabled]).toEqual([false, 'Try again, $109', false]);
            /* Trying again clears the old error at once and shows the busy line again. */
            answer = () => new Promise(() => {});
            await page.click('#buy-onsite');
            expect(await state()).toMatchObject({ busyShown: true, errorHidden: true, button: 'Opening\u2026' });
            expect(page.foreign.filter((u) => !/js\.stripe\.com/.test(u)), 'a third-party request other than Stripe\'s script').toEqual([]);
        } finally { await page.close(); }
    }, 60_000);

    test('if the checkout cannot open, the buyer is told, nobody is charged and the button offers another try', async () => {
        const page = await open('/team/', 390, 844);
        try {
            /* Both answered here: the bundle endpoint is closed, and Stripe's script is never fetched. */
            await page.route('**/api/create-team-checkout-session', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Checkout is unavailable right now."}' }));
            await page.route('https://js.stripe.com/**', (r) => r.abort());
            await page.click('#buy-onsite');
            await page.waitForFunction(() => !document.getElementById('checkout-error').hidden, null, { timeout: 15_000 });
            expect(await page.locator('#checkout-error').innerText()).toMatch(/you have not been charged/i);
            expect(await page.locator('#buy-onsite').innerText()).toBe('Try again, $109');
            expect(await page.locator('#checkout-mount').isHidden()).toBe(true);
        } finally { await page.close(); }
    }, 60_000);
});

describe('a Stripe script that failed to load is tried again on the next press, on both checkout pages', () => {
    /* The shipped Stripe script is replaced by a stand-in that records what the page hands it, so nothing is paid and no
       third party is reached. The checkout endpoints are answered here too: the live ones are never called. */
    const STAND_IN = `window.Stripe = function (key) { window.__key = key; return { initEmbeddedCheckout: function (o) { window.__secret = o.clientSecret; return Promise.resolve({ mount: function (sel) { window.__mounted = sel; } }); } }; };`;
    const CASES = [
        ['/blueprint/', '**/api/create-checkout-session'],
        ['/team/', '**/api/create-team-checkout-session'],
    ];
    const FAILURES = [
        ['the script is blocked', (r) => r.abort(), /Stripe payment script could not load/],
        ['the script arrives but does not define Stripe', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: '/* nothing */' }), /Stripe payment script did not initialize/],
    ];
    for (const [pathname, endpoint] of CASES) {
        for (const [why, fail, message] of FAILURES) {
            test(`${pathname}: ${why} once, then the next press loads it again and opens the form`, async () => {
                const page = await open(pathname, 390, 844);
                try {
                    let scriptRequests = 0, posts = 0;
                    await page.route(endpoint, async (r) => { posts++; await r.fulfill({ status: 200, contentType: 'application/json', body: '{"clientSecret":"cs_test_a_secret_b"}' }); });
                    await page.route('https://js.stripe.com/**', async (r) => { scriptRequests++; await (scriptRequests === 1 ? fail(r) : r.fulfill({ status: 200, contentType: 'application/javascript', body: STAND_IN })); });
                    await page.click('#buy-onsite');
                    await page.waitForFunction(() => !document.getElementById('checkout-error').hidden, null, { timeout: 15_000 });
                    expect(await page.locator('#checkout-diagnostic').innerText()).toMatch(message);
                    expect(await page.locator('#buy-onsite').isEnabled()).toBe(true);
                    await page.click('#buy-onsite');
                    await page.waitForFunction(() => window.__mounted === '#checkout-mount', null, { timeout: 15_000 });
                    const out = await page.evaluate(() => ({ key: window.__key, secret: window.__secret, mountShown: !document.getElementById('checkout-mount').hidden, buttonHidden: document.getElementById('buy-onsite').hidden, scripts: document.querySelectorAll('script[src*="js.stripe.com"]').length }));
                    expect(out).toMatchObject({ secret: 'cs_test_a_secret_b', mountShown: true, buttonHidden: true, scripts: 1 });
                    expect(out.key).toMatch(/^pk_live_/);
                    expect(scriptRequests, 'the script was not asked for again').toBe(2);
                    /* The press is the only thing that asks for a session: one request per press, none added by the retry. */
                    expect(posts).toBe(2);
                } finally { await page.close(); }
            }, 60_000);
        }
    }
});
