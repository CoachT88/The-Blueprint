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
        expect((root.match(/<article class="card">/g) || []).length).toBe(data.products.length);
    });
});

describe('the storefront page', () => {
    const root = read('index.html');
    test('is a catalogue: brand, a short description, and per product artwork, title, blurb, price and button', () => {
        expect(root).toContain('<h1>Coach Tee</h1>');
        expect(root).toContain(data.brand.intro.replace(/&/g, '&amp;'));
        for (const p of data.products) {
            expect(root).toContain(p.title);
            expect(root).toContain(`src="${p.image}"`);
            expect(root).toContain(p.price);
            expect(root).toMatch(new RegExp(`<a class="pbtn" href="/${p.slug}/"`));
        }
    });
    test('offers only what can be bought: no coming-soon cards, no inactive buttons', () => {
        expect(root).not.toMatch(/coming soon|waitlist|notify me|sold out/i);
        expect(root).not.toMatch(/<a[^>]*href="#"/);
        expect(root).not.toMatch(/<button/i);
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
