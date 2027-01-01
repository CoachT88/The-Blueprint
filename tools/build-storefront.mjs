#!/usr/bin/env node
/**
 * Builds the storefront from one data file.
 *
 *   node tools/build-storefront.mjs           write the pages
 *   node tools/build-storefront.mjs --check   report drift, write nothing
 *
 * Source of truth:   tools/storefront/products.json   the catalogue: Bedroom Athlete and The Blueprint
 *                    tools/storefront/reviews.json    reviews approved for publication
 * Written:           index.html                       the storefront
 *                    blueprint/index.html             only the marked blocks: shared styles, header, reviews, footer links
 *                    team/index.html                  both products together, and ONLY while completeTeam.enabled is true
 *
 * WHY GENERATED. Every page here is self-contained (one inline <style>, no external stylesheet, no font CDN, no script
 * to render it), because a man reading about sexual health should not have his visit announced to anybody's CDN, and
 * the Worker serves the repository root as static files with no build step. So the build runs on a developer machine,
 * the output is committed, and tests/storefront.test.js fails when the committed pages and this data disagree.
 *
 * Product kinds:
 *   kind "offsite"  the product has its own site (Bedroom Athlete). Its card and the navigation link to `url`.
 *   kind "hand"     a page written by hand at /<slug>/ (The Blueprint). Its card links there; add the URL to sitemap.xml.
 *
 * REVIEWS. Customers write to the contact address from the product page (a pre-filled email). Nothing is collected by
 * a server. Coach Tee reads each one and, only with the sender's permission, adds it to reviews.json. A review is never
 * labelled a verified purchase here because nothing here verifies one.
 */
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ORIGIN = 'https://theblueprint.site';
/** Beside every purchase button, on the storefront, on /blueprint/ and (as the same words) in Bedroom Athlete. Both products open in the browser: nothing is downloaded. */
export const ACCESS_NOTE = 'No downloads required. Access your products directly through your browser and add them to your Home Screen for one-tap access. Available on iPhone and Android.';
/** An average is not shown until there are enough reviews for it to mean something. */
export const AGGREGATE_MIN = 5;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escAttr = esc;

/* ── design tokens: COACH TEE ──────────────────────────────────────────────────────────────────────────────────
   One dark system for the parent brand, with one accent per product: red for Bedroom Athlete (the mindset), blue for
   The Blueprint (the training). blueprint/index.html declares the same values in its own :root (tests hold them equal).
   Contrast (WCAG 2.x), every pair this page uses:
     --fg on --bg 18.0, on --surface 16.6 · --fg-2 on --bg 7.5, on --surface 6.9
     --mindset-text on --bg 7.0, on --surface 6.4 · --training-text on --bg 7.6, on --surface 6.9
     #FFFFFF on --mindset 4.5 (hover 5.6) · #FFFFFF on --training 5.2 (hover 6.7)
   So a red button carries pure white text: --fg (#F5F7FA) on --mindset is 4.2 and would fail. */
export const TOKENS = `:root{
  --bg:#0B0E14;--surface:#141923;--line:#232B3A;--fg:#F5F7FA;--fg-2:#94A3B8;--on-accent:#FFFFFF;
  --mindset:#DC3545;--mindset-hover:#C82333;--mindset-text:#F87171;
  --training:#2563EB;--training-hover:#1D4ED8;--training-text:#60A5FA;
  --body:"Barlow",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --display:"Barlow Condensed","Arial Narrow","Roboto Condensed",Impact,sans-serif;
  --r-card:8px;--r-btn:4px;--pad:clamp(20px,5vw,40px);--wide:1120px;
}`;

/* Self-hosted Barlow and Barlow Condensed (SIL OFL, fonts/LICENSE-OFL.txt): the page makes no third-party request. */
export const FONT_FACES = `@font-face{font-family:"Barlow";font-style:normal;font-weight:400;font-display:swap;src:url(/fonts/barlow-latin-400-normal.woff2) format("woff2")}
@font-face{font-family:"Barlow";font-style:normal;font-weight:700;font-display:swap;src:url(/fonts/barlow-latin-700-normal.woff2) format("woff2")}
@font-face{font-family:"Barlow Condensed";font-style:normal;font-weight:700;font-display:swap;src:url(/fonts/barlow-condensed-latin-700-normal.woff2) format("woff2")}
@font-face{font-family:"Barlow Condensed";font-style:normal;font-weight:800;font-display:swap;src:url(/fonts/barlow-condensed-latin-800-normal.woff2) format("woff2")}`;

/* The two faces the first screen needs before it can paint its text. */
export const FONT_PRELOADS = `<link rel="preload" href="/fonts/barlow-condensed-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/barlow-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>`;

/* Header, footer and review styles. Written to be pasted inside any page's single <style>, which defines the tokens.
   The header needs no script: both menus are <details> elements. Wide screens show the products, a Customer access
   menu and (on /blueprint/) the buy button; narrow screens fold everything into one Menu. */
export const SHARED_CSS = `.st{position:relative;z-index:20;background:var(--bg);border-bottom:1px solid var(--line)}
.st-in{max-width:var(--wide);margin:0 auto;padding:10px var(--pad);min-height:64px;display:flex;align-items:center;gap:12px 22px}
.st-brand{display:inline-flex;align-items:center;gap:10px;min-height:44px;margin-right:auto;color:var(--fg);text-decoration:none;font-family:var(--display);font-weight:800;font-size:22px;line-height:1;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
.st-mark{display:grid;place-items:center;width:34px;height:34px;border:2px solid var(--fg);border-radius:var(--r-btn);font-size:16px;letter-spacing:.02em}
.st summary{list-style:none;cursor:pointer}
.st summary::-webkit-details-marker{display:none}
.st-nav{display:none;align-items:center;gap:4px 26px}
.st-nav>a,.st-drop>summary{display:inline-flex;align-items:center;gap:8px;min-height:44px;color:var(--fg-2);font-weight:700;font-size:16px;text-decoration:none;white-space:nowrap}
.st-nav>a:hover,.st-drop>summary:hover,.st-drop[open]>summary{color:var(--fg)}
.st-chev{width:7px;height:7px;margin:0 2px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:translateY(-2px) rotate(45deg)}
[open]>summary>.st-chev{transform:translateY(2px) rotate(225deg)}
.st-drop{position:relative}
.st-pop{position:absolute;right:0;top:calc(100% + 10px);width:300px;padding:8px;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);box-shadow:0 18px 40px rgba(0,0,0,.5)}
.st-pop a{display:block;padding:12px 14px;border-radius:var(--r-btn);color:var(--fg);text-decoration:none}
.st-pop a:hover{background:var(--bg)}
.st-pop b,.st-sheet b{display:block;font-weight:700;font-size:16px;line-height:1.3}
.st-pop span,.st-sheet span{display:block;font-size:14px;line-height:1.35;color:var(--fg-2)}
.st-buy{display:none;align-items:center;min-height:44px;padding:0 18px;border-radius:var(--r-btn);background:var(--training);color:var(--on-accent);font-weight:700;font-size:16px;text-decoration:none;white-space:nowrap}
.st-buy:hover{background:var(--training-hover)}
.st-menu>summary{display:inline-flex;align-items:center;gap:10px;min-height:44px;padding:0 14px;border:1px solid var(--line);border-radius:var(--r-btn);color:var(--fg);font-weight:700;font-size:16px}
.st-burger{position:relative;width:18px;height:12px;border-top:2px solid currentColor;border-bottom:2px solid currentColor}
.st-burger:before,.st-burger:after{content:"";position:absolute;left:0;right:0;top:3px;border-top:2px solid currentColor}
.st-menu[open] .st-burger{border-color:transparent}
.st-menu[open] .st-burger:before{transform:rotate(45deg)}
.st-menu[open] .st-burger:after{transform:rotate(-45deg)}
.st-sheet{position:absolute;left:0;right:0;top:100%;max-height:calc(100vh - 64px);overflow:auto;padding:6px var(--pad) 22px;background:var(--bg);border-bottom:1px solid var(--line);box-shadow:0 24px 40px rgba(0,0,0,.5)}
.st-sheet p{margin:18px 0 4px;font-family:var(--display);font-weight:700;font-size:14px;letter-spacing:.16em;text-transform:uppercase;color:var(--fg-2)}
.st-sheet a{display:flex;flex-direction:column;justify-content:center;min-height:52px;padding:6px 0;border-bottom:1px solid var(--line);color:var(--fg);text-decoration:none}
@media (min-width:560px){.st-buy{display:inline-flex}}
@media (min-width:960px){.st-nav{display:flex}.st-menu{display:none}}
.st-foot{border-top:1px solid var(--line);padding:34px 0 48px;font-size:15px;color:var(--fg-2)}
.st-foot-in{max-width:var(--wide);margin:0 auto;padding:0 var(--pad)}
.st-foot nav{display:flex;flex-wrap:wrap;gap:0 24px;margin:0 0 14px}
.st-foot nav a{display:inline-flex;align-items:center;min-height:44px;min-width:44px;color:var(--fg);font-weight:700;text-decoration:none}
.st-foot nav a:hover{text-decoration:underline;text-underline-offset:4px}
.st-foot p{margin:0 0 10px;max-width:72ch}
.st-foot p a{color:var(--fg)}
.rv{max-width:var(--wide);margin:0 auto clamp(40px,6vw,64px);padding:0 var(--pad)}
.rv h2{font-size:clamp(30px,4vw,40px);margin:0 0 8px}
.rv-sub{color:var(--fg-2);font-size:16px;margin:0 0 18px;max-width:70ch}
.rv-list{list-style:none;margin:0 0 16px;padding:0;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr))}
.rv-item{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);padding:20px}
.rv-stars{color:var(--fg);letter-spacing:2px;font-size:18px}
.rv-text{margin:8px 0 10px;color:var(--fg);white-space:pre-line}
.rv-by{margin:0;font-size:14px;color:var(--fg-2)}
.rv-invite{margin:0;font-size:15px;color:var(--fg-2)}
.rv-invite a{color:var(--training-text)}`;

const REVIEW_CSS_MARK = ['/* STORE-SHARED-CSS:START */', '/* STORE-SHARED-CSS:END */'];
const HEADER_MARK = ['<!-- STORE-HEADER:START -->', '<!-- STORE-HEADER:END -->'];
const REVIEWS_MARK = ['<!-- STORE-REVIEWS:START -->', '<!-- STORE-REVIEWS:END -->'];
const FOOTLINKS_MARK = ['<!-- STORE-FOOTLINKS:START -->', '<!-- STORE-FOOTLINKS:END -->'];

/* ── navigation ─────────────────────────────────────────────────────────────────────────────────────────────── */
export const productHref = (p) => (p.kind === 'offsite' ? p.url : `/${p.slug}/`);
const offsite = (data) => data.products.find((p) => p.kind === 'offsite' && p.slug === 'bedroom-athlete');

/** Where an existing customer goes back in: the Blueprint app, and the Bedroom Athlete book on its own site. */
export function accessLinks(data) {
  return [
    ['/app/', 'Blueprint member sign in', 'Sign in to the training app'],
    [offsite(data).url, 'Bedroom Athlete access', 'Open the interactive book'],
  ];
}
export const HELP_LINKS = [['/safety/', 'Safety'], ['/faq/', 'FAQ and privacy'], ['/support/', 'Support']];

export function footLinks(data) {
  const [app, book] = accessLinks(data);
  return [['/', 'All products'], [app[0], app[1]], [book[0], book[1]], ...HELP_LINKS];
}

export function headerHtml(data, { buy = false } = {}) {
  const products = data.products.map((p) => [productHref(p), p.title, p.kindOf]);
  const access = accessLinks(data);
  const sheetLink = ([h, t, s]) => `<a href="${escAttr(h)}"><b>${esc(t)}</b>${s ? `<span>${esc(s)}</span>` : ''}</a>`;
  return `<header class="st">
  <div class="st-in">
    <a class="st-brand" href="/"><span class="st-mark" aria-hidden="true">CT</span><span>Coach Tee</span></a>
    <nav class="st-nav" aria-label="Main">
      ${products.map(([h, t]) => `<a href="${escAttr(h)}">${esc(t)}</a>`).join('\n      ')}
      <details class="st-drop">
        <summary>Customer access<span class="st-chev" aria-hidden="true"></span></summary>
        <div class="st-pop">
          ${access.map(sheetLink).join('\n          ')}
        </div>
      </details>
    </nav>${buy ? '\n    <a class="st-buy" href="#get">Get The Blueprint, $99</a>' : ''}
    <details class="st-menu">
      <summary><span class="st-burger" aria-hidden="true"></span>Menu</summary>
      <nav class="st-sheet" aria-label="Main">
        <p>Products</p>
        ${products.map(sheetLink).join('\n        ')}
        <p>Customer access</p>
        ${access.map(sheetLink).join('\n        ')}
        <p>Help</p>
        ${HELP_LINKS.map(sheetLink).join('\n        ')}
      </nav>
    </details>
  </div>
</header>`;
}

export function footLinksHtml(data) {
  return `<nav aria-label="Store pages">
      ${footLinks(data).map(([h, t]) => `<a href="${escAttr(h)}">${esc(t)}</a>`).join('\n      ')}
    </nav>`;
}

export function footerHtml(data) {
  const { brand } = data;
  return `<footer class="st-foot">
  <div class="st-foot-in">
    ${FOOTLINKS_MARK[0]}${footLinksHtml(data)}${FOOTLINKS_MARK[1]}
    <p><b>Education and training, not medical care.</b> Nothing here diagnoses, treats or cures anything, and no product promises a particular result. If erection problems come on suddenly or don't go away, see a doctor first. If something hurts, stop. Read <a href="/safety/">Safety</a> before you start.</p>
    <p>${esc(brand.referencesNote)}</p>
    <p>Questions or problems with an order: <a href="mailto:${escAttr(brand.contactEmail)}">${esc(brand.contactEmail)}</a></p>
    <p>&copy; Coach Tee</p>
  </div>
</footer>`;
}

/* ── reviews ────────────────────────────────────────────────────────────────────────────────────────────────── */
function stars(n) { return '★'.repeat(n) + '☆'.repeat(5 - n); }

export function reviewMailto(product, brand) {
  const body = [
    `Product: ${product.title}`, '',
    'Star rating (1 to 5):', '',
    'My review:', '', '',
    'Name to show (leave blank to be shown as "Anonymous"):', '',
    'I give Coach Tee permission to publish this review with the name above (yes or no):', '',
    'Your email address is never published.',
  ].join('\r\n');
  return `mailto:${brand.contactEmail}?subject=${encodeURIComponent('Review: ' + product.title)}&body=${encodeURIComponent(body)}`;
}

/** Reviews are shown on a product's page on this site, so only a product with a page here can have one. */
export function validateReviews(reviews, products) {
  const slugs = new Set(products.filter((p) => p.kind === 'hand').map((p) => p.slug));
  reviews.forEach((r, i) => {
    const at = `reviews.json[${i}]`;
    if (!slugs.has(r.product)) throw new Error(`${at}: unknown product "${r.product}" (reviews are shown only on a product page on this site)`);
    if (!Number.isInteger(r.stars) || r.stars < 1 || r.stars > 5) throw new Error(`${at}: stars must be an integer 1-5`);
    if (typeof r.text !== 'string' || r.text.trim().length < 10) throw new Error(`${at}: text is missing or too short`);
    if (r.permission !== true) throw new Error(`${at}: a review is published only with the sender's permission (permission: true)`);
    if (typeof r.name !== 'string' || !r.name.trim()) throw new Error(`${at}: name is required; use "Anonymous" if the sender gave none`);
    if (/@|https?:\/\//i.test(r.name) || /@/.test(r.text)) throw new Error(`${at}: contains an email address or link; remove it before publishing`);
    if ('verified' in r || 'verifiedPurchase' in r) throw new Error(`${at}: this site does not verify purchases, so reviews are never labelled verified`);
  });
}

export function reviewsHtml(product, reviews, brand) {
  const mine = reviews.filter((r) => r.product === product.slug);
  const invite = `<p class="rv-invite">Used ${esc(product.title)}? <a href="${escAttr(reviewMailto(product, brand))}">Write a review</a>. It opens an email to Coach Tee with a rating, your review and an optional display name.</p>`;
  if (!mine.length) return `<div class="rv" id="reviews">\n  ${invite}\n</div>`;
  const avg = mine.reduce((a, r) => a + r.stars, 0) / mine.length;
  const agg = mine.length >= AGGREGATE_MIN
    ? `<p class="rv-sub"><b>${avg.toFixed(1)} out of 5</b> from ${mine.length} reviews.</p>` : '';
  return `<section class="rv" id="reviews" aria-labelledby="reviews-h">
  <h2 id="reviews-h">Reviews</h2>
  <p class="rv-sub">Shared with permission, in the customer's own words. They are individual experiences, not a prediction of your results.</p>
  ${agg}
  <ul class="rv-list">
${mine.map((r) => `    <li class="rv-item"><span class="rv-stars" role="img" aria-label="${r.stars} out of 5 stars">${stars(r.stars)}</span><p class="rv-text">${esc(r.text.trim())}</p><p class="rv-by">${esc(r.name.trim())}${r.date ? ', ' + esc(r.date) : ''}</p></li>`).join('\n')}
  </ul>
  ${invite}
</section>`;
}

/* ── the storefront ─────────────────────────────────────────────────────────────────────────────────────────── */
function head({ title, description, ogTitle = title, ogDescription = description, canonical, image, imageAlt }) {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="description" content="${escAttr(description)}">
<meta name="theme-color" content="#0B0E14">
<meta property="og:title" content="${escAttr(ogTitle)}">
<meta property="og:description" content="${escAttr(ogDescription)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Coach Tee">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${ORIGIN}${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${escAttr(imageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${canonical}">
<title>${esc(title)}</title>`;
}

/* The two things that arrive at "/" and must not dead-end. Byte-identical to the block in blueprint/index.html
   (tests/storefront.test.js holds the two together). See the comment there for why it is shaped this way. */
export function forwarderBlock() {
  const src = readFileSync(path.join(ROOT, 'tools/storefront/forwarder.html'), 'utf8');
  return src.trimEnd();
}

/* Old links point at /#get (the purchase call to action on every page, and the app's buy link) and /#look (The App page's link
   to the screenshot gallery). The sales page moved to /blueprint/, so send both there with their query intact. */
const GET_REDIRECT = `<script>
(function(){
    try{
        var h=window.location.hash||'';
        if(h==='#get'||h==='#look'){ window.location.replace('/blueprint/'+(window.location.search||'')+h); }
    }catch(e){ /* stay put */ }
})();
</script>`;

/* THE PAGE, IN READING ORDER. The storefront is a first conversation with Coach Tee that ends at two offers:
     1 hero          the outcome, the reader's own words for the problem, and a jump straight to the offers
     2 #story        the athletes, the questions he asks himself, Coach Tee's own story
     3 #identity     the identity statement as a pull quote
     4 #team         the lead-in, then #training-camp (The First 90: the opening, the roadmap, what each offer is for, the word on
                     updates; see CAMP_CSS), then one self-contained column per product: its compact card (role, name, promise,
                     one line, price, button), its full narrative, its real screenshots, and its price and button again
     5 #which        which one to start with, as plain text links
     6 closing       the closing message; the footer carries the safety line and the note on the athletes named
   A reader who is ready to buy taps the hero's jump and lands on the team; one who is not reads on. Below 960px the two
   columns stack, each a complete product section, and a two-link switcher under the team heading goes straight to
   either one. From 960px the columns stand side by side at equal width; the cards share a row (a subgrid), so the two
   prices and buttons line up, and each narrative runs on below its own card, with a 1px rule in the card-border colour
   down the middle of the gap so the two narratives read as two tracks. It is absolutely placed in the second grid row,
   so it takes no cell and starts where the narratives start; stacked, it does not exist. Every purchase button on the page goes to
   one of two places, the book's own site or /blueprint/: the columns and the decision help repeat those two
   destinations, they never add a third (tests/storefront.test.js holds that). */
const PAGE_CSS = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{animation:none!important;transition:none!important}}
body{margin:0;background:var(--bg);color:var(--fg);font-family:var(--body);font-size:17px;line-height:1.55;-webkit-font-smoothing:antialiased}
img{max-width:100%;height:auto;display:block}
a{color:var(--training-text)}
a:focus-visible,summary:focus-visible{outline:2px solid var(--fg);outline-offset:3px}
h1,h2,h3{margin:0;font-family:var(--display);font-weight:800;line-height:1;letter-spacing:.01em;text-transform:uppercase;color:var(--fg);text-wrap:balance}
p{text-wrap:pretty}
[id]{scroll-margin-top:16px}
.wrap{max-width:var(--wide);margin:0 auto;padding:0 var(--pad)}
.hero{padding-top:clamp(22px,5vw,64px);padding-bottom:clamp(28px,4.4vw,56px)}
.paths{display:flex;gap:6px;margin:0 0 14px}
.paths i{display:block;width:28px;height:4px;border-radius:2px;background:var(--mindset)}
.paths i+i{background:var(--training)}
.eyebrow{margin:0;font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.16em;text-transform:uppercase;color:var(--fg-2)}
.hero h1{margin-top:10px;font-size:clamp(32px,6vw,72px);max-width:15em}
.lede{margin:14px 0 0;max-width:52ch;font-size:clamp(16px,1.9vw,20px);line-height:1.5;color:var(--fg-2)}
.jump{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:52px;margin-top:22px;padding:8px 22px;border:2px solid var(--fg-2);border-radius:var(--r-btn);color:var(--fg);font-weight:700;font-size:18px;line-height:1.2;text-decoration:none}
.jump:hover{border-color:var(--fg)}
.price-note{margin:12px 0 0;font-size:15px;line-height:1.4;color:var(--fg-2)}
.sec{padding:clamp(44px,7vw,88px) 0;border-top:1px solid var(--line)}
.sec h2{font-size:clamp(30px,4.6vw,52px);max-width:20em}
.prose{max-width:62ch}
.prose p{margin:18px 0 0;font-size:clamp(17px,1.6vw,19px);line-height:1.65}
.opening p:first-child{margin:0;font-family:var(--display);font-weight:700;font-size:clamp(25px,3.4vw,38px);line-height:1.1;color:var(--fg);text-wrap:balance}
.opening p:last-child{font-weight:700}
.opening+h2{margin-top:clamp(34px,5vw,56px)}
.questions{margin:24px 0 0}
.questions p{margin:10px 0 0;font-family:var(--display);font-weight:700;font-size:clamp(21px,2.4vw,26px);line-height:1.2;color:var(--fg);text-wrap:balance}
.letter{max-width:62ch;margin:28px 0 0;padding:clamp(4px,1vw,10px) clamp(20px,4vw,34px) clamp(22px,4vw,32px);background:var(--surface);border:1px solid var(--line);border-left:4px solid var(--mindset);border-radius:var(--r-card)}
.letter p{margin:18px 0 0;font-size:clamp(17px,1.6vw,19px);line-height:1.65}
.pull{margin:0;padding:clamp(52px,8vw,104px) 0;background:var(--surface);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.pull figure,.pull blockquote{margin:0}
.pull blockquote p{margin:0;max-width:21em;font-family:var(--display);font-weight:800;font-size:clamp(30px,5.2vw,62px);line-height:1.05;letter-spacing:.01em;text-transform:uppercase;color:var(--fg);text-wrap:balance}
.pull figcaption{margin-top:22px;font-family:var(--display);font-weight:700;font-size:16px;line-height:1.2;letter-spacing:.16em;text-transform:uppercase;color:var(--mindset-text)}
.team h2{margin-top:clamp(30px,4vw,44px)}
.pnav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:clamp(20px,3vw,28px) 0 0}
.pnav a{display:flex;flex-direction:column;justify-content:center;gap:4px;min-height:64px;padding:10px 14px;background:var(--surface);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:var(--r-btn);color:var(--fg);text-decoration:none}
.pnav span{font-family:var(--display);font-weight:700;font-size:13px;line-height:1.2;letter-spacing:.12em;text-transform:uppercase;color:var(--accent-text)}
.pnav b{font-family:var(--display);font-weight:800;font-size:clamp(19px,5vw,24px);line-height:1.05;text-transform:uppercase}
.pnav a:hover b{text-decoration:underline;text-underline-offset:4px}
.cols{display:grid;grid-template-columns:minmax(0,1fr);margin:clamp(22px,3vw,32px) 0 0}
.prod+.prod{margin-top:clamp(56px,10vw,80px);padding-top:clamp(44px,8vw,64px);border-top:1px solid var(--line)}
.prod,.pnav a,.decide>li{--accent:var(--training);--accent-hover:var(--training-hover);--accent-text:var(--training-text);--glow:rgba(37,99,235,.20)}
.prod.mindset,.pnav a.mindset,.decide>li.mindset{--accent:var(--mindset);--accent-hover:var(--mindset-hover);--accent-text:var(--mindset-text);--glow:rgba(220,53,69,.16)}
.card{display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--line);border-top:4px solid var(--accent);border-radius:var(--r-card);overflow:hidden}
.card-head{padding:20px 20px 0}
.card-label{margin:0 0 8px;font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.16em;text-transform:uppercase;color:var(--accent-text)}
.card h3{font-size:clamp(32px,4.2vw,46px)}
.card-tag{margin:8px 0 0;font-family:var(--display);font-weight:700;font-size:clamp(20px,2.3vw,25px);line-height:1.15;color:var(--fg)}
.card-blurb{margin:12px 20px 0;font-size:16px;line-height:1.5;color:var(--fg-2)}
.card-buy{display:grid;gap:14px;margin-top:auto;padding:18px 20px 20px}
.price{margin:0;display:flex;align-items:center;gap:12px}
.price b{font-family:var(--display);font-weight:800;font-size:40px;line-height:1;color:var(--fg)}
.price span{font-size:15px;line-height:1.35;color:var(--fg-2)}
.price-lines span{display:block}
.pbtn{display:flex;align-items:center;justify-content:center;min-height:52px;padding:8px 20px;border-radius:var(--r-btn);background:var(--accent);color:var(--on-accent);font-weight:700;font-size:18px;line-height:1.2;text-align:center;text-decoration:none}
.pbtn:hover{background:var(--accent-hover)}
.access-note{margin:0;font-size:14px;line-height:1.45;color:var(--fg-2);text-align:center}
.prod-close .access-note{max-width:420px}
.prod-text{margin-top:clamp(10px,2vw,18px)}
.prod-text p{font-size:clamp(17px,1.25vw,18px)}
.prod-media{display:flex;justify-content:center;align-items:flex-start;gap:14px;height:clamp(250px,72vw,340px);overflow:hidden;margin:30px 0 0;padding:20px 16px 0;border:1px solid var(--line);border-radius:var(--r-card);background:radial-gradient(70% 90% at 50% 100%,var(--glow),transparent 72%),var(--surface)}
.device{flex:0 1 150px;min-width:0;padding:5px;background:var(--surface);border:1px solid var(--line);border-radius:22px;box-shadow:0 16px 40px rgba(0,0,0,.5)}
.device+.device{margin-top:22px}
.device img{width:100%;border-radius:17px}
.prod-close{max-width:62ch;margin-top:30px}
.prod-close p{margin:0 0 10px;font-size:clamp(17px,1.6vw,19px);line-height:1.5;color:var(--fg-2)}
.prod-close p:first-child{font-family:var(--display);font-weight:700;font-size:clamp(22px,2.6vw,28px);line-height:1.15;color:var(--fg)}
.prod-close .prod-price{margin:18px 0 16px;color:var(--fg-2)}
.prod-price b{display:block;margin:0 0 6px;font-family:var(--display);font-weight:800;font-size:40px;line-height:1;color:var(--fg)}
.prod-close .pbtn{max-width:420px}
.decide{list-style:none;margin:clamp(22px,3vw,32px) 0 0;padding:0;display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
.decide>li{background:var(--surface);border:1px solid var(--line);border-top:4px solid var(--accent);border-radius:var(--r-card);padding:20px 22px 12px}
.decide>li.both{border-top-color:var(--fg-2)}
.decide h3{font-size:clamp(22px,2.4vw,27px);line-height:1.1}
.decide ul{margin:12px 0 6px;padding-left:20px;color:var(--fg-2)}
.decide ul li{margin:0 0 8px}
.decide a{display:inline-flex;align-items:center;gap:8px;min-height:44px;color:var(--accent-text);font-weight:700;text-decoration:none}
.decide a:hover{text-decoration:underline;text-underline-offset:4px}
.closing{padding:clamp(40px,7vw,80px) 0;background:var(--surface);border-top:1px solid var(--line);text-align:center}
.closing h2{font-size:clamp(32px,5vw,54px)}
.closing p{margin:16px auto 0;max-width:52ch;font-size:clamp(17px,1.9vw,20px);color:var(--fg-2);text-wrap:balance}
.closing p b{font-family:var(--display);font-weight:800;font-size:clamp(22px,2.8vw,30px);line-height:1.15;letter-spacing:.01em;text-transform:uppercase;color:var(--fg)}
.closing .sig{margin-top:18px;font-family:var(--display);font-weight:700;font-size:16px;letter-spacing:.16em;text-transform:uppercase;color:var(--fg-2)}
@media (min-width:560px){
  .card-head{padding:24px 26px 0}
  .card-blurb{margin:14px 26px 0;font-size:17px}
  .card-buy{padding:20px 26px 24px}
  .prod-media{height:380px;gap:18px}
  .device{flex-basis:170px}
}
@media (min-width:860px){
  .decide{grid-template-columns:repeat(3,minmax(0,1fr))}
}
@media (min-width:960px){
  .pnav{display:none}
  .cols{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:auto auto;column-gap:clamp(32px,4vw,56px);position:relative}
  .cols::after{content:'';position:absolute;grid-column:1/-1;grid-row:2;top:clamp(10px,2vw,18px);bottom:0;left:50%;width:1px;transform:translateX(-50%);background:var(--line);pointer-events:none}
  .prod{display:grid;grid-row:span 2;grid-template-rows:subgrid;align-content:start}
  .prod+.prod{margin-top:0;padding-top:0;border-top:0}
  .card-head{padding:26px 28px 0}
  .card-blurb{margin:14px 28px 0}
  .card-buy{padding:22px 28px 26px}
  .prod-close .pbtn{max-width:none}
}`;

/* ── THE FIRST 90: the Training Camp roadmap ─────────────────────────────────────────────────────────────────
   A training field seen from above, drawn with CSS alone (no image, no script, nothing to download): yard lines, hash
   marks, a dashed route and one orange player marker. The storefront marker stays on Day 1 for every visitor: no
   countdown, no stored date and no progress of any kind belongs on a public page. Moving markers are for members, inside
   the products, in a later release.
   Reading order is the list order: phase, title, what it is, the checkpoint that closes it. Below 960px the field runs down
   the page (the route on the left, the words beside it); from 960px it runs across, one column a phase. The route leaves
   the last phase through an arrow: it is the start of something that goes on, not a programme that ends.
   Orange is for the marker only. #F97316 on --bg is 6.9 and #0B0E14 on #F97316 is 6.9 (WCAG 2.x). */
const CAMP_CSS = `
.camp{--marker:#F97316;--chalk:rgba(245,247,250,.62);--yard:rgba(245,247,250,.07);--hash:rgba(245,247,250,.16);margin:clamp(44px,7vw,80px) 0 0;padding:clamp(36px,6vw,64px) 0 clamp(36px,6vw,56px);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.team .camp h2{margin:0;font-size:clamp(30px,4.6vw,52px);max-width:20em}
.camp-open{max-width:62ch;margin-top:clamp(6px,1.4vw,12px)}
.camp-open p{margin:14px 0 0;font-size:clamp(17px,1.6vw,19px);line-height:1.65}
.camp-open p:first-child{margin:0;font-family:var(--display);font-weight:700;font-size:clamp(25px,3.4vw,38px);line-height:1.1;color:var(--fg);text-wrap:balance}
.camp-open p:last-child{font-weight:700}
.field{list-style:none;margin:clamp(28px,4vw,40px) 0 0;padding:0;position:relative;overflow:hidden;border:1px solid var(--line);border-radius:var(--r-card);
  background:linear-gradient(180deg,rgba(245,247,250,.2) 0 3px,transparent 3px),radial-gradient(90% 40% at 0 0,rgba(249,115,22,.10),transparent 70%),var(--surface)}
.field::before{content:"";position:absolute;inset:0;pointer-events:none;
  background:repeating-linear-gradient(180deg,var(--yard) 0 2px,transparent 2px 56px),repeating-linear-gradient(180deg,rgba(245,247,250,.02) 0 56px,transparent 56px 112px),repeating-linear-gradient(180deg,var(--hash) 0 1px,transparent 1px 14px) left/12px 100% no-repeat,repeating-linear-gradient(180deg,var(--hash) 0 1px,transparent 1px 14px) right/12px 100% no-repeat;
  -webkit-mask-image:linear-gradient(90deg,#000 0,#000 72px,rgba(0,0,0,.3) 84px,rgba(0,0,0,.3) calc(100% - 26px),#000 calc(100% - 14px));mask-image:linear-gradient(90deg,#000 0,#000 72px,rgba(0,0,0,.3) 84px,rgba(0,0,0,.3) calc(100% - 26px),#000 calc(100% - 14px))}
.stop{position:relative;z-index:1;padding:28px 18px 0 76px}
.stop::before{content:"";position:absolute;left:37px;top:0;bottom:0;border-left:3px dashed var(--chalk)}
.stop .days{margin:0;font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.16em;text-transform:uppercase;color:var(--fg-2)}
.stop h3{margin:6px 0 0;font-size:clamp(27px,3.2vw,34px);line-height:1.02}
.stop .what{margin:10px 0 0;font-size:16px;line-height:1.5;color:var(--fg-2);max-width:40ch}
.ck{position:relative;display:flex;align-items:center;min-height:62px;margin:0}
.ck::before{content:"";position:absolute;left:-50px;top:50%;width:22px;height:22px;margin-top:-11px;box-sizing:border-box;border:3px solid var(--chalk);border-radius:50%;background:var(--bg)}
.ck-w{display:inline}
.ck-t{font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.14em;text-transform:uppercase;color:var(--fg)}
.s1{padding-top:88px}
.s1::before{top:36px}
.mark{margin:0}
.mark-dot{position:absolute;left:26px;top:25px;width:22px;height:22px;border-radius:50%;background:var(--marker);border:3px solid #FFE1CC;box-sizing:border-box;box-shadow:0 0 0 6px rgba(249,115,22,.24),0 0 0 13px rgba(249,115,22,.10);animation:camp-ping 2.6s ease-out infinite}
.mark-t{position:absolute;left:76px;top:22px;display:inline-block;padding:7px 12px 6px;border-radius:999px;background:var(--marker);color:var(--bg);font-family:var(--display);font-weight:800;font-size:15px;line-height:1.1;letter-spacing:.08em;white-space:nowrap}
.s4{padding-bottom:78px}
.s4::after{content:"";position:absolute;left:30px;bottom:30px;width:14px;height:14px;border-right:3px solid var(--chalk);border-bottom:3px solid var(--chalk);transform:rotate(45deg)}
.s4 .days{color:var(--marker)}
@keyframes camp-ping{0%{box-shadow:0 0 0 6px rgba(249,115,22,.24),0 0 0 13px rgba(249,115,22,.10)}70%{box-shadow:0 0 0 9px rgba(249,115,22,.14),0 0 0 20px rgba(249,115,22,0)}100%{box-shadow:0 0 0 6px rgba(249,115,22,.24),0 0 0 13px rgba(249,115,22,0)}}
.camp-kicker{margin:clamp(34px,5vw,48px) 0 0;font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.16em;text-transform:uppercase;color:var(--fg-2)}
.camp-team{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:14px;grid-template-columns:minmax(0,1fr)}
.camp-team>li{--accent:var(--training);--accent-text:var(--training-text);display:flex;flex-direction:column;gap:4px;padding:16px 18px 6px;background:var(--surface);border:1px solid var(--line);border-top:4px solid var(--accent);border-radius:var(--r-card)}
.camp-team>li.mindset{--accent:var(--mindset);--accent-text:var(--mindset-text)}
.camp-team>li.both{--accent:var(--fg-2);--accent-text:var(--fg)}
.camp-team .ct-name{margin:0;font-family:var(--display);font-weight:800;font-size:clamp(22px,2.4vw,27px);line-height:1.1;text-transform:uppercase;color:var(--fg)}
.camp-team .ct-name span{color:var(--fg-2);font-weight:700}
.camp-team .ct-role{margin:0;font-size:17px;line-height:1.4;color:var(--fg)}
.camp-team .ct-save{margin:0;font-size:15px;line-height:1.4;color:var(--fg-2)}
.camp-team a{display:inline-flex;align-items:center;gap:8px;min-height:44px;margin-top:auto;align-self:flex-start;color:var(--accent-text);font-weight:700;text-decoration:none}
.camp-team a:hover{text-decoration:underline;text-underline-offset:4px}
.camp-evolve{max-width:62ch;margin:clamp(28px,4vw,40px) 0 0;padding:4px 0 4px clamp(18px,3vw,26px);border-left:4px solid var(--marker)}
.camp-evolve p{margin:10px 0 0;font-size:clamp(17px,1.6vw,19px);line-height:1.6;color:var(--fg-2)}
.camp-evolve p:first-child{margin:0;font-family:var(--display);font-weight:700;font-size:clamp(22px,2.6vw,28px);line-height:1.15;color:var(--fg)}
.camp-skip,.camp-explore{margin:clamp(6px,1.2vw,10px) 0 0}
.camp-skip a,.camp-explore a{display:inline-flex;align-items:center;gap:8px;min-height:44px;color:var(--fg-2);font-weight:600;text-decoration:underline;text-underline-offset:4px}
.camp-skip a:hover,.camp-explore a:hover{color:var(--fg)}
.camp-more{--marker:#F97316;--chalk:rgba(245,247,250,.62)}
.camp-more .camp-sub{margin:0;font-size:clamp(26px,3.4vw,36px);line-height:1.05;max-width:none}
.camp-intro{margin:12px 0 0;max-width:62ch;font-size:clamp(17px,1.6vw,19px);line-height:1.55;color:var(--fg)}
.camp-key{list-style:none;margin:18px 0 0;padding:0;display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}
.camp-key li{display:flex;align-items:baseline;gap:12px;font-size:15px;line-height:1.45;color:var(--fg-2)}
.camp-key .tag{flex:none;min-width:84px}
.phases{list-style:none;margin:22px 0 0;padding:0;display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
.phase{display:flex;flex-direction:column;padding:clamp(22px,3.4vw,30px);background:var(--surface);border:1px solid var(--line);border-top:3px solid var(--chalk);border-radius:var(--r-card)}
.p-days{margin:0;font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.16em;text-transform:uppercase;color:var(--fg-2)}
.ph4 .p-days{color:var(--marker)}
.phase h3{margin:6px 0 0;font-family:var(--display);font-weight:800;font-size:clamp(28px,3.2vw,34px);line-height:1.02;letter-spacing:.01em;text-transform:uppercase;color:var(--fg);text-wrap:balance}
.p-lead{margin:16px 0 0;font-size:17px;line-height:1.65;color:var(--fg)}
.p-signs{margin:24px 0 0;padding-top:20px;border-top:1px solid var(--line);font-family:var(--display);font-weight:700;font-size:15px;line-height:1.25;letter-spacing:.14em;text-transform:uppercase;color:var(--fg-2)}
.signs{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:14px}
.signs li{--tc:var(--fg-2);display:grid;gap:4px;padding:2px 0 2px 16px;border-left:3px solid var(--tc)}
.signs li.mind{--tc:var(--mindset-text)}
.signs li.body{--tc:var(--training-text)}
.signs li.both{--tc:var(--fg)}
.tag{display:inline-block;font-family:var(--display);font-weight:800;font-size:14px;line-height:1.2;letter-spacing:.14em;text-transform:uppercase;color:var(--tc,var(--fg))}
.camp-key .tag{color:var(--tc)}
.camp-key li:nth-child(1){--tc:var(--mindset-text)}
.camp-key li:nth-child(2){--tc:var(--training-text)}
.camp-key li:nth-child(3){--tc:var(--fg)}
.s-t{font-size:17px;line-height:1.5;color:var(--fg)}
.p-close{margin:auto 0 0;padding-top:24px;font-family:var(--display);font-weight:700;font-size:clamp(21px,2.3vw,25px);line-height:1.2;color:var(--fg);text-wrap:balance}
.ph4 .p-lead{margin-bottom:22px}
.p-run{display:none}
.camp-note{margin:clamp(20px,3vw,28px) 0 0;padding:18px 20px;border:1px solid var(--line);border-radius:var(--r-card);max-width:76ch}
.camp-note-h{margin:0;font-family:var(--display);font-weight:700;font-size:15px;line-height:1.2;letter-spacing:.14em;text-transform:uppercase;color:var(--fg-2)}
.camp-note p:last-child{margin:8px 0 0;font-size:16px;line-height:1.6;color:var(--fg-2)}
@media (min-width:600px){
  .signs li{grid-template-columns:96px minmax(0,1fr);gap:12px;align-items:baseline}
}
@media (min-width:860px){.camp-key{grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}.camp-key li{flex-direction:column;gap:4px}}
@media (min-width:1000px){.phases{grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
  .ph4 .p-close{margin:0;padding-top:0}
  .p-run{display:block;position:relative;flex:1 1 56px;min-height:56px;margin:24px 0 0 9px;align-self:flex-start;border-left:3px dashed var(--chalk)}
  .p-run::after{content:"";position:absolute;left:-10px;bottom:-2px;width:14px;height:14px;border-right:3px solid var(--chalk);border-bottom:3px solid var(--chalk);transform:rotate(45deg)}}
@media (min-width:860px){.camp-team.n2{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (min-width:1080px){.camp-team.n3{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (min-width:960px){
  .field{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));
    background:linear-gradient(90deg,rgba(245,247,250,.2) 0 3px,transparent 3px),radial-gradient(40% 90% at 0 0,rgba(249,115,22,.10),transparent 70%),var(--surface)}
  .field::before{background:repeating-linear-gradient(90deg,var(--yard) 0 2px,transparent 2px 12.5%),repeating-linear-gradient(90deg,rgba(245,247,250,.02) 0 12.5%,transparent 12.5% 25%),repeating-linear-gradient(90deg,var(--hash) 0 1px,transparent 1px 2.5%) top/100% 12px no-repeat,repeating-linear-gradient(90deg,var(--hash) 0 1px,transparent 1px 2.5%) bottom/100% 12px no-repeat;
    -webkit-mask-image:linear-gradient(180deg,#000 0,#000 112px,rgba(0,0,0,.3) 132px,rgba(0,0,0,.3) calc(100% - 22px),#000 calc(100% - 12px));mask-image:linear-gradient(180deg,#000 0,#000 112px,rgba(0,0,0,.3) 132px,rgba(0,0,0,.3) calc(100% - 22px),#000 calc(100% - 12px))}
  .stop{padding:100px 24px 34px}
  .stop::before{left:0;right:0;top:63px;bottom:auto;height:0;border-left:0;border-top:3px dashed var(--chalk)}
  .s1{padding-top:100px}
  .s1::before{left:39px;top:63px}
  .ck{position:absolute;z-index:2;top:63px;right:0;width:0;height:0;min-height:0;display:block}
  .ck::before{left:-11px;top:-11px;margin:0}
  .ck-t{position:absolute;bottom:21px;left:0;transform:translateX(-50%);white-space:nowrap}
  .ck-w{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  .mark-dot{left:28px;top:52px}
  .mark-t{left:22px;top:12px}
  .mark-t::after{content:"";position:absolute;left:20px;top:100%;border:7px solid transparent;border-top-color:var(--marker);border-bottom:0}
  .s4{padding-bottom:34px}
  .s4::after{left:auto;right:18px;bottom:auto;top:56px;width:15px;height:15px;border-bottom:0;border-top:3px solid var(--chalk);border-right:3px solid var(--chalk)}
}`;

/** The roadmap, the three offers' roles, and the word on updates. Its words are brand.trainingCamp. */
function checkCamp(camp) {
  for (const k of ['heading', 'opening', 'routeLabel', 'marker', 'skip', 'explore', 'phases', 'detailLabel', 'detailIntro', 'signsLabel', 'tags', 'key', 'note', 'teamLabel', 'team', 'evolve']) if (!camp[k]) throw new Error(`brand.trainingCamp.${k} is missing`);
  const last = camp.phases.length - 1;
  camp.phases.forEach((ph, i) => {
    for (const k of ['days', 'title', 'text', 'lead']) if (!ph[k]) throw new Error(`trainingCamp phase ${i + 1}: ${k} is missing`);
    if ((i < last) !== Boolean(ph.checkpoint)) throw new Error('trainingCamp: every phase but the last ends at a checkpoint, and the last one has none, so the route runs on');
    for (const sg of ph.signs || []) if (!sg.text || !camp.tags[sg.tag]) throw new Error(`trainingCamp phase ${i + 1}: every sign needs words and a known tag (${Object.keys(camp.tags).join(', ')})`);
  });
  for (const k of camp.key) if (!k.text || !camp.tags[k.tag]) throw new Error('trainingCamp: every key entry needs words and a known tag');
}

export function trainingCampHtml(camp, products, team) {
  checkCamp(camp);
  const link = (cls, href, words) => `<p class="${cls}"><a href="${href}"><span aria-hidden="true">↓</span> ${esc(words)}</a></p>`;
  const stops = camp.phases.map((ph, i) => `        <li class="stop s${i + 1}">
${i === 0 ? `          <p class="mark"><span class="mark-dot" aria-hidden="true"></span><span class="mark-t">${esc(camp.marker)}</span></p>\n` : ''}          <p class="days">${esc(ph.days)}</p>
          <h3>${esc(ph.title)}</h3>
          <p class="what">${esc(ph.text)}</p>${ph.checkpoint ? `\n          <p class="ck"><span class="ck-t"><span class="ck-w">Checkpoint · </span>${esc(ph.checkpoint)}</span></p>` : ''}
        </li>`).join('\n');
  const items = camp.team.filter((t) => !t.bundle || team).map((t) => {
    if (t.bundle) {
      return `          <li class="both">
            <p class="ct-name">${esc(team.title)} <span>${esc(team.price)}</span></p>
            <p class="ct-role">${esc(t.role)}</p>
            <p class="ct-save">You save ${esc(team.saving)} over buying them separately</p>
            <a href="#complete-team"><span aria-hidden="true">→</span> ${esc(team.decideLink)}</a>
          </li>`;
    }
    const p = products.find((x) => x.slug === t.product);
    if (!p) throw new Error(`trainingCamp: unknown product "${t.product}"`);
    return `          <li class="${escAttr(p.accent)}">
            <p class="ct-name">${esc(p.title)} <span>${esc(p.price)}</span></p>
            <p class="ct-role">${esc(t.role)}</p>
            <a href="#${escAttr(p.slug)}"><span aria-hidden="true">→</span> See ${esc(p.title)}</a>
          </li>`;
  });
  return `      <section class="camp" id="training-camp" aria-labelledby="camp-h">
        <h2 id="camp-h">${esc(camp.heading)}</h2>
        ${link('camp-skip', '#team-h', camp.skip)}
        <div class="camp-open">
${paras(camp.opening, '          ')}
        </div>
        <ol class="field" aria-label="${escAttr(camp.routeLabel)}">
${stops}
        </ol>
        ${link('camp-explore', '#camp-detail-h', camp.explore)}
        <p class="camp-kicker" id="camp-team-h">${esc(camp.teamLabel)}</p>
        <ul class="camp-team n${items.length}" aria-labelledby="camp-team-h">
${items.join('\n')}
        </ul>
        <div class="camp-evolve">
${paras(camp.evolve, '          ')}
        </div>
      </section>
`;
}

/** The detailed phases. They sit after the offers, so the roadmap above stays short and the purchase buttons stay within reach. */
export function trainingCampDetailHtml(camp, team) {
  checkCamp(camp);
  const last = camp.phases.length - 1;
  const tag = (t) => `<span class="tag ${escAttr(t)}">${esc(camp.tags[t])}</span>`;
  const cards = camp.phases.map((ph, i) => `          <li class="phase ph${i + 1}">
            <p class="p-days">${esc(ph.days)}</p>
            <h3>${esc(ph.title)}</h3>
            <p class="p-lead">${esc(ph.lead)}</p>${ph.signs ? `
            <p class="p-signs" id="signs-${i + 1}">${esc(camp.signsLabel)}</p>
            <ul class="signs" aria-labelledby="signs-${i + 1}">
${ph.signs.map((sg) => `              <li class="${escAttr(sg.tag)}">${tag(sg.tag)}<span class="s-t">${esc(sg.text)}</span></li>`).join('\n')}
            </ul>` : ''}${ph.close ? `\n            <p class="p-close">${esc(ph.close)}</p>` : ''}${i === last ? '\n            <span class="p-run" aria-hidden="true"></span>' : ''}
          </li>`).join('\n');
  const key = camp.key.map((k) => `            <li>${tag(k.tag)}<span>${esc(team || !k.textOff ? k.text : k.textOff)}</span></li>`).join('\n');
  return `
  <section class="sec camp-more" id="training-camp-detail" aria-labelledby="camp-detail-h">
    <div class="wrap">
      <h2 class="camp-sub" id="camp-detail-h">${esc(camp.detailLabel)}</h2>
      <p class="camp-intro">${esc(camp.detailIntro)}</p>
      <ul class="camp-key" aria-label="What the tags mean">
${key}
      </ul>
      <ol class="phases" aria-labelledby="camp-detail-h">
${cards}
      </ol>
      <div class="camp-note">
        <p class="camp-note-h">${esc(camp.note.label)}</p>
        <p>${esc(camp.note.text)}</p>
      </div>
    </div>
  </section>`;
}

/* ── both products together ──────────────────────────────────────────────────────────────────────────────────────
   Off by default. With completeTeam.enabled anything but true, bundleOf returns null, every use below adds nothing, and
   the storefront is byte for byte what it is without the block (tests/storefront.test.js holds that). */
const dollars = (s) => {
  const m = /^\$(\d+)$/.exec(s);
  if (!m) throw new Error(`"${s}" is not a whole-dollar price`);
  return Number(m[1]);
};
const REQUIRED_TEAM = ['title', 'price', 'label', 'tagline', 'blurb', 'includes', 'terms', 'cta', 'steps', 'decideLink', 'meta'];

/** The offer with its two products and its arithmetic, or null while it is off. */
export function bundleOf(data) {
  const team = data.completeTeam;
  if (!team || team.enabled !== true) return null;
  for (const k of REQUIRED_TEAM) if (!team[k]) throw new Error(`completeTeam.${k} is missing`);
  const includes = team.includes.map((i) => {
    const product = data.products.find((p) => p.slug === i.product);
    if (!product) throw new Error(`completeTeam: unknown product "${i.product}"`);
    return { ...i, product };
  });
  const separately = includes.reduce((sum, i) => sum + dollars(i.product.price), 0);
  const saving = separately - dollars(team.price);
  if (saving <= 0) throw new Error('completeTeam: the price saves nothing over buying the products separately');
  return { ...team, includes, separately: `$${separately}`, saving: `$${saving}` };
}

const TEAM_CSS = `
.bundle{overflow:hidden;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card)}
.bundle::before{content:"";display:block;height:4px;background:linear-gradient(90deg,var(--mindset) 50%,var(--training) 50%)}
.bundle .card-label{color:var(--fg-2)}
.bundle h2{font-size:clamp(32px,4.4vw,48px)}
.bundle .card-blurb{margin:12px 0 0}
.bundle-head,.bundle-buy{padding:22px 20px}
.bundle-in{list-style:none;margin:18px 0 0;padding:0;display:grid;gap:12px}
.bundle-in li{--accent:var(--training);display:grid;gap:4px;padding:12px 14px;background:var(--bg);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:var(--r-btn)}
.bundle-in li.mindset{--accent:var(--mindset)}
.bundle-in b{font-family:var(--display);font-weight:800;font-size:22px;line-height:1.1;text-transform:uppercase}
.bundle-in span{font-size:16px;line-height:1.45;color:var(--fg-2)}
.bundle-buy{display:grid;gap:14px;align-content:start;border-top:1px solid var(--line)}
.bundle-price{margin:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px}
.bundle-price s{font-family:var(--display);font-weight:700;font-size:22px;line-height:1;color:var(--fg-2)}
.bundle-price b{font-family:var(--display);font-weight:800;font-size:52px;line-height:1;color:var(--fg)}
.bundle-price span{font-size:16px;font-weight:700;color:var(--fg)}
.bundle-note{margin:0;font-size:15px;line-height:1.45;color:var(--fg-2)}
.bundle .pbtn{background:linear-gradient(90deg,var(--mindset),var(--training))}
.bundle .pbtn:hover{background:linear-gradient(90deg,var(--mindset-hover),var(--training-hover))}
.bundle-steps{margin:4px 0 0;padding-left:22px;display:grid;gap:8px;font-size:16px;line-height:1.4;color:var(--fg-2)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (min-width:560px){.bundle-head,.bundle-buy{padding:26px}}
@media (min-width:860px){.bundle-cols{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)}.bundle-buy{margin:26px 0;padding:0 26px;border-top:0;border-left:1px solid var(--line)}}`;

/** The offer itself, the same card on the storefront and on /team/. `buy` is the button, and whatever it needs. */
function bundleHtml(team, { heading, buy }) {
  const singles = team.includes.map((i) => `${i.product.title} ${i.product.price}`).join(', ');
  return `      <div class="bundle">
        <div class="bundle-cols">
          <div class="bundle-head">
            <p class="card-label">${esc(team.label)}</p>
            <${heading} id="team-offer-h">${esc(team.title)}</${heading}>
            <p class="card-tag">${esc(team.tagline)}</p>
            <p class="card-blurb">${esc(team.blurb)}</p>
            <ul class="bundle-in">
${team.includes.map((i) => `              <li class="${escAttr(i.product.accent)}"><b>${esc(i.product.title)}</b><span>${esc(i.text)}</span></li>`).join('\n')}
            </ul>
          </div>
          <div class="bundle-buy">
            <p class="bundle-price"><s><span class="sr">Bought separately: </span>${esc(team.separately)}</s> <b>${esc(team.price)}</b> <span>You save ${esc(team.saving)} over buying them separately</span></p>
            <p class="bundle-note">${esc(team.terms)}</p>
${buy}
            <p class="bundle-note">${esc(ACCESS_NOTE)}</p>
            <ol class="bundle-steps" aria-label="How it unlocks">
${team.steps.map((s) => `              <li>${esc(s)}</li>`).join('\n')}
            </ol>
            <p class="bundle-note">Already have one of them? You can add the other on its own: ${esc(singles)}.</p>
          </div>
        </div>
      </div>`;
}

const teamOfferHtml = (team) => `
  <section class="sec" id="complete-team" aria-labelledby="team-offer-h">
    <div class="wrap">
${bundleHtml(team, { heading: 'h2', buy: `            <a class="pbtn" href="/team/">${esc(team.cta)}, ${esc(team.price)}</a>` })}
    </div>
  </section>`;

/* THE CHECKOUT SCRIPT IS /blueprint/'s OWN, with its endpoint and its button text changed. It carries the publishable key,
   the rule that Stripe is contacted on a click and never on page load, and what happens when checkout fails; a second copy
   would drift from it. Each replacement must match exactly once or the build stops. */
export function teamCheckoutScript(blueprintPage, team) {
  const block = [...blueprintPage.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.includes('initEmbeddedCheckout'));
  if (block.length !== 1) throw new Error('blueprint/index.html: expected exactly one checkout script');
  let out = block[0].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*\n+/g, '\n').trim();
  for (const [from, to] of [
    ["fetch('/api/create-checkout-session'", "fetch('/api/create-team-checkout-session'"],
    ["var PRICE_LABEL = '$99';", `var PRICE_LABEL = '${team.price}';`],
    ["var BUY_TEXT = 'Start The Blueprint, ' + PRICE_LABEL;", `var BUY_TEXT = '${team.cta}, ' + PRICE_LABEL;`],
    /* THE BUSY STATE: set in the click handler itself, ahead of the request and of Stripe's script, so the page answers the
       press in the same frame. A status line (announced to screen readers) sits beside the button, where the eye already is. */
    ["var errEl = document.getElementById('checkout-error');", "var errEl = document.getElementById('checkout-error');\n    var busyEl = document.getElementById('checkout-loading');"],
    ["        onsite.textContent = 'Opening\\u2026';", "        onsite.textContent = 'Opening\\u2026';\n        if (errEl) errEl.hidden = true;\n        if (busyEl) busyEl.hidden = false;"],
    ["        if (mount) mount.hidden = true;\n    }", "        if (mount) mount.hidden = true;\n        if (busyEl) busyEl.hidden = true;\n    }"],
    ["                    onsite.hidden = true;\n                    mount.hidden = false;", "                    if (busyEl) busyEl.hidden = true;\n                    onsite.hidden = true;\n                    mount.hidden = false;"],
  ]) {
    if (out.split(from).length !== 2) throw new Error(`blueprint/index.html: the checkout script no longer has exactly one ${from}`);
    out = out.replace(from, () => to);
  }
  return `<script>\n${out}\n</script>`;
}

/** /team/: the offer with its checkout. Built only while the offer is on. */
export function renderTeamPage(data, blueprintPage) {
  const team = bundleOf(data);
  const contact = (subject) => `<a href="mailto:${escAttr(data.brand.contactEmail)}?subject=${encodeURIComponent(subject)}">${esc(data.brand.contactEmail)}</a>`;
  /* The ids are the ones the checkout script looks for. */
  const buy = `            <button class="pbtn" id="buy-onsite" type="button" hidden></button>
            <p class="bundle-note" id="buy-note-onsite" hidden>Pay here with Apple&nbsp;Pay, Google&nbsp;Pay or a card. Card charges generally appear as COACH TEE on statements; banks may format the name differently.</p>
            <noscript><p class="bundle-note">Checkout needs JavaScript. If you would rather not enable it, email ${contact(team.title)} and a real person will set you up.</p></noscript>
            <p class="bundle-note" id="checkout-loading" role="status" hidden>Opening your secure checkout&hellip;</p>
            <p class="bundle-note" id="checkout-error" role="alert" hidden>Checkout could not start, and you have not been charged. <strong id="checkout-diagnostic"></strong> Try again, or email ${contact(`${team.title} checkout`)} and a real person will take your order by hand. Include the message above if there is one.</p>`;
  const body = `${headerHtml(data)}
<main>
  <section class="sec" id="get" aria-labelledby="team-offer-h">
    <div class="wrap">
${bundleHtml(team, { heading: 'h1', buy })}
      <div id="checkout-mount" hidden></div>
    </div>
  </section>
</main>
${footerHtml(data)}
${teamCheckoutScript(blueprintPage, team)}`;
  return pageShell({
    meta: head({ ...team.meta, canonical: `${ORIGIN}/team/`, image: '/img/og-store.jpg' }),
    extraHead: FONT_PRELOADS,
    css: `${FONT_FACES}\n${TOKENS}\n${PAGE_CSS}${TEAM_CSS}
.bundle h1{font-size:clamp(32px,4.4vw,48px)}
button.pbtn{width:100%;border:0;font-family:inherit;cursor:pointer}
button.pbtn:disabled{cursor:default;opacity:.7}
button:focus-visible{outline:2px solid var(--fg);outline-offset:3px}
[hidden]{display:none!important}
#checkout-mount{min-height:320px;margin-top:24px}
#checkout-loading{display:flex;align-items:center;gap:10px;color:var(--fg)}
#checkout-loading::before{content:"";flex:none;width:16px;height:16px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:ck-spin .8s linear infinite}
@keyframes ck-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){#checkout-loading::before{animation:none;border-right-color:currentColor;opacity:.55}}
${sharedCssBlock()}`,
    body,
  });
}

function pageShell({ meta, css, body, extraHead = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
${meta}
${extraHead}
<style>
${css}
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

const sharedCssBlock = () => `${REVIEW_CSS_MARK[0]}\n${SHARED_CSS}\n${REVIEW_CSS_MARK[1]}`;

/** Approved copy may mark **bold**; everything else is escaped text. */
export const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const paras = (list, indent) => list.map((s) => `${indent}<p>${inline(s)}</p>`).join('\n');

/** Below 960px the columns stack, so the second product starts far down a phone: this goes straight to either one. */
function productNavHtml(products) {
  return `      <nav class="pnav" aria-label="Go to a product">
${products.map((p) => `        <a class="${escAttr(p.accent)}" href="#${escAttr(p.slug)}"><span>${esc(p.number)} · ${esc(p.role)}</span><b>${esc(p.title)}</b></a>`).join('\n')}
      </nav>`;
}

/** One product, complete in one column: its compact card, its full narrative, its screenshots, its price and button. */
function productHtml(p) {
  const href = productHref(p);
  const slug = escAttr(p.slug);
  const button = `<a class="pbtn" href="${escAttr(href)}" aria-label="${escAttr(`${p.cta}: ${p.title}`)}">${esc(p.cta)}</a>`;
  const media = p.media.map((m) => `            <div class="device"><img src="${escAttr(m.src)}" width="${m.width}" height="${m.height}" alt="${escAttr(m.alt)}" loading="lazy" decoding="async"></div>`).join('\n');
  return `        <article class="prod ${escAttr(p.accent)}" id="${slug}" aria-labelledby="p-${slug}">
          <div class="card">
            <div class="card-head">
              <p class="card-label">${esc(p.number)} · ${esc(p.role)}</p>
              <h3 id="p-${slug}">${esc(p.title)}</h3>
              <p class="card-tag">${esc(p.tagline)}</p>
            </div>
            <p class="card-blurb">${esc(p.blurb)}</p>
            <div class="card-buy">
              <p class="price"><b>${esc(p.price)}</b><span class="price-lines">${p.priceLines.map((l) => `<span>${esc(l)}</span>`).join(' ')}</span></p>
              ${button}
              <p class="access-note">${esc(ACCESS_NOTE)}</p>
            </div>
          </div>
          <div class="prod-body">
            <div class="prod-text prose">
${paras(p.narrative, '              ')}
            </div>
            <div class="prod-media">
${media}
            </div>
            <div class="prod-close">
${paras(p.closingLines, '              ')}
              <p class="prod-price"><b>${esc(p.price)}</b>${esc(p.priceTerms)}</p>
              ${button}
              <p class="access-note">${esc(ACCESS_NOTE)}</p>
            </div>
          </div>
        </article>`;
}

function decideHtml(brand, products, team) {
  const bySlug = Object.fromEntries(products.map((p) => [p.slug, p]));
  const groups = brand.decide.map((g) => {
    const p = g.product ? bySlug[g.product] : null;
    if (g.product && !p) throw new Error(`decide: unknown product "${g.product}"`);
    const link = p ? `\n          <a href="${escAttr(productHref(p))}"><span aria-hidden="true">→</span> ${esc(p.cta)}</a>`
      : team ? `\n          <a href="#complete-team"><span aria-hidden="true">→</span> ${esc(team.decideLink)}</a>` : '';
    return `        <li class="${p ? escAttr(p.accent) : 'both'}">
          <h3>${esc(g.title)}</h3>
          <ul>
${g.items.map((s) => `            <li>${inline(s)}</li>`).join('\n')}
          </ul>${link}
        </li>`;
  }).join('\n');
  return `  <section class="sec" id="which" aria-labelledby="which-h">
    <div class="wrap">
      <h2 id="which-h">${esc(brand.decideHeading)}</h2>
      <ul class="decide">
${groups}
      </ul>
    </div>
  </section>`;
}

const REQUIRED_BRAND = ['meta', 'eyebrow', 'heading', 'intro', 'jump', 'priceNote', 'opening', 'storyHeading', 'story', 'questions', 'bridge', 'letter', 'pullQuote', 'signature',
  'teamLead', 'trainingCamp', 'teamHeading', 'decideHeading', 'decide', 'closingHeading', 'closing', 'referencesNote', 'contactEmail'];
const REQUIRED_PRODUCT = ['role', 'tagline', 'blurb', 'price', 'cta', 'narrative', 'closingLines', 'priceTerms', 'media'];

export function renderStorefront(data) {
  const { brand, products } = data;
  for (const k of REQUIRED_BRAND) if (brand[k] === undefined || brand[k] === '') throw new Error(`brand.${k} is missing`);
  for (const p of products) {
    if (!['offsite', 'hand'].includes(p.kind)) throw new Error(`${p.slug}: kind must be "offsite" or "hand"`);
    if (p.kind === 'offsite' && !/^https:\/\//.test(p.url || '')) throw new Error(`${p.slug}: an offsite product needs an https url`);
    if (!Array.isArray(p.priceLines) || !p.priceLines.length) throw new Error(`${p.slug}: priceLines must list the lines beside the price, each shown on its own line`);
    for (const k of REQUIRED_PRODUCT) if (p[k] === undefined || p[k] === '') throw new Error(`${p.slug}: ${k} is missing`);
  }
  const team = bundleOf(data);
  const priceNote = team ? brand.priceNote.replace(' · One-time', ` · Both together ${team.price} · One-time`) : brand.priceNote;
  const canonical = `${ORIGIN}/`;
  const meta = head({ ...brand.meta, canonical, image: '/img/og-store.jpg' });
  const body = `${HEADER_MARK[0]}\n${headerHtml(data)}\n${HEADER_MARK[1]}
<main>
  <section class="hero wrap" aria-labelledby="hero-h">
    <div class="paths" aria-hidden="true"><i></i><i></i></div>
    <p class="eyebrow">${esc(brand.eyebrow)}</p>
    <h1 id="hero-h">${esc(brand.heading)}</h1>
    <p class="lede">${esc(brand.intro)}</p>
    <a class="jump" href="#team">${esc(brand.jump)} <span aria-hidden="true">↓</span></a>
    <p class="price-note">${esc(priceNote)}</p>
  </section>
  <section class="sec" id="story" aria-labelledby="story-h">
    <div class="wrap">
      <div class="prose opening">
${paras(brand.opening, '        ')}
      </div>
      <h2 id="story-h">${esc(brand.storyHeading)}</h2>
      <div class="prose">
${paras(brand.story, '        ')}
      </div>
      <div class="prose questions">
${paras(brand.questions, '        ')}
      </div>
      <div class="prose">
${paras([brand.bridge], '        ')}
      </div>
      <div class="letter" role="group" aria-label="Coach Tee's story">
${paras(brand.letter, '        ')}
      </div>
    </div>
  </section>
  <section class="pull" id="identity" aria-label="The Bedroom Athlete philosophy">
    <div class="wrap">
      <figure>
        <blockquote><p>${esc(brand.pullQuote)}</p></blockquote>
        <figcaption>${esc(brand.signature)}</figcaption>
      </figure>
    </div>
  </section>
  <section class="sec team" id="team" aria-labelledby="team-h">
    <div class="wrap">
      <div class="prose">
${paras(brand.teamLead, '        ')}
      </div>
${trainingCampHtml(brand.trainingCamp, products, team)}      <h2 id="team-h">${esc(brand.teamHeading)}</h2>
${productNavHtml(products)}
      <div class="cols">
${products.map(productHtml).join('\n')}
      </div>
    </div>
  </section>${team ? teamOfferHtml(team) : ''}${trainingCampDetailHtml(brand.trainingCamp, team)}
${decideHtml(brand, products, team)}
  <section class="closing" aria-labelledby="closing-h">
    <div class="wrap">
      <h2 id="closing-h">${esc(brand.closingHeading)}</h2>
${paras(brand.closing, '      ')}
      <p class="sig">${esc(brand.signature)}</p>
    </div>
  </section>
</main>
${footerHtml(data)}`;
  return pageShell({
    meta,
    extraHead: `${forwarderBlock()}\n${GET_REDIRECT}\n${FONT_PRELOADS}`,
    css: `${FONT_FACES}\n${TOKENS}\n${PAGE_CSS}${CAMP_CSS}${team ? TEAM_CSS : ''}\n${sharedCssBlock()}`,
    body,
  });
}

/** Replace the text between two markers (inclusive of nothing: markers stay). */
export function replaceBetween(src, [a, b], inner, where) {
  const i = src.indexOf(a), j = src.indexOf(b);
  if (i < 0 || j < 0 || j < i) throw new Error(`${where}: markers ${a} ... ${b} not found`);
  return src.slice(0, i + a.length) + inner + src.slice(j);
}

export function applyToBlueprintPage(src, data, reviews) {
  const brand = data.brand;
  const bp = data.products.find((p) => p.slug === 'blueprint');
  let out = src;
  out = replaceBetween(out, REVIEW_CSS_MARK, `\n${SHARED_CSS}\n`, 'blueprint css');
  out = replaceBetween(out, HEADER_MARK, `\n${headerHtml(data, { buy: true })}\n`, 'blueprint header');
  out = replaceBetween(out, REVIEWS_MARK, `\n${reviewsHtml(bp, reviews, brand)}\n`, 'blueprint reviews');
  out = replaceBetween(out, FOOTLINKS_MARK, footLinksHtml(data), 'blueprint footer links');
  return out;
}

const TEAM_PAGE = 'team/index.html';

export function buildAll(data = JSON.parse(readFileSync(path.join(ROOT, 'tools/storefront/products.json'), 'utf8'))) {
  const reviews = JSON.parse(readFileSync(path.join(ROOT, 'tools/storefront/reviews.json'), 'utf8'));
  validateReviews(reviews, data.products);
  const files = new Map();
  files.set('index.html', renderStorefront(data));
  files.set('blueprint/index.html', applyToBlueprintPage(readFileSync(path.join(ROOT, 'blueprint/index.html'), 'utf8'), data, reviews));
  if (bundleOf(data)) files.set(TEAM_PAGE, renderTeamPage(data, files.get('blueprint/index.html')));
  return { files, data, reviews };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const check = process.argv.includes('--check');
  const { files } = buildAll();
  let drift = 0;
  for (const [rel, text] of files) {
    const abs = path.join(ROOT, rel);
    let cur = null; try { cur = readFileSync(abs, 'utf8'); } catch { /* new */ }
    if (cur === text) continue;
    drift++;
    if (check) console.log(`DRIFT ${rel}`);
    else { mkdirSync(path.dirname(abs), { recursive: true }); writeFileSync(abs, text); console.log(`wrote ${rel}`); }
  }
  /* Switching the offer off takes its page with it: a leftover /team/ would still be served. */
  if (!files.has(TEAM_PAGE) && existsSync(path.join(ROOT, TEAM_PAGE))) {
    drift++;
    if (check) console.log(`DRIFT ${TEAM_PAGE} (the offer is off)`);
    else { rmSync(path.join(ROOT, 'team'), { recursive: true }); console.log(`removed ${TEAM_PAGE}`); }
  }
  if (check && drift) process.exit(1);
  if (!drift) console.log('storefront is up to date');
}
