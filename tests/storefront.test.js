import { describe, test, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    buildAll, renderStorefront, headerHtml, reviewsHtml, reviewMailto, validateReviews, forwarderBlock, AGGREGATE_MIN, TOKENS,
} from '../tools/build-storefront.mjs';

/**
 * THE STOREFRONT.
 *
 * / is Coach Tee's storefront and sells exactly two products: Bedroom Athlete, the mindset (an interactive book on its own
 * site, free to start reading, $29 for full access) and The Blueprint, the training (an app sold on /blueprint/, $99 once).
 * Both pages share one design system: one dark palette, a red accent for Bedroom Athlete, a blue one for The Blueprint,
 * Barlow and Barlow Condensed served from this site.
 *
 * The assessment, goal cards, Daily Blueprint, Research Lab and guides are out of the shopping experience but their pages
 * are NOT deleted: existing links, emails and search results keep working. The Long Game was never launched; Bedroom Athlete
 * replaced it, and its page, card, artwork and sitemap entry are gone, with no redirect.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const data = JSON.parse(read('tools/storefront/products.json'));
const reviewsFile = JSON.parse(read('tools/storefront/reviews.json'));
const style = (src) => [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
const SHOP_PAGES = ['index.html', 'blueprint/index.html'];
const BA_URL = 'https://bedroomathlete.theblueprint.site/';
const ba = data.products.find((p) => p.slug === 'bedroom-athlete');
const bp = data.products.find((p) => p.slug === 'blueprint');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decode = (s) => s.replace(/&middot;/g, '·').replace(/&copy;/g, '©').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** What a reader sees: the body's text, without scripts and markup. */
const visible = (src) => decode(src.match(/<body>[\s\S]*<\/body>/)[0].replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
const cards = (src) => [...src.matchAll(/<article class="card ([a-z]+)" aria-labelledby="p-([a-z-]+)">([\s\S]*?)<\/article>/g)]
    .map((m) => ({ accent: m[1], slug: m[2], html: m[3] }));
/** The custom properties a :root block declares, comments ignored. */
const rootVars = (css) => Object.fromEntries([...css.replace(/\/\*[\s\S]*?\*\//g, '').match(/:root\{([^}]*)\}/)[1]
    .matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)].map((m) => [m[1], m[2].trim()]));
const goodReview = (over = {}) => ({ product: 'blueprint', stars: 5, text: 'A genuine review of reasonable length.', name: 'Anonymous', permission: true, ...over });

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
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const lum = (h) => { const [r, g, b] = hex(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

describe('the committed pages are exactly what the catalogue says', () => {
    test('index.html and the marked blocks of /blueprint/ match the generator', () => {
        const { files } = buildAll();
        expect([...files.keys()]).toEqual(['index.html', 'blueprint/index.html']);
        for (const [rel, text] of files) expect(read(rel), `${rel} has drifted: run node tools/build-storefront.mjs`).toBe(text);
    });
    test('the catalogue is Bedroom Athlete then The Blueprint, at their prices, and the storefront lists nothing else', () => {
        expect(data.products.map((p) => [p.slug, p.title, p.kind, p.price])).toEqual([
            ['bedroom-athlete', 'Bedroom Athlete', 'offsite', '$29'],
            ['blueprint', 'The Blueprint', 'hand', '$99'],
        ]);
        expect(ba.url).toBe(BA_URL);
        expect(cards(read('index.html')).map((c) => [c.slug, c.accent])).toEqual([['bedroom-athlete', 'mindset'], ['blueprint', 'training']]);
        expect(existsSync(path.join(ROOT, 'blueprint', 'index.html'))).toBe(true);
        expect(read('sitemap.xml')).toContain('<loc>https://theblueprint.site/blueprint/</loc>');
    });
    test('a product on another site needs an https address, and an unknown kind of product is refused', () => {
        expect(() => renderStorefront({ ...data, products: [{ ...ba, url: 'http://bedroomathlete.theblueprint.site/' }, bp] })).toThrow(/https/);
        expect(() => renderStorefront({ ...data, products: [{ ...ba, kind: 'external' }, bp] })).toThrow(/kind/);
    });
});

describe('the storefront page', () => {
    const root = read('index.html');
    const text = visible(root);
    test('says the approved words: eyebrow, headline, subheading, both cards and the closing band', () => {
        for (const s of [
            'Sexual health & performance', 'Sexual performance is built, not improvised.',
            'Develop the mindset, habits and training practices that support better sexual health and performance.',
            '01 / The Mindset', 'Bedroom Athlete', "You're not broken. You're untrained.",
            'An interactive book featuring 15 principles and practical tools to change how you approach sexual health and performance.',
            '02 / The Training', 'The Blueprint', 'Train with purpose.',
            'A structured training app with guided routines, daily habits, recovery tools and progress tracking.',
            'One coach. Two paths.', 'Change how you think. Change how you train. Use either product independently or together.',
        ]) expect(text).toContain(s);
        expect(root).toContain('<h1 id="hero-h">Sexual performance is built, not improvised.</h1>');
    });
    test('each card button goes straight to its product: Bedroom Athlete to its own site, The Blueprint to /blueprint/', () => {
        const [first, second] = cards(root);
        expect(first.html).toContain(`<a class="pbtn" href="${BA_URL}" aria-label="Start reading free: Bedroom Athlete">Start reading free</a>`);
        expect(second.html).toContain('<a class="pbtn" href="/blueprint/" aria-label="Explore the training app: The Blueprint">Explore the training app</a>');
        expect([...root.matchAll(/<a class="pbtn" href="([^"]+)"/g)].map((m) => m[1])).toEqual([BA_URL, '/blueprint/']);
    });
    test('Bedroom Athlete says the preview is free and full access is $29 once; The Blueprint says $99 once, no subscription', () => {
        const [first, second] = cards(root);
        /* One line each beside the price, stacked: a separator between them would be left hanging wherever the card is narrow. */
        expect(first.html).toContain('<p class="price"><b>$29</b><span class="price-lines"><span>One-time payment for full access</span> <span>Free preview</span></span></p>');
        expect(second.html).toContain('<p class="price"><b>$99</b><span class="price-lines"><span>One-time payment</span> <span>No subscription</span></span></p>');
        expect(visible(`<body>${first.html}</body>`)).toContain('Start reading free');
        expect(style(root).join('\n')).toContain('.price-lines span{display:block}');
        expect(() => renderStorefront({ ...data, products: [{ ...ba, priceLines: 'One-time payment' }, bp] })).toThrow(/priceLines/);
    });
    test('every card reads label, name, promise, description, price and button before its screenshots, so a phone reaches the button first', () => {
        for (const c of cards(root)) {
            const at = ['class="card-label"', '<h2 ', 'class="card-tag"', 'class="card-blurb"', 'class="price"', 'class="pbtn"', 'class="card-media"'].map((s) => c.html.indexOf(s));
            expect(at.every((i) => i >= 0), c.slug).toBe(true);
            expect([...at].sort((a, b) => a - b), c.slug).toEqual(at);
        }
    });
    test('both cards share one structure, so their prices, buttons and screenshot panels line up side by side', () => {
        const shape = (h) => h.replace(/ (href|aria-label|aria-labelledby|id|src|alt|width|height|loading|decoding)="[^"]*"/g, '').replace(/>[^<]+</g, '><');
        const [first, second] = cards(root);
        expect(shape(first.html)).toBe(shape(second.html));
    });
    test('every screenshot is a file on this site whose real size is the size the page declares, with a description', () => {
        for (const p of data.products) {
            expect(p.media.length, p.slug).toBe(2);
            for (const m of p.media) {
                expect(m.src, p.slug).toMatch(/^\/img\/[a-z0-9-]+\.jpg$/);
                expect(jpegSize(m.src.slice(1)), m.src).toEqual({ w: m.width, h: m.height });
                expect(m.alt.length, m.src).toBeGreaterThan(30);
                expect(root).toContain(`<img src="${m.src}" width="${m.width}" height="${m.height}" alt="${esc(m.alt)}"`);
            }
        }
    });
    test('has no dead links or inactive buttons, and no waitlist, coming-soon or sold-out cards', () => {
        expect(root).not.toMatch(/coming soon|waitlist|notify me|sold out|opens soon/i);
        expect(root).not.toMatch(/<a[^>]*href="#"/);
        expect(root).not.toMatch(/<button/i);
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
        expect(style(root).length).toBe(1);
        expect(root).not.toMatch(/<link[^>]+rel=["']?stylesheet/i);
        expect(root).not.toMatch(/<iframe|<img[^>]+src="https?:|<script[^>]+src=|@import|url\(\s*["']?https?:|fonts\.googleapis|fonts\.gstatic/i);
        expect(root).not.toMatch(/google-analytics|googletagmanager|gtag\(|fbq\(|plausible|hotjar|segment\.com|mixpanel/i);
    });
    test('has exactly one h1, a canonical on the production domain, and every custom property it reads is defined and used', () => {
        expect((root.match(/<h1[\s>]/g) || []).length).toBe(1);
        expect(root).toContain('<link rel="canonical" href="https://theblueprint.site/">');
        const css = style(root).join('\n');
        const declared = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
        const used = new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*[,)]/gi)].map((m) => m[1]));
        expect([...used].filter((v) => !declared.has(v)), 'reads an undefined property').toEqual([]);
        expect([...declared].filter((v) => !used.has(v)), 'defines an unused property').toEqual([]);
    });
    test('adds no JavaScript of its own: the only scripts are the two link forwarders', () => {
        const scripts = [...root.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
        expect(scripts).toHaveLength(2);
        expect(scripts.join('\n')).toMatch(/type=recovery/);
        expect(scripts.join('\n')).toMatch(/#get/);
    });
    test('names its products and prices in its title, description and link preview, and claims no outcome', () => {
        expect(root).toContain('<title>Coach Tee | Bedroom Athlete and The Blueprint</title>');
        expect(root).toMatch(/<meta name="description" content="[^"]*Bedroom Athlete[^"]*free preview, \$29 full access[^"]*The Blueprint[^"]*\$99 one-time\.">/);
        for (const t of [text, read('tools/storefront/products.json')]) {
            expect(t).not.toMatch(/total control|real size|command on demand|knowing you deliver|peak sexual performance|for decades|guarantee|proven|permanent/i);
        }
    });
});

describe('customer access: an existing customer finds the way back in from either page', () => {
    test('the header offers a Customer access menu with Blueprint member sign in and Bedroom Athlete access', () => {
        for (const f of SHOP_PAGES) {
            const header = read(f).match(/<header class="st">[\s\S]*?<\/header>/)[0];
            const drop = header.match(/<details class="st-drop">[\s\S]*?<\/details>/)[0];
            expect(drop, f).toContain('<summary>Customer access');
            expect(drop, f).toContain('<a href="/app/"><b>Blueprint member sign in</b>');
            expect(drop, f).toContain(`<a href="${BA_URL}"><b>Bedroom Athlete access</b>`);
            expect(header, f).toContain(`<a href="${BA_URL}">Bedroom Athlete</a>`);
            expect(header, f).toContain('<a href="/blueprint/">The Blueprint</a>');
        }
    });
    test('the phone menu lists both products, both ways back in, and the help pages', () => {
        for (const f of SHOP_PAGES) {
            const sheet = read(f).match(/<nav class="st-sheet" aria-label="Main">[\s\S]*?<\/nav>/)[0];
            for (const [h, t] of [[BA_URL, 'Bedroom Athlete'], ['/blueprint/', 'The Blueprint'], ['/app/', 'Blueprint member sign in'],
                [BA_URL, 'Bedroom Athlete access'], ['/safety/', 'Safety'], ['/faq/', 'FAQ and privacy'], ['/support/', 'Support']]) {
                expect(sheet, `${f} menu: ${t}`).toContain(`<a href="${h}"><b>${t}</b>`);
            }
        }
    });
    test('the footer keeps every store page, both ways back in and the order contact', () => {
        for (const f of SHOP_PAGES) {
            const src = read(f);
            const foot = src.match(/<!-- STORE-FOOTLINKS:START -->([\s\S]*?)<!-- STORE-FOOTLINKS:END -->/)[1];
            for (const [h, t] of [['/', 'All products'], ['/app/', 'Blueprint member sign in'], [BA_URL, 'Bedroom Athlete access'],
                ['/safety/', 'Safety'], ['/faq/', 'FAQ and privacy'], ['/support/', 'Support']]) {
                expect(foot, `${f} footer: ${t}`).toContain(`<a href="${h}">${t}</a>`);
            }
        }
        expect(read('index.html')).toContain(`mailto:${data.brand.contactEmail}`);
    });
});

describe('one design system across / and /blueprint/', () => {
    const t = rootVars(TOKENS);
    test('the approved palette, type and radii are declared once in the generator, and /blueprint/ declares the same values', () => {
        expect(t).toMatchObject({
            '--bg': '#0B0E14', '--surface': '#141923', '--line': '#232B3A', '--fg': '#F5F7FA', '--fg-2': '#94A3B8',
            '--mindset': '#DC3545', '--mindset-text': '#F87171', '--training': '#2563EB', '--training-text': '#60A5FA',
            '--r-card': '8px', '--r-btn': '4px',
        });
        expect(t['--display']).toMatch(/^"Barlow Condensed",/);
        expect(t['--body']).toMatch(/^"Barlow",/);
        expect(read('index.html')).toContain(TOKENS);
        const page = rootVars(style(read('blueprint/index.html')).join('\n'));
        expect(Object.keys(page).length).toBeGreaterThan(10);
        for (const [k, v] of Object.entries(page)) expect(v, `/blueprint/ ${k}`).toBe(t[k]);
    });
    test('the type is Barlow and Barlow Condensed, self-hosted as woff2 under their licence, and both pages preload the first-screen faces', () => {
        for (const f of SHOP_PAGES) {
            const src = read(f);
            const urls = [...style(src).join('\n').matchAll(/src:url\((\/fonts\/[^)]+)\) format\("woff2"\)/g)].map((m) => m[1]).sort();
            expect(urls, f).toEqual(['/fonts/barlow-condensed-latin-700-normal.woff2', '/fonts/barlow-condensed-latin-800-normal.woff2',
                '/fonts/barlow-latin-400-normal.woff2', '/fonts/barlow-latin-700-normal.woff2']);
            for (const u of urls) expect(readFileSync(path.join(ROOT, u)).subarray(0, 4).toString('latin1'), `${u} is not a woff2 file`).toBe('wOF2');
            expect(src, f).toContain('<link rel="preload" href="/fonts/barlow-condensed-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>');
            expect(src, f).toContain('<link rel="preload" href="/fonts/barlow-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>');
        }
        expect(read('fonts/LICENSE-OFL.txt')).toMatch(/Barlow/);
    });
    test('every text, button, hover and focus colour pair meets WCAG AA', () => {
        for (const ground of [t['--bg'], t['--surface']]) {
            for (const ink of ['--fg', '--fg-2', '--mindset-text', '--training-text']) expect(ratio(t[ink], ground), `${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(t['--fg'], ground), 'the focus ring').toBeGreaterThanOrEqual(3);
            expect(ratio(t['--fg-2'], ground), 'the outline of a secondary button').toBeGreaterThanOrEqual(3);
        }
        for (const fill of ['--mindset', '--mindset-hover', '--training', '--training-hover']) {
            expect(ratio(t['--on-accent'], t[fill]), `button text on ${fill}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(ratio(t['--fg'], t['--mindset']), 'off-white on red is the failing pair that pure white button text avoids').toBeLessThan(4.5);
        const store = style(read('index.html')).join('\n'), page = style(read('blueprint/index.html')).join('\n');
        expect(store).toMatch(/\.pbtn\{[^}]*background:var\(--accent\);color:var\(--on-accent\)/);
        expect(store).toContain('a:focus-visible,summary:focus-visible{outline:2px solid var(--fg)');
        expect(page).toMatch(/\.btn\{[^}]*background:var\(--training\);color:var\(--on-accent\)/);
        expect(page).toContain(':focus-visible{outline:2px solid var(--fg)');
    });
    test('text wraps without leaving one word alone on a last line: paragraphs wrap "pretty", headings and centred lines balance', () => {
        const store = style(read('index.html')).join('\n'), page = style(read('blueprint/index.html')).join('\n');
        expect(store).toContain('p{text-wrap:pretty}');
        expect(store).toMatch(/h1,h2,h3\{[^}]*text-wrap:balance/);
        expect(store).toMatch(/\.closing p\{[^}]*text-wrap:balance/);
        expect(page).toContain('p,li{text-wrap:pretty}');
    });
    test('each product keeps its own accent: a red stripe and button for Bedroom Athlete, blue for The Blueprint; cards 8px, buttons 4px', () => {
        const css = style(read('index.html')).join('\n');
        expect(css).toMatch(/\.card\{--accent:var\(--training\);[^}]*border-top:4px solid var\(--accent\);border-radius:var\(--r-card\)/);
        expect(css).toContain('.card.mindset{--accent:var(--mindset);--accent-hover:var(--mindset-hover);--accent-text:var(--mindset-text)');
        expect(css).toMatch(/\.pbtn\{[^}]*border-radius:var\(--r-btn\)/);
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

describe('The Long Game is gone: Bedroom Athlete replaced it', () => {
    /** Every HTML file the site serves: the repository root is the site, less what .assetsignore keeps back. */
    const htmlFiles = (dir = ROOT, out = []) => {
        for (const name of readdirSync(dir)) {
            if (['node_modules', 'tests', 'tools', 'docs', 'supabase', 'functions'].includes(name) || name.startsWith('.')) continue;
            const abs = path.join(dir, name);
            if (statSync(abs).isDirectory()) htmlFiles(abs, out);
            else if (name.endsWith('.html')) out.push(path.relative(ROOT, abs));
        }
        return out;
    };
    test('its page, artwork and catalogue entry are deleted, with no redirect left in its place', () => {
        expect(existsSync(path.join(ROOT, 'long-game'))).toBe(false);
        expect(existsSync(path.join(ROOT, 'img/long-game-cover.jpg'))).toBe(false);
        expect(existsSync(path.join(ROOT, '_redirects'))).toBe(false);
        expect(data.products.map((p) => p.slug)).not.toContain('long-game');
    });
    test('no served page, the sitemap, the catalogue or the generators mention it', () => {
        const files = htmlFiles();
        expect(files).toContain('index.html');
        expect(files).toContain('blueprint/index.html');
        expect(files.length).toBeGreaterThanOrEqual(30);
        for (const f of [...files, 'sitemap.xml', 'robots.txt', 'tools/storefront/products.json', 'tools/build-storefront.mjs', 'tools/og-card.mjs', 'src/worker.js']) {
            expect(read(f), f).not.toMatch(/long[- ]?game/i);
        }
    });
});

describe('the Blueprint product page keeps its checkout and loses the funnels', () => {
    const page = read('blueprint/index.html');
    test('the embedded Stripe checkout, price and mount are still there', () => {
        expect(page).toContain('id="checkout-mount"');
        expect(page).toContain("fetch('/api/create-checkout-session'");
        expect(page).toContain('id="buy-onsite"');
    });
    test('its canonical is /blueprint/, and its header is the storefront header with a buy button', () => {
        expect(page).toContain('<link rel="canonical" href="https://theblueprint.site/blueprint/">');
        expect(page).toContain(headerHtml(data, { buy: true }));
        expect(page).toContain('<a class="st-buy" href="#get">Get The Blueprint, $99</a>');
        expect(page).not.toContain('SITE-NAV');
    });
});

describe('reviews: simple, honest, private', () => {
    const brand = data.brand;
    test('every product page on this site offers a way to review it, addressed to the contact email, naming the product', () => {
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
        expect(reviewsHtml(ba, five, brand)).not.toContain('Reviews</h2>');
    });
    test('a page never calls anything a verified purchase, because nothing here verifies one', () => {
        for (const f of SHOP_PAGES) expect(read(f), f).not.toMatch(/verified (purchase|buyer|customer|owner)/i);
        expect(() => validateReviews([goodReview({ verified: true })], data.products)).toThrow(/verified/);
    });
    test('validation refuses a review without permission, with a bad rating, with an address or link in it, or for a product with no page here', () => {
        const bad = [
            goodReview({ permission: false }), goodReview({ permission: undefined }), goodReview({ stars: 0 }), goodReview({ stars: 6 }), goodReview({ stars: 4.5 }),
            goodReview({ text: 'short' }), goodReview({ name: '' }), goodReview({ name: 'me@example.com' }), goodReview({ text: 'write me at a@b.co please thanks' }),
            goodReview({ name: 'see https://x.test' }), goodReview({ product: 'nope' }), goodReview({ product: 'bedroom-athlete' }),
        ];
        for (const r of bad) expect(() => validateReviews([r], data.products), JSON.stringify(r)).toThrow();
        expect(() => validateReviews([goodReview()], data.products)).not.toThrow();
    });
});

describe('link previews are current', () => {
    test('og-card.jpg, og-store.jpg and og-blueprint.jpg are 1200 by 630', () => {
        for (const f of ['og-card.jpg', 'og-store.jpg', 'og-blueprint.jpg']) expect(jpegSize(`img/${f}`), f).toEqual({ w: 1200, h: 630 });
    });
    test('/ and /blueprint/ each point at their own described preview, and neither preview prints a price', () => {
        expect(read('index.html')).toContain('<meta property="og:image" content="https://theblueprint.site/img/og-store.jpg">');
        expect(read('blueprint/index.html')).toContain('<meta property="og:image" content="https://theblueprint.site/img/og-blueprint.jpg">');
        for (const f of SHOP_PAGES) expect(read(f), f).toMatch(/<meta property="og:image:alt" content="[^"]{30,}">/);
        /* A platform keeps a preview image for weeks, so a price printed on one would outlive a price change. */
        const gen = read('tools/og-card.mjs');
        for (const file of ['og-store.jpg', 'og-blueprint.jpg']) {
            const block = gen.slice(gen.indexOf(`file: '${file}'`)).split(/\n {2}\{ file:|\n\];/)[0];
            expect(block.length, file).toBeGreaterThan(200);
            expect(block, `${file} prints a price`).not.toMatch(/\$\d/);
        }
    });
    test('no served page quotes the old $30 price in its meta or visible text', () => {
        for (const f of SHOP_PAGES) expect(read(f), f).not.toMatch(/\$30\b/);
    });
});
