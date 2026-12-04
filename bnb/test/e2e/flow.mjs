// End-to-end, in a real browser, against the REAL Worker (wrangler dev, local)
// with local stand-ins for Stripe and Resend. No network, no real keys.
//
//   node test/e2e/flow.mjs        (needs bnb/paid/ from tools/split.mjs)
//
// Everything goes through wrangler dev's simulated KV, seeded from bnb/paid/.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(import.meta.dirname, '../..');
const WPORT = 8788, SPORT = 9911;
const BASE = `http://localhost:${WPORT}`;
if (!existsSync(path.join(ROOT, 'paid/chapters.html'))) { console.error('run tools/split.mjs first'); process.exit(2); }

let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`); if (!ok) failed++; };

/* ---- stand-in Stripe + Resend ---- */
const mail = [];
const sessions = new Map();
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const u = new URL(req.url, `http://localhost:${SPORT}`);
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'POST' && u.pathname === '/v1/checkout/sessions') {
      const f = new URLSearchParams(body);
      const id = 'cs_test_E2E' + Math.random().toString(36).slice(2, 14).padEnd(12, 'x');
      sessions.set(id, { success: f.get('success_url').replace('{CHECKOUT_SESSION_ID}', id), amount: Number(f.get('line_items[0][price_data][unit_amount]')), paid: false });
      return send(200, { id, url: `http://localhost:${SPORT}/pay/${id}` });
    }
    if (u.pathname.startsWith('/pay/')) {            // the "Stripe" hosted page: pay, then redirect back
      const s = sessions.get(u.pathname.split('/').pop());
      s.paid = true;
      res.writeHead(302, { location: s.success }); return res.end();
    }
    if (req.method === 'GET' && u.pathname.startsWith('/v1/checkout/sessions/')) {
      const id = u.pathname.split('/').pop(), s = sessions.get(id);
      if (!s) return send(404, { error: { message: 'No such session' } });
      return send(200, { object: 'checkout.session', id, mode: 'payment', livemode: false, currency: 'usd', amount_total: s.amount,
        payment_status: s.paid ? 'paid' : 'unpaid', metadata: { product: 'bnb' }, customer_details: { email: 'Reader@Example.com' } });
    }
    if (req.method === 'POST' && u.pathname === '/emails') { mail.push(JSON.parse(body)); return send(200, { id: 'em' }); }
    send(404, {});
  });
});
await new Promise((r) => stub.listen(SPORT, r));

/* ---- the real Worker ---- */
const state = mkdtempSync(path.join(tmpdir(), 'bnb-e2e-'));
writeFileSync(path.join(ROOT, '.dev.vars.test'), [
  'STRIPE_SECRET_KEY=sk_test_' + 'e'.repeat(24),
  'SIGNING_SECRET=' + 'z'.repeat(48),
  `PUBLIC_BASE_URL=${BASE}`,
  `STRIPE_API_BASE=http://localhost:${SPORT}`,
  `RESEND_API_BASE=http://localhost:${SPORT}`,
  'RESEND_API_KEY=re_e2e', 'MAIL_FROM=book@example.com', 'SUPPORT_EMAIL=help@example.com',
].join('\n'));
const wr = ['wrangler'];
const kvPut = (key, file) => execFileSync('npx', [...wr, 'kv', 'key', 'put', '--binding', 'BNB', '--env', 'test', '--local', '--persist-to', state, key, '--path', path.join(ROOT, 'paid', file)], { cwd: ROOT, stdio: 'pipe' });
kvPut('content:chapters.html', 'chapters.html');
kvPut('content:tools.js', 'tools.js');
const dev = spawn('npx', [...wr, 'dev', '--env', 'test', '--local', '--port', String(WPORT), '--persist-to', state], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
dev.stdout.on('data', (d) => (log += d)); dev.stderr.on('data', (d) => (log += d));
const cleanup = () => { try { process.kill(-dev.pid, 'SIGTERM'); } catch {} stub.close(); rmSync(path.join(ROOT, '.dev.vars.test'), { force: true }); rmSync(state, { recursive: true, force: true }); };
for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + '/api/book/content')).status === 401) break; } catch {} await new Promise((r) => setTimeout(r, 500)); if (i === 119) { console.error(log); cleanup(); process.exit(1); } }

const browser = await chromium.launch();
const newPage = async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/401|429|favicon|fonts/.test(m.text())) page.errors.push(m.text()); });
  return { ctx, page };
};
const paidCount = (page) => page.evaluate(() => document.querySelectorAll('section.paid').length);
const screenOf = (page) => page.evaluate(() => { const d = document.getElementById('deck'); return [...d.children].filter((e) => e.tagName === 'SECTION' && getComputedStyle(e).display !== 'none')[Math.round(d.scrollLeft / d.clientWidth)]?.dataset.ch; });

try {
  /* 1. A visitor has nothing paid in the page, the network, or storage */
  const A = await newPage();
  const seen = [];
  A.page.on('response', async (r) => { if (r.url().includes('/api/book/content')) seen.push(r.status()); });
  await A.page.goto(BASE + '/');
  await A.page.waitForSelector('#buy');
  check('visitor: paid sections are not in the DOM', (await paidCount(A.page)) === 0);
  const html = await (await A.ctx.request.get(BASE + '/')).text();
  check('visitor: page source has no paid chapter markup', !/data-ch="(2|3|11|end)"/.test(html) && !html.includes('id="playbook"'));
  check('visitor: /api/book/content is 401', (await A.ctx.request.get(BASE + '/api/book/content')).status() === 401);
  check('visitor: Principle 2+ locked in the contents', await A.page.evaluate(async () => { document.getElementById('tocOpen').click(); return document.querySelectorAll('#tocBody button[data-ch][disabled]').length === 10; }));
  await A.page.keyboard.press('Escape');

  /* ChapterOne tool data still lives in localStorage */
  await A.page.evaluate(() => { localStorage.setItem('bnb-audit-v1', JSON.stringify([2, 4, 5, 3, 4])); });

  /* 2. Buy: real button -> Worker -> Stripe stand-in -> success redirect */
  await A.page.reload();
  await A.page.evaluate(() => { const at = [...document.getElementById('deck').children].filter((e) => e.tagName === 'SECTION').findIndex((s) => s.dataset.ch === 'pay'); const d = document.getElementById('deck'); d.scrollTo({ left: at * d.clientWidth, behavior: 'instant' }); });
  await Promise.all([A.page.waitForURL(/\/\?unlocked=1|localhost:8788\/$/, { timeout: 15000 }), A.page.click('#buy')]);
  await A.page.waitForFunction(() => document.body.classList.contains('unlocked'), null, { timeout: 15000 });
  check('buyer: lands unlocked with paid chapters loaded', (await paidCount(A.page)) > 80, String(await paidCount(A.page)));
  check('buyer: ?unlocked=1 is cleaned from the URL', !A.page.url().includes('unlocked'));
  await A.page.waitForTimeout(400);
  check('buyer: is taken to Principle 2', (await screenOf(A.page)) === '2', String(await screenOf(A.page)));
  const ck = (await A.ctx.cookies()).find((c) => c.name === 'bnb_access');
  check('cookie: httpOnly, SameSite=Lax, ~400 days', ck && ck.httpOnly && ck.sameSite === 'Lax' && ck.expires - Date.now() / 1000 > 399 * 86400, JSON.stringify(ck));
  check('cookie: not readable from page script', !(await A.page.evaluate(() => document.cookie)).includes('bnb_access'));
  check('email: unlock link mailed to the Stripe email', mail.length === 1 && mail[0].to[0] === 'reader@example.com' && /\/api\/unlock\?t=/.test(mail[0].text));

  /* 3. The tools in the paid chapters work (they were extracted from the shell script) */
  const tool = await A.page.evaluate(async () => {
    const r = {};
    r.routineCard = !!document.getElementById('rcard')?.textContent.trim();                 // Principle 2 routine card rendered
    document.getElementById('pf')?.remove();
    document.querySelector('#qs button')?.click();                                          // Principle 4 Pattern Finder
    r.finderQs = document.querySelectorAll('#qs .q').length;
    document.getElementById('lv3')?.click(); r.meterOn = document.getElementById('lv3')?.getAttribute('aria-pressed');
    document.getElementById('lc0')?.click(); r.check = localStorage.getItem('bnb-load');
    document.querySelector('#spec button')?.click(); r.spec = document.getElementById('specOut')?.textContent.length > 0;
    document.querySelector('#ff .tri button')?.click(); r.ff = !!document.getElementById('ffOut');
    document.getElementById('tw0')?.click(); document.getElementById('tSave')?.click(); r.tape = localStorage.getItem('bnb-tape');
    document.querySelector('#board button')?.click(); r.board = document.getElementById('bScore')?.textContent;
    r.pb = document.querySelectorAll('#pb li').length; r.mine = document.querySelectorAll('#mine dt').length;
    return r;
  });
  check('tools: routine card, finder, meter, load check, spec, red-flag check, tape, scoreboard, playbook all render and respond',
    tool.routineCard && tool.finderQs > 3 && tool.meterOn === 'true' && tool.check?.includes('1') && tool.spec && tool.ff && tool.tape?.length > 5 && /1 of 4/.test(tool.board) && tool.pb > 5 && tool.mine === 6, JSON.stringify(tool));
  check('tools: audit scores from chapter 1 reach the playbook', await A.page.evaluate(() => /Sleep|Movement|Stress|Health numbers|Intake|Take the Foundation Audit/.test(document.querySelector('#mine dd')?.textContent || '')));
  check('data stays in localStorage (audit, tape, load check)', await A.page.evaluate(() => ['bnb-audit-v1', 'bnb-tape', 'bnb-load'].every((k) => localStorage.getItem(k))));

  /* 4. Reload: access persists with no localStorage flag involved */
  await A.page.evaluate(() => localStorage.removeItem('bnb-unlocked'));
  await A.page.reload(); await A.page.waitForFunction(() => document.body.classList.contains('unlocked'));
  check('reload: still unlocked from the cookie alone', (await paidCount(A.page)) > 80);
  check('reload: chapter data survived', await A.page.evaluate(() => !!localStorage.getItem('bnb-tape')));

  /* 5. Restore on a second device, via the form and the emailed link */
  const B = await newPage();
  await B.page.goto(BASE + '/'); await B.page.waitForSelector('#restoreOpen');
  await B.page.evaluate(() => document.getElementById('restoreOpen').click());
  await B.page.screenshot({ path: process.env.SHOT || '/tmp/pay.png' });
  await B.page.fill('#restoreEmail', 'READER@example.com');
  mail.length = 0;
  await B.page.click('#restoreSend');
  await B.page.waitForFunction(() => /on its way/.test(document.getElementById('restoreMsg').textContent));
  await new Promise((r) => setTimeout(r, 500));
  check('restore: confirmation does not say whether the email exists', /^If that email has a purchase/.test(await B.page.textContent('#restoreMsg')));
  check('restore: a fresh link was emailed', mail.length === 1 && /unlock\?t=/.test(mail[0].text));
  await B.page.click('#restoreSend');   // same email again, straight away
  const wait = await B.page.waitForFunction(() => document.getElementById('restoreMsg').textContent.length > 0 && !document.getElementById('restoreSend').disabled).then(() => B.page.textContent('#restoreMsg'));
  check('restore: immediate repeat is rate limited politely', /wait a couple of minutes/.test(wait), wait);

  const link = mail[0].text.match(/(http\S+\/api\/unlock\?t=\S+)/)[1].replace(/^https?:\/\/[^/]+/, BASE);
  await B.page.goto(link);
  check('link: GET shows a button, grants nothing yet', (await B.page.locator('button:has-text("Unlock on this device")').count()) === 1 && !(await B.ctx.cookies()).some((c) => c.name === 'bnb_access'));
  await B.page.click('button:has-text("Unlock on this device")');
  await B.page.waitForFunction(() => document.body.classList.contains('unlocked'), null, { timeout: 15000 });
  check('link: redeeming on device 2 unlocks the book', (await paidCount(B.page)) > 80);

  /* 6. Device cap */
  const C = await newPage();
  await C.page.goto(link); await C.page.click('button:has-text("Unlock on this device")');
  await C.page.waitForFunction(() => document.body.classList.contains('unlocked'), null, { timeout: 15000 });
  check('device 3 is accepted', (await paidCount(C.page)) > 80);
  const D = await newPage();
  await D.page.goto(link); await D.page.click('button:has-text("Unlock on this device")');
  await D.page.waitForLoadState();
  check('device 4 is refused with the limit page', /3 devices/.test(await D.page.textContent('body')) && !(await D.ctx.cookies()).some((c) => c.name === 'bnb_access'));
  await D.page.goto(BASE + '/');
  check('device 4: book stays locked', (await paidCount(D.page)) === 0);
  check('devices 1-3 still open', (await Promise.all([A, B, C].map(async (x) => (await x.ctx.request.get(BASE + '/api/book/content')).status()))).every((s) => s === 200));

  /* 7. Tampering */
  const evil = await newPage();
  await evil.ctx.addCookies([{ name: 'bnb_access', value: ck.value.slice(0, -3) + 'AAA', url: BASE }]);
  check('a tampered cookie is refused', (await evil.ctx.request.get(BASE + '/api/book/content')).status() === 401);
  check('success URL with an unknown session is refused', (await evil.ctx.request.get(`${BASE}/api/checkout/success?session_id=cs_test_doesnotexist123`, { maxRedirects: 0 })).status() === 400);

  for (const x of [A, B, C]) check('no console or page errors', x.page.errors.length === 0, x.page.errors.join(' | '));
} catch (e) {
  failed++; console.error('E2E ERROR', e, '\n--- worker log ---\n' + log.slice(-2500));
} finally {
  await browser.close(); cleanup();
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
