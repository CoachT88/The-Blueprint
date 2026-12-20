/**
 * Builds the site's flat link-preview images:
 *   img/og-card.jpg       1200x630  the guides' link preview (the 34 guide and support pages)
 *   img/og-store.jpg      1200x630  the storefront's link preview: Coach Tee, Bedroom Athlete and The Blueprint
 *   img/og-blueprint.jpg  1200x630  The Blueprint page's link preview
 *
 * The last two are in the storefront's design system (tools/build-storefront.mjs: the dark ground, Barlow and Barlow
 * Condensed, red for Bedroom Athlete and blue for The Blueprint) and show genuine product screens from img/. Fonts and
 * screens are embedded as base64, so the render depends on no installed font and makes no request. No price is printed
 * on them: a price in a picture goes stale silently, so it lives in the page text and meta tags instead.
 * `node tools/og-card.mjs og-store og-blueprint` renders just those.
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

const b64 = (rel) => readFileSync(path.join(ROOT, rel)).toString('base64');
const FONTS = [['Barlow', 400, 'barlow-latin-400-normal'], ['Barlow', 700, 'barlow-latin-700-normal'],
  ['Barlow Condensed', 700, 'barlow-condensed-latin-700-normal'], ['Barlow Condensed', 800, 'barlow-condensed-latin-800-normal']]
  .map(([f, w, file]) => `@font-face{font-family:"${f}";font-weight:${w};src:url(data:font/woff2;base64,${b64(`fonts/${file}.woff2`)}) format("woff2")}`).join('\n');
const shot = (file) => `data:image/jpeg;base64,${b64(`img/${file}`)}`;

/* The storefront's tokens, as literal values. */
const COACH_CSS = `
  ${FONTS}
  *{box-sizing:border-box;margin:0}
  body{width:1200px;height:630px;overflow:hidden;position:relative;background:#0B0E14;color:#F5F7FA;font-family:"Barlow",Arial,sans-serif}
  .in{position:absolute;left:0;top:0;bottom:0;width:690px;padding:64px 0 60px 76px;display:flex;flex-direction:column;justify-content:space-between}
  .brand{display:flex;align-items:center;gap:14px;font-family:"Barlow Condensed";font-weight:800;font-size:30px;letter-spacing:.06em;text-transform:uppercase}
  .mk{display:grid;place-items:center;width:46px;height:46px;border:3px solid #F5F7FA;border-radius:5px;font-size:21px;letter-spacing:.02em}
  .bars{display:flex;gap:8px;margin-bottom:18px}.bars i{width:40px;height:5px;border-radius:3px;background:#DC3545}.bars i+i{background:#2563EB}
  .eyebrow{font-family:"Barlow Condensed";font-weight:700;font-size:22px;letter-spacing:.16em;text-transform:uppercase;color:#94A3B8}
  h1{font-family:"Barlow Condensed";font-weight:800;text-transform:uppercase;line-height:.98;letter-spacing:.01em;margin-top:12px}
  .tag{font-family:"Barlow Condensed";font-weight:700;font-size:34px;line-height:1.1;margin-top:14px}
  .sub{font-size:23px;line-height:1.4;color:#94A3B8;margin-top:12px;max-width:29ch}
  .foot{display:flex;gap:14px}
  .chip{border:2px solid #232B3A;border-top-width:5px;border-radius:8px;background:#141923;padding:12px 18px 14px}
  .chip small{display:block;font-family:"Barlow Condensed";font-weight:700;font-size:17px;letter-spacing:.16em;text-transform:uppercase}
  .chip b{display:block;font-family:"Barlow Condensed";font-weight:800;font-size:30px;text-transform:uppercase;line-height:1.05;margin-top:2px}
  .chip.m{border-top-color:#DC3545}.chip.m small{color:#F87171}
  .chip.t{border-top-color:#2563EB}.chip.t small{color:#60A5FA}
  .chip.plain{border-top-width:2px;font-family:"Barlow";font-weight:700;font-size:21px;color:#F5F7FA}
  .stage{position:absolute;right:0;top:0;bottom:0;width:510px;overflow:hidden;border-left:1px solid #232B3A}
  .phone{position:absolute;width:246px;padding:8px;background:#141923;border:2px solid #232B3A;border-radius:34px;box-shadow:0 30px 60px rgba(0,0,0,.6)}
  .phone img{display:block;width:100%;border-radius:26px}`;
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
<style>${COACH_CSS} h1{font-size:66px;text-wrap:balance}
  .stage{background:radial-gradient(60% 70% at 30% 100%,rgba(220,53,69,.20),transparent 70%),radial-gradient(60% 70% at 80% 100%,rgba(37,99,235,.22),transparent 70%)}
  .p1{left:38px;top:92px} .p2{left:236px;top:58px}</style>
<div class="in">
  <div class="brand"><span class="mk">CT</span><span>Coach Tee</span></div>
  <div><div class="bars"><i></i><i></i></div><p class="eyebrow">Sexual health &amp; performance</p><h1>Harder erections. Lasting longer. Better sex.</h1><p class="tag">Meet your coaching team.</p></div>
  <div class="foot"><span class="chip m"><small>01 · Your mindset coach</small><b>Bedroom Athlete</b></span><span class="chip t"><small>02 · Your trainer</small><b>The Blueprint</b></span></div>
</div>
<div class="stage">
  <div class="phone p1"><img src="${shot('ba-jersey-480.jpg')}" alt=""></div>
  <div class="phone p2"><img src="${shot('app-today-480.jpg')}" alt=""></div>
</div>` },
  { file: 'og-blueprint.jpg', w: 1200, h: 630, html: `
<style>${COACH_CSS} h1{font-size:98px;white-space:nowrap} .tag{font-size:30px;max-width:22em} .sub{max-width:32ch}
  .stage{background:radial-gradient(70% 70% at 55% 100%,rgba(37,99,235,.24),transparent 70%)}
  .p1{left:34px;top:98px} .p2{left:234px;top:56px}</style>
<div class="in">
  <div class="brand"><span class="mk">CT</span><span>Coach Tee</span></div>
  <div><p class="eyebrow" style="color:#60A5FA">02 · Your trainer</p><h1>The Blueprint</h1><p class="tag">Stop guessing how to get harder and last longer.</p>
    <p class="sub">A structured training system: pick your goal, follow guided routines, know when to recover and track what changes.</p></div>
  <div class="foot"><span class="chip plain">One-time payment</span><span class="chip plain">No subscription</span></div>
</div>
<div class="stage">
  <div class="phone p1"><img src="${shot('app-sessions-480.jpg')}" alt=""></div>
  <div class="phone p2"><img src="${shot('app-today-480.jpg')}" alt=""></div>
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
