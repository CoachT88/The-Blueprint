/**
 * Builds the storefront's flat images:
 *   img/og-card.jpg          1200x630  the Blueprint's link preview (the Blueprint page and its guides)
 *   img/og-store.jpg         1200x630  the storefront's link preview (Coach Tee, both products)
 *   img/long-game-cover.jpg  1200x900  The Long Game's cover art for its storefront card and page
 *
 * (Original note on og-card.jpg follows.)
 *
 * It existed as a <meta> tag pointing at a file nobody had made, so every
 * link pasted into iMessage, WhatsApp, Reddit or anywhere else rendered as
 * a bare grey box. On a product whose entire distribution is the founder
 * pasting a link, that is the first impression.
 *
 * Run: node tools/og-card.mjs
 *
 * Liberation Sans is named first on purpose. This renders once and ships as
 * a flat image, so it must not depend on a font that happens to be on the
 * machine that ran it. Liberation is the metric clone of Helvetica that this
 * container actually has, and it is what the page's own Helvetica fallback
 * resolves to anyway.
 */
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMG = path.join(ROOT, 'img');


const BASE_CSS = `
  *{box-sizing:border-box;margin:0}
  body{overflow:hidden;background:#020617;font-family:"Liberation Sans",Helvetica,Arial,sans-serif;position:relative}
  .glow{position:absolute;inset:0;
    background:
      radial-gradient(900px 420px at 12% -12%,rgba(59,130,246,.30),transparent 66%),
      radial-gradient(700px 420px at 92% 108%,rgba(168,85,247,.20),transparent 64%);}
  .in{position:relative;padding:72px 78px;height:100%;display:flex;flex-direction:column;justify-content:space-between}
  .brand{display:flex;align-items:center;gap:16px}
  .mark{width:52px;height:52px;border-radius:15px;background:linear-gradient(150deg,#3b82f6,#1d4ed8);display:grid;place-items:center;color:#fff;font-weight:700;font-style:italic;font-size:25px}
  .name{color:#f8fafc;font-weight:700;font-style:italic;text-transform:uppercase;letter-spacing:-.01em;font-size:29px}
  h1{font-weight:700;font-style:italic;text-transform:uppercase;line-height:.99;letter-spacing:-.03em;
    background:linear-gradient(150deg,#f8fafc,#8fa3bd);-webkit-background-clip:text;background-clip:text;color:transparent}
  .sub{color:#cbd5e1;line-height:1.4}
  .foot{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
  .pill{border:1px solid #1f2c40;background:#0f172a;border-radius:999px;padding:11px 20px;color:#94a3b8;font-size:19px;font-weight:700}
  .pill.hot{border-color:rgba(59,130,246,.42);color:#60a5fa;background:linear-gradient(150deg,rgba(59,130,246,.14),rgba(15,23,42,.6))}`;

const IMAGES = [
  { file: 'og-card.jpg', w: 1200, h: 630, html: `
<style>${BASE_CSS} body{width:1200px;height:630px} h1{font-size:78px;max-width:17ch} .sub{font-size:26px;max-width:46ch;margin-top:24px}</style>
<div class="glow"></div>
<div class="in">
  <div class="brand"><div class="mark">B</div><div class="name">The Blueprint</div></div>
  <div>
    <h1>Your sexual performance can be trained.</h1>
    <p class="sub">Blood flow, pelvic floor control, lasting longer, and structured length and girth training. One app.</p>
  </div>
  <div class="foot">
    <span class="pill hot">$99 one-time</span>
    <span class="pill">No subscription</span>
    <span class="pill">Private on your phone</span>
  </div>
</div>` },
  { file: 'og-store.jpg', w: 1200, h: 630, html: `
<style>${BASE_CSS} body{width:1200px;height:630px} h1{font-size:104px;max-width:17ch} .sub{font-size:30px;max-width:30ch;margin-top:22px}</style>
<div class="glow"></div>
<div class="in">
  <div class="brand"><div class="mark">CT</div><div class="name">Coach Tee</div></div>
  <div>
    <h1>Coach Tee</h1>
    <p class="sub">Guides, training and tools for sexual health and performance.</p>
  </div>
  <div class="foot">
    <span class="pill hot">The Blueprint, $99</span>
    <span class="pill hot">The Long Game, $29</span>
    <span class="pill">One-time payments</span>
  </div>
</div>` },
  { file: 'long-game-cover.jpg', w: 1200, h: 900, html: `
<style>${BASE_CSS} body{width:1200px;height:900px} .in{padding:84px 90px} h1{font-size:150px;max-width:9ch;line-height:.94} .sub{font-size:38px;max-width:20ch;margin-top:34px;color:#e2e8f0;font-weight:700} .by{color:#94a3b8;font-size:30px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}</style>
<div class="glow"></div>
<div class="in">
  <div class="brand"><div class="mark">CT</div><div class="name">Coach Tee</div></div>
  <div>
    <h1>The Long Game</h1>
    <p class="sub">11 Principles for Lifelong Sexual Health and Performance</p>
  </div>
  <div class="foot"><span class="pill hot">Interactive web book</span><span class="by">By Coach Tee</span></div>
</div>` },
];

const b = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
for (const { file, w, h, html } of IMAGES) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.setContent(`<!doctype html><meta charset="utf-8">${html}`, { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  // If a headline fell back to a font without the metrics this layout assumes, it can wrap and sit outside the card.
  // Catch that here rather than shipping a clipped image.
  const fit = await p.evaluate((H) => {
    const bottoms = ['h1', '.foot'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().bottom));
    const sub = document.querySelector('.sub'), subBottom = sub ? Math.round(sub.getBoundingClientRect().bottom) : 0;
    return { bottoms, subBottom, footTop: Math.round(document.querySelector('.foot').getBoundingClientRect().top), H };
  }, h);
  if (Math.max(...fit.bottoms, fit.subBottom) > h || fit.subBottom > fit.footTop) throw new Error(`${file} overflows ${h}px: ${JSON.stringify(fit)}`);
  await p.screenshot({ path: path.join(IMG, file), type: 'jpeg', quality: 90 });
  await p.close();
  console.log('wrote', file, JSON.stringify(fit));
}
await b.close();
