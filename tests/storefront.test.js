import { describe, test, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    buildAll, renderStorefront, renderProductPage, reviewsHtml, reviewMailto, validateReviews, forwarderBlock, AGGREGATE_MIN,
} from '../tools/build-storefront.mjs';

/**
 * THE STOREFRONT.
 *
 * / is a plain catalogue of products a customer can actually buy. The Blueprint's sales page moved to /blueprint/. The
 * assessment, goal cards, Daily Blueprint, Research Lab and guides are out of the shopping experience but their pages
 * are NOT deleted: existing links, emails and search results keep working. Nothing on the server changed.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const data = JSON.parse(read('tools/storefront/products.json'));
const reviewsFile = JSON.parse(read('tools/storefront/reviews.json'));
const style = (src) => [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
const GEN = data.products.filter((p) => p.kind === 'external').map((p) => `${p.slug}/index.html`);
const SHOP_PAGES = ['index.html', 'blueprint/index.html', ...GEN];

const sample = (over = {}) => ({
    slug: 'sample-guide', title: 'Sample Guide', kind: 'external', blurb: 'A sample.', price: '$10', priceNote: 'one-time',
    image: '/img/app-today-2026.jpg', imageWidth: 780, imageHeight: 1630, imageAlt: 'x', buyUrl: 'https://ko-fi.com/s/abc', buyLabel: 'Buy', ...over,
});
const goodReview = (over = {}) => ({ product: 'blueprint', stars: 5, text: 'A genuine review of reasonable length.', name: 'Anonymous', permission: true, ...over });

describe('the committed pages are exactly what the catalogue says', () => {
    test('index.html, every generated product page and the marked blocks of /blueprint/ match the generator', () => {
        const { files } = buildAll();
        for (const [rel, text] of files) expect(read(rel), `${rel} has drifted: run node tools/build-storefront.mjs`).toBe(text);
    });
    test('every product has a page, a sitemap entry and a card, and nothing else is listed', () => {
        const sitemap = read('sitemap.xml');
        const root = read('index.html');
        for (const p of data.products) {
            expect(existsSync(path.join(ROOT, p.slug, 'index.html')), `${p.slug} has no page`).toBe(true);
            expect(sitemap).toContain(`<loc>https://theblueprint.site/${p.slug}/</loc>`);
            expect(root).toContain(`href="/${p.slug}/"`);
        }
        expect((root.match(/<article class="card"[^>]*>/g) || []).length).toBe(data.products.length);
    });
});

describe('the storefront page', () => {
    const root = read('index.html');
    test('is a catalogue: brand, a short description, and per product artwork, title, blurb, price and button', () => {
        expect(root).toContain('<h1>COACH TEE — FILM ROOM</h1>');
        expect(root).toContain(data.brand.intro.replace(/&/g, '&amp;'));
        for (const p of data.products) {
            expect(root).toContain(p.title);
            expect(root).toContain(`src="${p.image}"`);
            expect(root).toContain(p.price);
            expect(root).toMatch(new RegExp(`<a class="pbtn" href="/${p.slug}/"`));
        }
    });
    test('has no dead links or inactive buttons, and no waitlist, coming-soon or sold-out cards', () => {
        expect(root).not.toMatch(/coming soon|waitlist|notify me|sold out/i);
        expect(root).not.toMatch(/<a[^>]*href="#"/);
        expect(root).not.toMatch(/<button/i);
        for (const m of root.matchAll(/<a class="pbtn" href="([^"]+)"/g)) expect(m[1], 'a card button must go to its own product page').toMatch(/^\/[a-z-]+\/$/);
    });
    test('has a visible Blueprint member sign-in link, and the essential footer links', () => {
        expect(root).toMatch(/<a href="\/app\/">Blueprint member sign in<\/a>/);
        for (const h of ['/faq/', '/safety/', '/support/']) expect(root).toContain(`href="${h}"`);
        expect(root).toContain(`mailto:${data.brand.contactEmail}`);
    });
    test('leaves out the assessment, goal navigation, Research Lab, Daily Blueprint and guides', () => {
        for (const f of SHOP_PAGES) {
            const src = read(f);
            const body = src.slice(src.indexOf('<body>'));
            for (const gone of ['/assessment/', '/research-lab/', '/daily/', '/learn/', '/last-longer/', '/stronger-erections/', '/better-sexual-performance/', '/size-enhancement/']) {
                if (f === 'blueprint/index.html' && gone === '/size-enhancement/') continue;   // an evidence link inside the Blueprint's own proof section, not navigation
                expect(body, `${f} offers ${gone}`).not.toContain(`href="${gone}"`);
            }
        }
    });
    test('is self-contained: one inline stylesheet, no third-party request of any kind, no tracking', () => {
        for (const f of SHOP_PAGES.filter((x) => x !== 'blueprint/index.html')) {
            const src = read(f);
            expect(style(src).length, f).toBe(1);
            expect(src, f).not.toMatch(/<link[^>]+rel=["']?stylesheet/i);
            expect(src, f).not.toMatch(/<iframe|<img[^>]+src="https?:|<script[^>]+src=|@import|url\(\s*["']?https?:/i);
            expect(src, f).not.toMatch(/google-analytics|googletagmanager|gtag\(|fbq\(|plausible|hotjar|segment\.com|mixpanel/i);
        }
    });
    test('has exactly one h1, a canonical on the production domain, and every custom property it reads is defined and used', () => {
        for (const f of SHOP_PAGES.filter((x) => x !== 'blueprint/index.html')) {
            const src = read(f);
            expect((src.match(/<h1[\s>]/g) || []).length, f).toBe(1);
            expect(src, f).toMatch(/<link rel="canonical" href="https:\/\/theblueprint\.site\//);
            const css = style(src).join('\n');
            const declared = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
            const used = new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*[,)]/gi)].map((m) => m[1]));
            expect([...used].filter((v) => !declared.has(v)), `${f} reads an undefined property`).toEqual([]);
            expect([...declared].filter((v) => !used.has(v)), `${f} defines an unused property`).toEqual([]);
        }
    });
});

describe('links published before the move still land on the offer', () => {
    const root = read('index.html');
    test('/ keeps the password-reset and installed-app forwarder, byte for byte the same as the sales page carries', () => {
        expect(root).toContain(forwarderBlock());
        expect(read('blueprint/index.html')).toContain(forwarderBlock());
        expect(root).toContain("window.location.replace('/app/' + q + h)");
        expect(root.indexOf('isRecovery')).toBeLessThan(root.indexOf("matchMedia('(display-mode: standalone)')"));
    });
    test('/#get and /#look are forwarded to /blueprint/ with the query string kept', () => {
        expect(root).toContain("h==='#get'||h==='#look'");
        expect(root).toContain("window.location.replace('/blueprint/'+(window.location.search||'')+h)");
        expect(read('blueprint/index.html')).toMatch(/id="get"/);
        expect(read('blueprint/index.html')).toMatch(/id="look"/);
    });
});

describe('hidden from the shop, not deleted', () => {
    test('every page that left the shopping experience still exists, and the app, welcome and support pages are untouched', () => {
        for (const p of ['assessment', 'daily', 'research-lab', 'learn', 'last-longer', 'stronger-erections', 'better-sexual-performance',
            'size-enhancement', 'how-it-works', 'whats-inside', 'faq', 'safety', 'support', 'welcome', 'app']) {
            expect(existsSync(path.join(ROOT, p, 'index.html')), `${p} is gone`).toBe(true);
        }
    });
    test('the Worker, its endpoints and the member app were not edited by the storefront', () => {
        /* Guarded by content, not by git: the entry point must still route exactly the endpoints it did, and the app must
           still send a non-member to the Blueprint purchase link, which /#get keeps working. */
        const worker = read('src/worker.js');
        for (const route of ['/api/kofi-webhook', '/api/coach-tee', '/api/stripe-webhook', '/api/create-checkout-session', '/api/checkout-status']) {
            expect(worker).toContain(route);
        }
        expect(read('app/index.html')).toContain("https://theblueprint.site/#get");
    });
});

describe('the Blueprint product page keeps its checkout and loses the funnels', () => {
    const bp = read('blueprint/index.html');
    test('the embedded Stripe checkout, price and mount are still there', () => {
        expect(bp).toContain('id="checkout-mount"');
        expect(bp).toContain("fetch('/api/create-checkout-session'");
        expect(bp).toContain('id="buy-onsite"');
    });
    test('its canonical is /blueprint/, and its header is the storefront header with a visible buy button and member sign-in', () => {
        expect(bp).toContain('<link rel="canonical" href="https://theblueprint.site/blueprint/">');
        expect(bp).toContain('<a href="/app/">Blueprint member sign in</a>');
        expect(bp).toContain('<a class="st-buy" href="#get">Get The Blueprint, $99</a>');
        expect(bp).not.toContain('SITE-NAV');
    });
});

describe('reviews: simple, honest, private', () => {
    const brand = data.brand;
    const bp = data.products.find((p) => p.slug === 'blueprint');
    test('every product page offers a way to review it, addressed to the contact email, naming the product', () => {
        for (const f of SHOP_PAGES.filter((x) => x !== 'index.html')) {
            const src = read(f);
            const m = src.match(/href="(mailto:[^"]*subject=Review[^"]*)"/);
            expect(m, `${f} has no review link`).not.toBeNull();
            expect(m[1].startsWith(`mailto:${brand.contactEmail}?subject=`)).toBe(true);
        }
        const url = reviewMailto(bp, brand);
        expect(decodeURIComponent(url)).toContain('Review: The Blueprint');
        const body = decodeURIComponent(url.split('body=')[1]);
        for (const need of ['Product: The Blueprint', 'Star rating (1 to 5)', 'My review', 'Name to show', 'Anonymous', 'permission to publish', 'never published']) expect(body).toContain(need);
    });
    test('with no reviews there is no reviews heading, no stars and no rating: only a small invitation', () => {
        const html = reviewsHtml(bp, [], brand);
        expect(html).not.toMatch(/<section|<h2|rv-stars|out of 5/);
        expect(html).toContain('Write a review');
        expect(reviewsFile).toEqual(reviewsFile.filter((r) => r.permission === true));   // nothing unapproved is ever committed
    });
    test('a review shows its stars, text, display name and a qualifier, and escapes everything', () => {
        const html = reviewsHtml(bp, [goodReview({ text: 'Great <script>alert(1)</script> & more text', name: 'A "B" <i>' })], brand);
        expect(html).toContain('<h2 id="reviews-h">Reviews</h2>');
        expect(html).toContain('role="img" aria-label="5 out of 5 stars"');
        expect(html).toMatch(/individual experiences, not a prediction/);
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<i>');
    });
    test(`an average appears only from ${AGGREGATE_MIN} reviews, and only the reviews of that product are counted`, () => {
        const four = Array.from({ length: 4 }, () => goodReview({ stars: 4 }));
        expect(reviewsHtml(bp, four, brand)).not.toContain('out of 5</b>');
        const five = [...four, goodReview({ stars: 5 })];
        expect(reviewsHtml(bp, five, brand)).toContain('<b>4.2 out of 5</b> from 5 reviews');
        const other = data.products.length > 1 ? data.products[1] : sample();
        expect(reviewsHtml(other, five, brand)).not.toContain('Reviews</h2>');
    });
    test('a page never calls anything a verified purchase, because nothing here verifies one', () => {
        for (const f of SHOP_PAGES) expect(read(f), f).not.toMatch(/verified (purchase|buyer|customer|owner)/i);
        expect(() => validateReviews([goodReview({ verified: true })], data.products)).toThrow(/verified/);
    });
    test('validation refuses a review without permission, with a bad rating, with an address or link in it, or for an unknown product', () => {
        const bad = [
            goodReview({ permission: false }), goodReview({ permission: undefined }), goodReview({ stars: 0 }), goodReview({ stars: 6 }), goodReview({ stars: 4.5 }),
            goodReview({ text: 'short' }), goodReview({ name: '' }), goodReview({ name: 'me@example.com' }), goodReview({ text: 'write me at a@b.co please thanks' }),
            goodReview({ name: 'see https://x.test' }), goodReview({ product: 'nope' }),
        ];
        for (const r of bad) expect(() => validateReviews([r], data.products), JSON.stringify(r)).toThrow();
        expect(() => validateReviews([goodReview()], data.products)).not.toThrow();
    });
});

describe('an external product (for example a Ko-fi item) gets a generated page', () => {
    const p = sample();
    const html = renderProductPage(p, [], data.brand);
    test('has its title as the one h1, artwork, price, and a buy button to its own checkout that opens safely', () => {
        expect(html).toContain('<h1>Sample Guide</h1>');
        expect(html).toContain('$10');
        expect(html).toContain('<a class="pbtn" id="get" href="https://ko-fi.com/s/abc" rel="noopener noreferrer">Buy</a>');
        expect((html.match(/<h1[\s>]/g) || []).length).toBe(1);
        expect(html).toContain('<link rel="canonical" href="https://theblueprint.site/sample-guide/">');
    });
    test('is listed on the storefront and escapes its text', () => {
        const store = renderStorefront({ brand: data.brand, products: [...data.products, sample({ title: 'A <b>Guide</b> & more' })] }, []);
        expect(store).toContain('A &lt;b&gt;Guide&lt;/b&gt; &amp; more');
        expect(store).not.toContain('<b>Guide</b>');
    });
    test('only "external" products are generated', () => {
        expect(() => renderProductPage(sample({ kind: 'hand' }), [], data.brand)).toThrow();
    });
});

/* Both flagship products are on the storefront. The Long Game is shown in PREVIEW: owner-approved, price visible, no purchase link
   until the Stripe and Resend acceptance run has passed and its checkout is switched on. */
const jpegSize = (rel) => {
    const b = readFileSync(path.join(ROOT, rel));
    let i = 2;
    while (i < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
    }
    throw new Error(`${rel}: no JPEG size found`);
};

describe('the storefront shows both flagship products', () => {
    const root = read('index.html');
    const cards = [...root.matchAll(/<article class="card"[^>]*>([\s\S]*?)<\/article>/g)].map((m) => m[1]);
    const card = (slug) => cards.find((c) => c.includes(`href="/${slug}/"`));
    test('two cards, The Blueprint first and The Long Game second, each with artwork, title, blurb, price and a button', () => {
        expect(cards).toHaveLength(2);
        expect(cards[0]).toContain('href="/blueprint/"');
        expect(cards[1]).toContain('href="/long-game/"');
        expect(card('blueprint')).toContain('<a href="/blueprint/">The Blueprint</a>');
        expect(card('blueprint')).toContain('$99');
        expect(card('long-game')).toContain('<a href="/long-game/">The Long Game</a>');
        expect(card('long-game')).toContain('$29');
        for (const c of cards) {
            expect(c).toMatch(/<img src="\/img\/[^"]+\.jpg" width="\d+" height="\d+"/);
            expect(c).toMatch(/<p>[^<]{40,}<\/p>/);
            expect(c).toMatch(/<a class="pbtn" href="\/[a-z-]+\/"/);
        }
    });
    test('The Long Game page is the finished page: two calls to action, inert until production is verified, and no pre-launch messaging anywhere', () => {
        expect(card('long-game')).toContain('>REVIEW THE TAPE</a>');
        expect(card('long-game')).toContain('Principle 1 is free to read');
        const page = read('long-game/index.html');
        for (const f of ['index.html', 'long-game/index.html', 'tools/storefront/products.json']) {
            expect(read(f), f).not.toMatch(/email me when|opens soon|not open yet|tell me when|waitlist|coming soon|notify me|pre-?launch/i);
        }
        expect(page).not.toMatch(/mailto:[^"]*subject=Tell/i);
        expect(page).toContain('<button class="pbtn" id="unlock" type="button" disabled aria-disabled="true">Unlock The Long Game</button>');
        expect(page).toContain('<button class="pbtn pbtn-ghost" id="free" type="button" disabled aria-disabled="true">Read Principle 1 Free</button>');
        expect(page.indexOf('id="unlock"')).toBeLessThan(page.indexOf('id="free"'));
        expect(page).not.toMatch(/id="get"|stripe|ko-fi|workers\.dev|checkout\./i);
        for (const f of ['index.html', 'long-game/index.html']) expect(read(f), f).not.toMatch(/longgame\.theblueprint\.site|workers\.dev/i);
        for (const m of page.matchAll(/<a [^>]*href="(https?:[^"]+)"/g)) throw new Error(`the page links off-site while its calls to action are inert: ${m[1]}`);
    });
    test('the page says $29, one-time, lifetime access and no subscription, and has the free-preview line under the buttons', () => {
        const text = visible('long-game/index.html');
        expect(text).toContain('$29');
        expect(text).toContain('One-time payment · Lifetime access · No subscription');
        expect(text).toContain('one payment of $29, with lifetime access and future book updates. No subscription.');
        expect(read('long-game/index.html')).toMatch(/<\/div>\s*<p class="note">Experience the first principle before you decide\.<\/p>/);
    });
    test('the page carries the book\'s positioning: a different way of thinking, not more information', () => {
        const text = visible('long-game/index.html');
        expect(text).toContain('challenge conventional thinking and reshape how you approach sexual health and performance, before, during and beyond the bedroom');
        expect(text).toContain("The goal isn't to give you more information. It's to give you a different way of thinking about the information you already have.");
    });
    test('the name is The Long Game, with its subtitle and author, on the card, the page, the meta tags and the sitemap, and never the old name', () => {
        const page = read('long-game/index.html');
        expect(page).toContain('<h1>The Long Game</h1>');
        expect(page).toContain('11 Non-Negotiable Principles for Lifelong Sexual Health and Performance');
        for (const f of ['index.html', 'long-game/index.html', 'tools/storefront/products.json', 'tools/og-card.mjs']) expect(read(f), f).not.toMatch(/11 Principles/i);
        expect(page).toContain('<title>The Long Game | Coach Tee</title>');
        expect(page).toContain('<link rel="canonical" href="https://theblueprint.site/long-game/">');
        expect(page).toContain('By Coach Tee');
        expect(read('sitemap.xml')).toContain('<loc>https://theblueprint.site/long-game/</loc>');
        for (const f of ['index.html', 'long-game/index.html', 'tools/storefront/products.json']) {
            expect(read(f), f).not.toMatch(/built,? not bought|\bbnb\b/i);
        }
    });
    test('the page claims no outcome and quotes no figure', () => {
        const text = read('long-game/index.html').match(/<main>[\s\S]*<\/main>/)[0].replace(/<[^>]*>/g, ' ');   // the page's visible copy; the footer's safety line is separate
        expect(text).not.toMatch(/guarantee|cure|last (\d+ )?minutes|inches|%|clinically|proven|results/i);
    });
    test('a launch block gates the calls to action: inert while live is false, links to its own origin when true, never a sandbox host', () => {
        const launch = (o) => sample({ buyUrl: undefined, launch: { origin: 'https://longgame.example.org', live: false, ...o } });
        const off = renderProductPage(launch({}), [], data.brand);
        expect(off).toContain('id="unlock" type="button" disabled');
        expect(off).toContain('id="free" type="button" disabled');
        expect(off).not.toContain('longgame.example.org');
        const on = renderProductPage(launch({ live: true }), [], data.brand);
        expect(on).toContain('<a class="pbtn" id="unlock" href="https://longgame.example.org/#unlock"');
        expect(on).toContain('<a class="pbtn pbtn-ghost" id="free" href="https://longgame.example.org/"');
        expect(() => renderProductPage(launch({ origin: 'https://coach-tee-web-book-test.armakebeatz.workers.dev' }), [], data.brand)).toThrow(/workers\.dev/);
        expect(() => renderProductPage(launch({ origin: 'http://longgame.example.org' }), [], data.brand)).toThrow(/https origin/);
        expect(() => renderProductPage(launch({ live: 'yes' }), [], data.brand)).toThrow(/true or false/);
        expect(() => renderProductPage(sample({ launch: { origin: 'https://x.example.org', live: false } }), [], data.brand)).toThrow(/not both/);
        expect(() => renderProductPage(sample({ buyUrl: undefined }), [], data.brand)).toThrow(/buyUrl or launch is required/);
    });
    test('the catalogue ships The Long Game gated: production origin set, live false', () => {
        const lg = data.products.find((p) => p.slug === 'long-game');
        expect(lg.launch).toEqual({ origin: 'https://longgame.theblueprint.site', live: false });
        expect(lg.status).toBeUndefined();
    });
});

describe('link previews and images are current', () => {
    test('og-card.jpg, og-store.jpg and long-game-cover.jpg exist at their intended sizes', () => {
        expect(jpegSize('img/og-card.jpg')).toEqual({ w: 1200, h: 630 });
        expect(jpegSize('img/og-store.jpg')).toEqual({ w: 1200, h: 630 });
        expect(jpegSize('img/long-game-cover.jpg')).toEqual({ w: 1200, h: 900 });
    });
    test('the generator prints the current price, not the old one, and the storefront preview names both products', () => {
        const gen = read('tools/og-card.mjs');
        expect(gen).not.toMatch(/\$30\b/);
        expect(gen).toContain('$99 one-time');
        expect(gen).toContain('The Blueprint <b>$99</b>');
        expect(gen).toContain('The Long Game <b>$29</b>');
        expect(read('index.html')).toContain('<meta property="og:image" content="https://theblueprint.site/img/og-store.jpg">');
        expect(read('long-game/index.html')).toContain('<meta property="og:image" content="https://theblueprint.site/img/long-game-cover.jpg">');
    });
    test('no served page quotes the old $30 price in its meta or visible text', () => {
        for (const f of ['index.html', 'blueprint/index.html', 'long-game/index.html']) expect(read(f), f).not.toMatch(/\$30\b/);
    });
});

/* FILM ROOM. The storefront and the Long Game page are a chalkboard: slate, chalk, muted slate-grey and one chalk-orange accent, sharp edges, condensed
   uppercase display type, X-and-O dividers. Copy is payoff and cost of inaction, with no software-feature talk and no outcome promise. */
const visible = (rel) => read(rel).match(/<body>[\s\S]*<\/body>/)[0].replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const lum = (h) => { const [r, g, b] = hex(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

describe('film room: the visual direction', () => {
    const pages = ['index.html', 'long-game/index.html'];
    test('uses exactly the chalkboard palette: slate #121413, chalk #F2EFE9, muted #A3A098, chalk-orange #E86A24, and none of the old navy and blue', () => {
        for (const f of pages) {
            const css = style(read(f)).join('\n');
            for (const c of ['#121413', '#F2EFE9', '#A3A098', '#E86A24']) expect(css, `${f} lacks ${c}`).toContain(c);
            expect(css, f).toContain('rgba(242,239,233,.22)');
            expect(css, f).not.toMatch(/#020617|#0f172a|#1e293b|#3b82f6|#60a5fa|#1f2c40/i);
        }
    });
    test('has sharp 2px to 4px edges: no rounded SaaS corners anywhere on these pages', () => {
        for (const f of pages) {
            const css = style(read(f)).join('\n');
            const radii = [...css.matchAll(/border-radius:\s*([^;}]+)/g)].map((m) => m[1].trim());
            expect(radii.length, f).toBeGreaterThan(0);
            for (const r of radii) for (const n of r.split(/\s+/)) expect(parseFloat(n), `${f}: border-radius ${r}`).toBeLessThanOrEqual(4);
        }
    });
    test('uses condensed uppercase display type that is served from this site, and one film-marker rule as its divider', () => {
        for (const f of pages) {
            const src = read(f);
            expect(src, f).toMatch(/--display:"Barlow Condensed"/);
            expect(src, f).toContain('url(/fonts/barlow-condensed-latin-800-normal.woff2)');
            expect(src, f).toMatch(/h1,h2,h3\{font-family:var\(--display\);[^}]*text-transform:uppercase/);
            expect(src, f).toContain('<div class="rule" aria-hidden="true"></div>');
            expect(src, f).not.toMatch(/class="xo"|<svg/);   // no stray X-O-X row, no inline SVG on these pages
            expect(src, f).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
        }
        for (const w of ['700', '800']) {
            const font = readFileSync(path.join(ROOT, `fonts/barlow-condensed-latin-${w}-normal.woff2`));
            expect(font.subarray(0, 4).toString('latin1'), `${w} is not a woff2 file`).toBe('wOF2');
        }
        expect(existsSync(path.join(ROOT, 'fonts/LICENSE-OFL.txt'))).toBe(true);
    });
    test('adds no JavaScript of its own: the only scripts are the two link forwarders', () => {
        const scripts = [...read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
        expect(scripts).toHaveLength(2);
        expect(scripts.join('\n')).toMatch(/type=recovery/);
        expect(scripts.join('\n')).toMatch(/#get/);
        expect(read('long-game/index.html')).not.toMatch(/<script/i);
    });
    test('every text and button colour pair meets WCAG AA: chalk and muted on slate, orange text on slate, SLATE text on an orange button', () => {
        const slate = '#121413', card = '#171a18';
        expect(ratio('#F2EFE9', slate)).toBeGreaterThanOrEqual(7);
        expect(ratio('#A3A098', slate)).toBeGreaterThanOrEqual(4.5);
        expect(ratio('#A3A098', card)).toBeGreaterThanOrEqual(4.5);
        expect(ratio('#E86A24', slate)).toBeGreaterThanOrEqual(4.5);
        expect(ratio('#E86A24', card)).toBeGreaterThanOrEqual(4.5);
        expect(ratio('#121413', '#E86A24'), 'button text on orange').toBeGreaterThanOrEqual(4.5);
        expect(ratio('#F2EFE9', '#E86A24'), 'chalk on orange is the failing pair this guards against').toBeLessThan(4.5);
        const css = style(read('index.html')).join('\n');
        expect(css).toMatch(/\.pbtn\{[^}]*background:var\(--blue\);color:var\(--ink\)/);
    });
    test('both card buttons share one structure, so they line up on desktop and on a phone', () => {
        const root = read('index.html');
        const foot = (c) => c.match(/<div class="card-foot">([\s\S]*?)<\/div>\s*<\/div>/)[1].replace(/ (href|aria-label)="[^"]*"/g, '').replace(/>[^<]+</g, '><');
        const cards = [...root.matchAll(/<article class="card"[^>]*>([\s\S]*?)<\/article>/g)].map((m) => m[1]);
        expect(foot(cards[0])).toBe(foot(cards[1]));
    });
});

describe('film room: the copy is payoff and cost of inaction', () => {
    const root = visible('index.html'), page = visible('long-game/index.html');
    test('the storefront intro, card buttons and Long Game status are the approved words', () => {
        expect(read('index.html')).toContain('<h1>COACH TEE — FILM ROOM</h1>');
        expect(root).toContain('Stop guessing when it counts. Pick your play, put in the work, and walk in prepared—instead of hoping your body cooperates under pressure.');
        expect(root).toContain('OPEN PLAYBOOK');
        expect(root).toContain('REVIEW THE TAPE');
        expect(root).toContain('Principle 1 is free to read');
        expect(root).not.toContain('Checkout opens soon');
        expect(read('index.html')).toMatch(/<a class="pbtn" href="\/blueprint\/"[^>]*>OPEN PLAYBOOK<\/a>/);
        expect(read('index.html')).toMatch(/<a class="pbtn" href="\/long-game\/"[^>]*>REVIEW THE TAPE<\/a>/);
    });
    test('each product block names the payoff and what inaction costs', () => {
        const bp = data.products[0].blurb, lg = data.products[1].blurb;
        expect(bp).toMatch(/prepared instead of guessing/);
        expect(bp).toMatch(/Do nothing, and you stay stuck/);
        expect(lg).toMatch(/daily standard/);
        expect(lg).toMatch(/Ignore the fundamentals now/);
    });
    test('no software-feature description survives on / or /long-game/', () => {
        for (const text of [root, page]) {
            expect(text).not.toMatch(/interactive|web book|routine builder|pattern finder|load check|tape log|scoreboard|guided session|\bapp\b|software|dashboard|progress tracking/i);
        }
    });
    test('no outcome promise: the claim standards in CLAUDE.md rule these phrases out of member-facing copy', () => {
        for (const text of [root, page, read('tools/storefront/products.json')]) {
            expect(text).not.toMatch(/total control|real size|command on demand|knowing you deliver|peak sexual performance|for decades|guarantee|proven|permanent/i);
        }
    });
    test('the Long Game page keeps its free-preview note, its price and both calls to action, and says what it is about', () => {
        expect(page).toContain('Principle 1, with its Foundation Audit, is free to read before you buy.');
        expect(page).toContain('$29');
        expect(page).toContain('Unlock The Long Game');
        expect(page).toContain('Read Principle 1 Free');
        expect(page).not.toContain('Email me when it opens');
        expect(page).toMatch(/Stop guessing/);
        expect(page).toMatch(/spot what drains your energy/);
        expect(page).toMatch(/daily standard/);
        expect(page).toMatch(/Keep winging it/);
    });
});

describe('film room: polish', () => {
    const root = read('index.html'), lg = read('long-game/index.html');
    test('the divider is one film-marker rule (an orange tab on a dashed chalk line), not a row of X and O glyphs', () => {
        for (const src of [root, lg]) {
            expect((src.match(/<div class="rule"/g) || []).length).toBe(1);
            expect(style(src).join('\n')).toMatch(/\.rule:before\{[^}]*width:72px;[^}]*border-top:4px solid var\(--blue\)/);
        }
    });
    test('the two cards are framed differently: a playbook card with an orange top edge, a tape card with a chalk one, and different art', () => {
        expect(root).toMatch(/<article class="card" data-frame="play">[\s\S]*?blueprint-cover\.jpg/);
        expect(root).toMatch(/<article class="card" data-frame="tape">[\s\S]*?long-game-cover\.jpg/);
        const css = style(root).join('\n');
        expect(css).toContain('.card[data-frame=play]{border-top:4px solid var(--blue)}');
        expect(css).toContain('.card[data-frame=tape]{border-top:4px solid var(--bone)}');
        expect(readFileSync(path.join(ROOT, 'img/blueprint-cover.jpg')).equals(readFileSync(path.join(ROOT, 'img/long-game-cover.jpg')))).toBe(false);
    });
    test('the cover art keeps its smallest text large enough to read at card size, even on a 340px phone card (0.28 scale)', () => {
        const gen = read('tools/og-card.mjs');
        for (const cover of ['blueprint-cover.jpg', 'long-game-cover.jpg']) {
            const block = gen.slice(gen.indexOf(`file: '${cover}'`)).split(/\n  \{ file:|\n\];/)[0];
            const sizes = [...block.matchAll(/font-size:(\d+)px/g)].map((m) => Number(m[1]));
            expect(sizes.length, cover).toBeGreaterThan(1);
            expect(Math.min(...sizes) * 0.28, `${cover} has text under 13px at phone card size`).toBeGreaterThanOrEqual(13);
        }
    });
    test('primary and secondary buttons are clearly different: solid orange with slate text, versus a 2px chalk outline with chalk text', () => {
        const css = style(lg).join('\n');
        expect(css).toMatch(/\.pbtn\{[^}]*border:1px solid var\(--blue\);background:var\(--blue\);color:var\(--ink\)/);
        expect(css).toContain('.pbtn-ghost{border:2px solid var(--bone);background:transparent;color:var(--bone)}');
        expect(css).toContain('.pbtn-ghost:hover{background:var(--bone);border-color:var(--bone);color:var(--ink)}');
        expect(ratio('#F2EFE9', '#121413'), 'outline against the board').toBeGreaterThanOrEqual(7);
        expect(lg).toMatch(/class="pbtn pbtn-ghost"/);
    });
});
