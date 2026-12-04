/**
 * Builds the storefront's flat images:
 *   img/og-card.jpg          1200x630  the Blueprint's link preview (the Blueprint page and its guides)
 *   img/og-store.jpg         1200x630  the storefront's link preview (Film Room: Coach Tee, both products)
 *   img/blueprint-cover.jpg  1200x900  The Blueprint's cover art for its storefront card
 *   img/long-game-cover.jpg  1200x900  The Long Game's cover art for its storefront card and page
 *
 * The last three are chalkboard art (slate, chalk, one orange accent, a drawn X-and-O play) in the self-hosted Barlow Condensed,
 * embedded as base64 so the render depends on no installed font. `node tools/og-card.mjs og-store long-game-cover` renders just those.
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
import { readFileSync } from 'node:fs';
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

const FONT = readFileSync(path.join(ROOT, 'fonts', 'barlow-condensed-latin-800-normal.woff2')).toString('base64');
const CHALK_CSS = `
  @font-face{font-family:"BC";font-weight:800;src:url(data:font/woff2;base64,${FONT}) format("woff2")}
  *{box-sizing:border-box;margin:0}
  body{overflow:hidden;position:relative;background:#121413;background-image:radial-gradient(rgba(242,239,233,.06) 1px,transparent 1.2px);background-size:4px 4px;
    color:#F2EFE9;font-family:"BC","Liberation Sans",Arial,sans-serif;font-weight:800;text-transform:uppercase}
  .frame{position:absolute;border:2px solid rgba(242,239,233,.30)}
  .in{position:relative;height:100%;padding:70px 84px;display:flex;flex-direction:column;justify-content:space-between}
  .kicker{display:flex;align-items:center;gap:14px;font-size:34px;letter-spacing:.04em}
  .mk{display:grid;place-items:center;width:46px;height:46px;border-radius:2px;background:#E86A24;color:#121413;font-size:25px;letter-spacing:0}
  h1{line-height:.9;letter-spacing:-.01em;color:#F2EFE9}
  .tag{color:#A3A098;letter-spacing:.04em;line-height:1.1}
  .foot{display:flex;align-items:center;gap:14px;flex-wrap:wrap;border-top:2px dashed rgba(242,239,233,.30);padding-top:22px;position:relative}
  .foot:before{content:"";position:absolute;left:0;top:-2px;width:120px;border-top:4px solid #E86A24}
  .box{border:2px solid rgba(242,239,233,.40);border-radius:2px;padding:10px 20px;font-size:34px;letter-spacing:.04em}
  .box b{color:#E86A24;margin-left:10px}
  .by{color:#A3A098;font-size:34px;letter-spacing:.08em}
  .play{position:absolute;right:64px;top:84px;width:340px;height:255px;color:rgba(242,239,233,.55);opacity:.9}`;
/* A drawn play: Xs, Os and dashed routes with arrowheads, in chalk, with one orange route. */
const PLAY = `<svg class="play" viewBox="0 0 400 300" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="70" cy="220" r="13"/><circle cx="150" cy="232" r="13"/><circle cx="230" cy="232" r="13"/><circle cx="310" cy="220" r="13"/>
  <path d="M60 130l20 20M80 130l-20 20"/><path d="M210 78l20 20M230 78l-20 20"/><path d="M330 130l20 20M350 130l-20 20"/>
  <path d="M150 218C150 170 120 150 90 120" stroke-dasharray="9 9"/><path d="M82 128l4-18M82 128l18-4"/>
  <path d="M310 206C310 160 340 130 340 100" stroke-dasharray="9 9"/>
  <path d="M230 218V112" stroke="#E86A24" stroke-width="5"/><path d="M216 126l14-18 14 18" stroke="#E86A24" stroke-width="5"/>
</svg>`;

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
<style>${CHALK_CSS} body{width:1200px;height:630px} .frame{inset:22px} h1{font-size:150px;max-width:12ch;margin-top:8px} .tag{font-size:30px;margin-top:14px} .foot{gap:16px}</style>
<div class="frame"></div><div class="in">
  <div class="kicker"><span class="mk">CT</span><span>Coach Tee</span></div>
  <div><h1>Film Room</h1><p class="tag">Pick your play. Put in the work.</p></div>
  <div class="foot"><span class="box">The Blueprint <b>$99</b></span><span class="box">The Long Game <b>$29</b></span></div>
  ${PLAY}
</div>` },
  { file: 'blueprint-cover.jpg', w: 1200, h: 900, html: `
<style>${CHALK_CSS} body{width:1200px;height:900px} .frame{inset:30px} .in{padding:84px 96px 80px}
  h1{font-size:236px;margin-top:0} .play{right:70px;top:74px;width:500px;height:375px;color:rgba(242,239,233,.62)} .by{font-size:50px}</style>
<div class="frame"></div><div class="in">
  <div></div>
  <div><h1>The<br>Blue&shy;print</h1></div>
  <div class="foot"><span class="by">By Coach Tee</span></div>
  ${PLAY}
</div>` },
  { file: 'long-game-cover.jpg', w: 1200, h: 900, html: `
<style>${CHALK_CSS} body{width:1200px;height:900px;background-color:#171a18}
  .band{position:absolute;left:0;right:0;height:78px;background:#0e100f;border-color:rgba(242,239,233,.30);border-style:solid;border-width:0}
  .band.top{top:0;border-bottom-width:2px} .band.bot{bottom:0;border-top-width:2px}
  .band i{position:absolute;left:0;right:0;top:21px;height:36px;background:repeating-linear-gradient(90deg,transparent 0 22px,#2a2f2c 22px 54px,transparent 54px 76px)}
  .in{padding:118px 96px 108px} h1{font-size:172px} .tag{font-size:50px;color:#F2EFE9;margin-top:24px;line-height:1.08;max-width:820px}
  .ticks{display:flex;gap:0;align-items:flex-end;height:54px;width:100%;border-bottom:3px solid rgba(242,239,233,.45)} .ticks b{flex:1;border-left:3px solid rgba(242,239,233,.55);height:28px;position:relative} .ticks b:first-child{height:54px;border-color:#E86A24;border-left-width:6px}
  .by{font-size:50px;margin-top:18px;display:block} .foot{display:block;border-top:0;padding-top:0}.foot:before{display:none}</style>
<div class="band top"><i></i></div><div class="band bot"><i></i></div><div class="in">
  <div></div>
  <div><h1>The Long<br>Game</h1><p class="tag">11 Non-Negotiable principles for lifelong sexual health and performance</p></div>
  <div class="foot"><div class="ticks"><b></b><b></b><b></b><b></b><b></b><b></b><b></b><b></b><b></b><b></b><b></b></div><span class="by">By Coach Tee</span></div>
</div>` },
];

const b = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
const only = process.argv.slice(2).map((a) => a.replace(/\.jpg$/, ''));
for (const { file, w, h, html } of IMAGES) {
  if (only.length && !only.includes(file.replace(/\.jpg$/, ''))) continue;
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.setContent(`<!doctype html><meta charset="utf-8">${html}`, { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  // If a headline fell back to a font without the metrics this layout assumes, it can wrap and sit outside the card.
  // Catch that here rather than shipping a clipped image.
  const fit = await p.evaluate((H) => {
    const bottoms = ['h1', '.foot'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().bottom));
    const sub = document.querySelector('.sub, .tag'), subBottom = sub ? Math.round(sub.getBoundingClientRect().bottom) : 0;
    return { bottoms, subBottom, footTop: Math.round(document.querySelector('.foot').getBoundingClientRect().top), H };
  }, h);
  if (Math.max(...fit.bottoms, fit.subBottom) > h || fit.subBottom > fit.footTop) throw new Error(`${file} overflows ${h}px: ${JSON.stringify(fit)}`);
  await p.screenshot({ path: path.join(IMG, file), type: 'jpeg', quality: 90 });
  await p.close();
  console.log('wrote', file, JSON.stringify(fit));
}
await b.close();
