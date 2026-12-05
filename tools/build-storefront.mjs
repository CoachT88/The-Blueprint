#!/usr/bin/env node
/**
 * Builds the storefront from one data file.
 *
 *   node tools/build-storefront.mjs           write the pages
 *   node tools/build-storefront.mjs --check   report drift, write nothing
 *
 * Source of truth:   tools/storefront/products.json   the catalogue
 *                    tools/storefront/reviews.json    reviews approved for publication
 * Written:           index.html                       the storefront
 *                    <slug>/index.html                one page per product with kind "external" (Ko-fi etc.)
 *                    blueprint/index.html             only the marked blocks: header, footer, review styles, reviews
 *
 * WHY GENERATED. Every page here is self-contained (one inline <style>, no external stylesheet, no font CDN, no script
 * to render it), because a man reading about sexual health should not have his visit announced to anybody's CDN, and
 * the Worker serves the repository root as static files with no build step. So the build runs on a developer machine,
 * the output is committed, and tests/storefront.test.js fails when the committed pages and this data disagree.
 *
 * Adding a product: add an object to products.json, add its URL to sitemap.xml, run this, run the tests.
 *   kind "external"  a page here, with a buy button to `buyUrl` (e.g. a Ko-fi item). Checkout and delivery stay where they are.
 *   launch {origin, live} (external only)  the product page carries two calls to action: a primary "Unlock <title>" and a
 *                    secondary "Read Principle 1 Free", pointing at the product's own production site (`origin`): the title screen for the free read, `/#unlock` (its purchase screen) for Unlock. While `live` is
 *                    false they render as inert buttons with no link, so no visitor is sent anywhere. Set `live` to true, in a
 *                    reviewed change, only after the production site has been verified. `origin` may never be a workers.dev (sandbox) host.
 *   kind "hand"      a page written by hand at /<slug>/ (The Blueprint). The card links to it.
 *
 * REVIEWS. Customers write to the contact address from the product page (a pre-filled email). Nothing is collected by
 * a server. Coach Tee reads each one and, only with the sender's permission, adds it to reviews.json. A review is never
 * labelled a verified purchase here because nothing here verifies one.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ORIGIN = 'https://theblueprint.site';
/** An average is not shown until there are enough reviews for it to mean something. */
export const AGGREGATE_MIN = 5;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escAttr = esc;

/* ── design tokens: FILM ROOM / CHALKBOARD ─────────────────────────────────────────────────────────────────────
   Matte slate board, off-white chalk, muted slate-grey secondary text and a single chalk-orange accent.
   The custom-property NAMES are the ones the shared header, footer and review styles (SHARED_CSS, also pasted into the
   Blueprint sales page, which defines its own values) already read, so --blue is the accent here and --bone is the chalk.
   Contrast (WCAG): chalk on slate 16.1, muted on slate 7.1, orange text on slate 5.7, slate text on an orange button 5.7.
   A button therefore carries SLATE text; chalk on orange is 2.8 and would fail. */
export const TOKENS = `:root{
  --ink:#121413;--slab:#171a18;--slab-2:#1d211f;--edge:rgba(242,239,233,.22);--bone:#F2EFE9;--text:#F2EFE9;--muted:#A3A098;
  --blue:#E86A24;--blue-lit:#F08A4B;--amber:#E86A24;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --display:"Barlow Condensed","Arial Narrow","Roboto Condensed","Helvetica Neue Condensed",Impact,sans-serif;
  --pad:clamp(20px,5vw,40px);--wide:1060px;
}`;

/* Header, footer and review styles. Written to be pasted inside any page's single <style>. */
export const SHARED_CSS = `.st{border-bottom:1px solid var(--edge);background:var(--ink)}
.st-in{max-width:var(--wide);margin:0 auto;padding:12px var(--pad);display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.st-brand{display:flex;align-items:center;gap:10px;color:var(--bone);font-weight:900;font-style:italic;letter-spacing:-.01em;text-decoration:none;font-size:19px}
.st-mark{display:grid;place-items:center;width:32px;height:32px;border-radius:9px;background:var(--blue);color:var(--bone);font-size:14px;font-style:italic}
.st-links{display:flex;align-items:center;gap:6px 18px;flex-wrap:wrap;font-size:15px}
.st-links a{color:var(--muted);text-decoration:none;min-height:44px;display:inline-flex;align-items:center}
.st-links a:hover{color:var(--bone)}
.st-links a.st-buy{background:var(--blue);color:var(--bone);font-weight:700;padding:0 18px;border-radius:10px}
.st-links a.st-buy:hover{background:var(--blue-lit);color:var(--ink)}
.st-foot{border-top:1px solid var(--edge);margin-top:56px;padding:30px 0 44px;font-size:14px;color:var(--muted)}
.st-foot-in{max-width:var(--wide);margin:0 auto;padding:0 var(--pad)}
.st-foot nav{display:flex;flex-wrap:wrap;gap:4px 20px;margin:0 0 14px}
.st-foot a{color:var(--text)}
.st-foot p{margin:0 0 10px;max-width:70ch}
.rv{max-width:var(--wide);margin:0 auto;padding:0 var(--pad)}
.rv h2{font-size:clamp(24px,4vw,32px);color:var(--bone);margin:0 0 6px;letter-spacing:-.02em}
.rv-sub{color:var(--muted);font-size:15px;margin:0 0 18px;max-width:70ch}
.rv-list{list-style:none;margin:0 0 14px;padding:0;display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.rv-item{background:var(--slab);border:1px solid var(--edge);border-radius:14px;padding:18px}
.rv-stars{color:var(--amber);letter-spacing:2px;font-size:18px}
.rv-text{margin:8px 0 10px;color:var(--text);white-space:pre-line}
.rv-by{margin:0;font-size:14px;color:var(--muted)}
.rv-invite{margin:0;font-size:15px;color:var(--muted)}
.rv-invite a{color:var(--blue-lit)}`;

const REVIEW_CSS_MARK = ['/* STORE-SHARED-CSS:START */', '/* STORE-SHARED-CSS:END */'];
const HEADER_MARK = ['<!-- STORE-HEADER:START -->', '<!-- STORE-HEADER:END -->'];
const REVIEWS_MARK = ['<!-- STORE-REVIEWS:START -->', '<!-- STORE-REVIEWS:END -->'];
const FOOTLINKS_MARK = ['<!-- STORE-FOOTLINKS:START -->', '<!-- STORE-FOOTLINKS:END -->'];

export const FOOT_LINKS = [
  ['/', 'All products'], ['/faq/', 'FAQ and privacy'], ['/safety/', 'Safety'], ['/support/', 'Support'], ['/app/', 'Blueprint member sign in'],
];

export function headerHtml({ buy = false } = {}) {
  return `<header class="st">
  <div class="st-in">
    <a class="st-brand" href="/"><span class="st-mark" aria-hidden="true">CT</span><span>Coach&nbsp;Tee</span></a>
    <nav class="st-links" aria-label="Store">
      <a href="/">All products</a>
      <a href="/app/">Blueprint member sign in</a>${buy ? '\n      <a class="st-buy" href="#get">Get The Blueprint, $99</a>' : ''}
    </nav>
  </div>
</header>`;
}

export function footLinksHtml() {
  return `<nav aria-label="Store pages">
      ${FOOT_LINKS.map(([h, t]) => `<a href="${h}">${t}</a>`).join('\n      ')}
    </nav>`;
}

export function footerHtml(brand) {
  return `<footer class="st-foot">
  <div class="st-foot-in">
    ${FOOTLINKS_MARK[0]}${footLinksHtml()}${FOOTLINKS_MARK[1]}
    <p><b>Education and training, not medical care.</b> Nothing here diagnoses, treats or cures anything, and no product promises a particular result. If something hurts, stop. Read <a href="/safety/">Safety</a> before you start.</p>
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

export function validateReviews(reviews, products) {
  const slugs = new Set(products.map((p) => p.slug));
  reviews.forEach((r, i) => {
    const at = `reviews.json[${i}]`;
    if (!slugs.has(r.product)) throw new Error(`${at}: unknown product "${r.product}"`);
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

/* ── pages ──────────────────────────────────────────────────────────────────────────────────────────────────── */
function head({ title, description, canonical, image }) {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="description" content="${escAttr(description)}">
<meta name="theme-color" content="#020617">
<meta property="og:title" content="${escAttr(title)}">
<meta property="og:description" content="${escAttr(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Coach Tee">
<meta property="og:url" content="${canonical}">${image ? `\n<meta property="og:image" content="${ORIGIN}${image}">` : ''}
<meta name="twitter:card" content="summary${image ? '_large_image' : ''}">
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

/* Self-hosted condensed display face (SIL OFL, fonts/LICENSE-OFL.txt): the page makes no third-party request. */
const FONT_FACES = `@font-face{font-family:"Barlow Condensed";font-style:normal;font-weight:700;font-display:swap;src:url(/fonts/barlow-condensed-latin-700-normal.woff2) format("woff2")}
@font-face{font-family:"Barlow Condensed";font-style:normal;font-weight:800;font-display:swap;src:url(/fonts/barlow-condensed-latin-800-normal.woff2) format("woff2")}`;

const PAGE_CSS = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
body{margin:0;background:var(--ink);background-image:radial-gradient(rgba(242,239,233,.05) 1px,transparent 1.2px);background-size:4px 4px;color:var(--text);font-family:var(--sans);font-size:17px;line-height:1.6;-webkit-font-smoothing:antialiased}
img{max-width:100%;height:auto;display:block}
a{color:var(--blue-lit)}
a:focus-visible,button:focus-visible{outline:3px solid var(--blue-lit);outline-offset:3px}
h1,h2,h3{font-family:var(--display);color:var(--bone);font-weight:800;text-transform:uppercase;letter-spacing:-.01em;line-height:.96;margin:0}
.wrap{max-width:var(--wide);margin:0 auto;padding:0 var(--pad)}
.rule{position:relative;border-top:1px dashed var(--edge)}
.rule:before{content:"";position:absolute;left:0;top:-3px;width:72px;border-top:4px solid var(--blue)}
.intro{padding-top:clamp(34px,7vw,68px);padding-bottom:clamp(22px,4vw,38px)}
.intro h1{font-size:clamp(44px,10vw,96px);margin-top:clamp(18px,3vw,28px)}
.intro p{margin:20px 0 0;max-width:56ch;font-size:clamp(18px,2.3vw,21px);color:var(--text)}
.grid{list-style:none;margin:0;padding:0;display:grid;gap:22px;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));align-items:stretch}
.grid>li{display:flex}
.card{background:var(--slab);border:1px solid var(--edge);border-radius:2px;overflow:hidden;display:flex;flex-direction:column;width:100%}
.card[data-frame=play]{border-top:4px solid var(--blue)}
.card[data-frame=tape]{border-top:4px solid var(--bone)}
.card-art{display:block;background:var(--slab-2);aspect-ratio:4/3;overflow:hidden;border-bottom:1px solid var(--edge)}
.card-art img{width:100%;height:100%;object-fit:cover}
.card-body{padding:20px 20px 22px;display:flex;flex-direction:column;gap:12px;flex:1}
.card h2{font-size:clamp(30px,4vw,38px)}
.card h2 a{color:var(--bone);text-decoration:none}
.card h2 a:hover{text-decoration:underline;text-decoration-color:var(--blue);text-underline-offset:5px}
.card p{margin:0;color:var(--text);font-size:16px}
.card-foot{margin-top:auto;display:grid;gap:10px;padding-top:16px;border-top:1px dashed var(--edge)}
.status{margin:0;color:var(--blue);font-family:var(--display);font-weight:700;text-transform:uppercase;letter-spacing:.08em;font-size:15px}
.price{color:var(--bone);font-family:var(--display);font-weight:800;font-size:34px;line-height:1}
.price small{display:block;margin-top:6px;color:var(--muted);font-family:var(--sans);font-weight:500;font-size:14px;line-height:1.3}
.pbtn{display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;padding:0 20px;border-radius:2px;border:1px solid var(--blue);background:var(--blue);color:var(--ink);font-family:var(--display);font-weight:800;font-size:22px;letter-spacing:.06em;text-transform:uppercase;text-decoration:none}
.pbtn:hover{background:var(--blue-lit);border-color:var(--blue-lit)}
/* Primary: solid orange, slate text. Secondary: a 2px chalk outline, chalk text (16:1 against the board). Hover fills the secondary with chalk. */
.pbtn-ghost{border:2px solid var(--bone);background:transparent;color:var(--bone)}
.pbtn-ghost:hover{background:var(--bone);border-color:var(--bone);color:var(--ink)}
button.pbtn{appearance:none;cursor:default}
button.pbtn[disabled]:hover{background:var(--blue);border-color:var(--blue)}
button.pbtn-ghost[disabled]:hover{background:transparent;border-color:var(--bone);color:var(--bone)}
.prod{display:grid;gap:clamp(20px,4vw,48px);grid-template-columns:minmax(0,1fr);padding-top:clamp(28px,5vw,56px);padding-bottom:clamp(28px,5vw,56px)}
@media (min-width:820px){.prod{grid-template-columns:minmax(0,5fr) minmax(0,6fr);align-items:start}}
.prod-art{background:var(--slab-2);border:1px solid var(--edge);border-radius:2px;overflow:hidden}
.prod h1{font-size:clamp(48px,8vw,84px)}
.prod .sub{margin:14px 0 0;color:var(--blue);font-family:var(--display);font-weight:700;text-transform:uppercase;letter-spacing:.06em;font-size:clamp(20px,3vw,26px);line-height:1.1;max-width:30ch}
.prod .desc p{margin:16px 0 0;max-width:58ch}
.prod .buyrow{margin-top:26px;padding-top:20px;border-top:1px dashed var(--edge);display:grid;gap:16px;max-width:420px}
.prod .note{margin:14px 0 0;color:var(--muted);font-size:14px;max-width:58ch}
.crumb{margin:0 0 14px;font-size:14px}
.crumb a{color:var(--muted)}`;

const CHALK_OVERRIDES = `/* The shared header, footer and review blocks are written for the Blueprint's rounded look; here they take the chalk edges. */
.st{background:var(--ink)}
.st-brand{font-family:var(--display);font-style:normal;font-weight:800;text-transform:uppercase;letter-spacing:.03em;font-size:24px}
.st-mark{background:var(--blue);color:var(--ink);font-style:normal;font-size:16px;letter-spacing:0}
.st-links a{font-family:var(--display);font-weight:700;text-transform:uppercase;letter-spacing:.06em;font-size:17px}
.st-foot{margin-top:48px}
.rv h2{font-family:var(--display);text-transform:uppercase;font-weight:800;letter-spacing:-.01em}
.rv-item{border-radius:2px}`;

/* A film marker: a short orange tab on a dashed line, the same device the cover art ends on. Decoration only. */
const RULE = `<div class="rule" aria-hidden="true"></div>`;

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

/* The chalk pages take the same shared rules with every corner squared to 2px (the Blueprint page keeps its own rounded values). */
const chalkShared = () => SHARED_CSS.replace(/border-radius:\d+px/g, 'border-radius:2px');
const sharedCssBlock = () => `${REVIEW_CSS_MARK[0]}\n${chalkShared()}\n${REVIEW_CSS_MARK[1]}`;

export function renderStorefront(data, reviews) {
  const { brand, products } = data;
  const cards = products.map((p) => {
    const href = `/${p.slug}/`;
    const statusText = p.cardStatus || 'Available now';
    const cta = p.cta || 'View';
    return `      <li>
        <article class="card"${p.frame ? ` data-frame="${escAttr(p.frame)}"` : ''}>
          <a class="card-art" href="${href}" tabindex="-1" aria-hidden="true"><img src="${escAttr(p.image)}" width="${p.imageWidth}" height="${p.imageHeight}" alt="" loading="lazy" decoding="async"></a>
          <div class="card-body">
            <h2><a href="${href}">${esc(p.title)}</a></h2>
            <p>${esc(p.blurb)}</p>
            <div class="card-foot">
              <p class="status">${esc(statusText)}</p>
              <span class="price">${esc(p.price)}<small>${esc(p.priceNote)}</small></span>
              <a class="pbtn" href="${href}" aria-label="${escAttr(`${cta}: ${p.title}, ${p.price}`)}">${esc(cta)}</a>
            </div>
          </div>
        </article>
      </li>`;
  }).join('\n');
  const canonical = `${ORIGIN}/`;
  const meta = head({
    title: 'Coach Tee: guides, training and tools for sexual health and performance',
    description: brand.intro,
    canonical,
    image: '/img/og-store.jpg',
  });
  const body = `${HEADER_MARK[0]}\n${headerHtml()}\n${HEADER_MARK[1]}
<main>
  <section class="intro wrap">
    ${RULE}
    <h1>${esc(brand.heading)}</h1>
    <p>${esc(brand.intro)}</p>
  </section>
  <section class="wrap" aria-label="Products">
    <ul class="grid">
${cards}
    </ul>
  </section>
</main>
${footerHtml(brand)}`;
  return pageShell({
    meta,
    extraHead: `${forwarderBlock()}\n${GET_REDIRECT}\n<link rel="preload" href="/fonts/barlow-condensed-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>`,
    css: `${FONT_FACES}\n${TOKENS}\n${PAGE_CSS}\n${sharedCssBlock()}\n${CHALK_OVERRIDES}`,
    body,
  });
}

/** The two calls to action for a product with a `launch` block. Inert (no link, disabled) until `live` is true. */
function launchActions(p) {
  const { origin, live } = p.launch;
  /* "Read Principle 1 Free" opens the book's title screen; "Unlock" opens its purchase screen directly (the book's #unlock link). */
  const make = (id, cls, label, url) => live
    ? `<a class="pbtn${cls}" id="${id}" href="${escAttr(url)}" rel="noopener noreferrer">${esc(label)}</a>`
    : `<button class="pbtn${cls}" id="${id}" type="button" disabled aria-disabled="true">${esc(label)}</button>`;
  return `${make('unlock', '', `Unlock ${p.title}`, `${origin}/#unlock`)}\n        ${make('free', ' pbtn-ghost', 'Read Principle 1 Free', `${origin}/`)}`;
}

export function renderProductPage(p, reviews, brand) {
  if (p.kind !== 'external') throw new Error(`${p.slug}: only "external" products have a generated page`);
  const canonical = `${ORIGIN}/${p.slug}/`;
  const meta = head({ title: `${p.title} | Coach Tee`, description: p.blurb, canonical, image: p.image });
  if (p.buyUrl && p.launch) throw new Error(`${p.slug}: use buyUrl or launch, not both`);
  if (!p.buyUrl && !p.launch) throw new Error(`${p.slug}: buyUrl or launch is required`);
  if (p.launch) {
    const { origin, live } = p.launch;
    if (!/^https:\/\/[a-z0-9.-]+$/.test(origin || '')) throw new Error(`${p.slug}: launch.origin must be a bare https origin`);
    if (/workers\.dev$/i.test(new URL(origin).hostname)) throw new Error(`${p.slug}: launch.origin may not be a workers.dev (sandbox) host`);
    if (typeof live !== 'boolean') throw new Error(`${p.slug}: launch.live must be true or false`);
  }
  const action = p.launch ? launchActions(p) : `<a class="pbtn" id="get" href="${escAttr(p.buyUrl)}" rel="noopener noreferrer">${esc(p.buyLabel || 'Buy now')}</a>`;
  const paras = (p.description && p.description.length ? p.description : [p.blurb]).map((t) => `      <p>${esc(t)}</p>`).join('\n');
  const body = `${HEADER_MARK[0]}\n${headerHtml()}\n${HEADER_MARK[1]}
<main>
  <article class="wrap prod">
    <div class="prod-art"><img src="${escAttr(p.image)}" width="${p.imageWidth}" height="${p.imageHeight}" alt="${escAttr(p.imageAlt || p.title)}" decoding="async"></div>
    <div>
      <p class="crumb"><a href="/">All products</a></p>
      ${RULE}
      <h1>${esc(p.title)}</h1>${p.subtitle ? `\n      <p class="sub">${esc(p.subtitle)}</p>` : ''}
      <div class="desc">
${paras}
      </div>
      <div class="buyrow">
        <span class="price">${esc(p.price)}<small>${esc(p.priceNote)}</small></span>
        ${action}
      </div>${p.note ? `\n      <p class="note">${esc(p.note)}</p>` : ''}
    </div>
  </article>
  ${REVIEWS_MARK[0]}\n  ${reviewsHtml(p, reviews, brand)}\n  ${REVIEWS_MARK[1]}
</main>
${footerHtml(brand)}`;
  return pageShell({
    meta,
    extraHead: '<link rel="preload" href="/fonts/barlow-condensed-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>',
    css: `${FONT_FACES}\n${TOKENS}\n${PAGE_CSS}\n${sharedCssBlock()}\n${CHALK_OVERRIDES}`,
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
  out = replaceBetween(out, HEADER_MARK, `\n${headerHtml({ buy: true })}\n`, 'blueprint header');
  out = replaceBetween(out, REVIEWS_MARK, `\n${reviewsHtml(bp, reviews, brand)}\n`, 'blueprint reviews');
  out = replaceBetween(out, FOOTLINKS_MARK, footLinksHtml(), 'blueprint footer links');
  return out;
}

export function buildAll() {
  const data = JSON.parse(readFileSync(path.join(ROOT, 'tools/storefront/products.json'), 'utf8'));
  const reviews = JSON.parse(readFileSync(path.join(ROOT, 'tools/storefront/reviews.json'), 'utf8'));
  validateReviews(reviews, data.products);
  const files = new Map();
  files.set('index.html', renderStorefront(data, reviews));
  for (const p of data.products) if (p.kind === 'external') files.set(`${p.slug}/index.html`, renderProductPage(p, reviews, data.brand));
  files.set('blueprint/index.html', applyToBlueprintPage(readFileSync(path.join(ROOT, 'blueprint/index.html'), 'utf8'), data, reviews));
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
  if (check && drift) process.exit(1);
  if (!drift) console.log('storefront is up to date');
}
