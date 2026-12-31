/**
 * Home Screen install guidance, the part that draws it.
 *
 * Decisions and words live in installGuidance.js (pure, unit tested). This file
 * only reads browser signals, shows a dismissible card, shows the step-by-step
 * sheet, and remembers what the member answered.
 *
 * ISOLATION. It adds one card and one sheet to <body>, one stylesheet to <head>,
 * and shows or hides one row the page already contains (#account-install-row).
 * It reads no member data, writes one localStorage key per member
 * (bp_install_v1_<id>), makes no network request, registers no service worker
 * and caches nothing. It never builds or changes a URL; the only thing it reads
 * of one is location.search and location.hash, to stay quiet while they carry a
 * credential. All text is set with textContent; the only innerHTML is the fixed
 * illustrations below.
 */
import {
  INSTALL_STATE_PREFIX, INVITE, classifyDevice, isInstalledLaunch, readInstallState,
  withShown, withDismissed, withInstalled, shouldInvite, entryAvailable, guideFor, urlCarriesCredential,
} from './installGuidance.js';

const CSS = `
.bpi-card,.bpi-sheet{font-family:inherit;color:#f1f5f9;box-sizing:border-box}
.bpi-card *,.bpi-sheet *{box-sizing:border-box}
.bpi-card{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));margin:0 auto;max-width:28rem;
  z-index:var(--z-popover,200);background:#0f172a;border:1px solid rgba(100,116,139,.45);border-radius:20px;padding:14px 14px 12px;
  box-shadow:0 12px 40px rgba(2,6,23,.6);display:grid;grid-template-columns:44px 1fr auto;gap:4px 12px;align-items:start}
.bpi-card[hidden],.bpi-sheet[hidden]{display:none}
.bpi-icon{width:44px;height:44px;border-radius:10px;grid-row:1}
.bpi-title{margin:0;font-size:15px;font-weight:800;line-height:1.25}
.bpi-body{margin:3px 0 0;font-size:13px;line-height:1.4;color:#cbd5e1}
.bpi-hint{margin:6px 0 0;font-size:12px;line-height:1.35;color:#94a3b8}
.bpi-x{width:44px;height:44px;margin:-8px -8px 0 0;border:0;background:none;color:#94a3b8;font-size:22px;line-height:1;cursor:pointer;border-radius:12px}
.bpi-actions{grid-column:1/-1;display:flex;gap:8px;margin-top:10px}
.bpi-primary,.bpi-quiet{min-height:44px;border-radius:14px;font:inherit;font-size:13px;font-weight:800;letter-spacing:.04em;cursor:pointer;padding:0 16px}
.bpi-primary{flex:1;border:0;background:#2563eb;color:#fff}
.bpi-quiet{border:1px solid rgba(100,116,139,.5);background:none;color:#cbd5e1}
.bpi-card button:focus-visible,.bpi-sheet button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
.bpi-sheet{position:fixed;inset:0;z-index:var(--z-sheet-over,310);background:rgba(2,6,23,.82);display:flex;align-items:flex-end;justify-content:center}
.bpi-panel{width:100%;max-width:28rem;max-height:92vh;overflow-y:auto;background:#0f172a;border-top:1px solid rgba(100,116,139,.35);
  border-radius:24px 24px 0 0;padding:20px 20px calc(20px + env(safe-area-inset-bottom,0px))}
.bpi-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.bpi-h{margin:0;font-size:19px;font-weight:800;line-height:1.2}
.bpi-lead{margin:6px 0 14px;font-size:14px;line-height:1.45;color:#cbd5e1}
.bpi-steps{list-style:none;margin:0;padding:0;display:grid;gap:14px}
.bpi-step{display:grid;grid-template-columns:28px 1fr;gap:4px 10px}
.bpi-n{width:28px;height:28px;border-radius:50%;background:#2563eb;color:#fff;font-weight:800;font-size:14px;display:flex;align-items:center;justify-content:center}
.bpi-st{margin:0;font-size:15px;font-weight:700;line-height:1.3;padding-top:3px}
.bpi-sd{margin:2px 0 0;font-size:13px;line-height:1.4;color:#94a3b8}
.bpi-art{grid-column:2;margin-top:8px;border-radius:14px;overflow:hidden;border:1px solid rgba(100,116,139,.35);background:#0b1220}
.bpi-art svg{display:block;width:100%;height:auto}
.bpi-done{width:100%;margin-top:18px}
@media (prefers-reduced-motion:no-preference){.bpi-card{animation:bpi-in .28s ease-out}@keyframes bpi-in{from{transform:translateY(16px);opacity:0}to{transform:none;opacity:1}}}
`;

const T = 'font-family="system-ui,-apple-system,sans-serif" font-size="11"';
const RING = 'fill="none" stroke="#60a5fa" stroke-width="2.5"';
const svg = (inner) => `<svg viewBox="0 0 320 112" role="img" aria-hidden="true" focusable="false">${inner}</svg>`;
const ART_SVG = {
  share: () => svg(`<rect x="12" y="40" width="296" height="56" rx="14" fill="#1e293b"/>
    <text x="32" y="74" fill="#94a3b8" font-size="20" font-family="system-ui">‹</text><text x="72" y="74" fill="#94a3b8" font-size="20" font-family="system-ui">›</text>
    <g transform="translate(160 68)" stroke="#e2e8f0" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M-8 -2H-11V13H11V-2H8"/><path d="M0 8V-12"/><path d="M-5 -7L0 -12L5 -7"/></g>
    <rect x="236" y="62" width="14" height="14" rx="3" fill="none" stroke="#94a3b8" stroke-width="2"/><rect x="266" y="62" width="14" height="14" rx="3" fill="none" stroke="#94a3b8" stroke-width="2"/>
    <circle cx="160" cy="68" r="24" ${RING}/><text x="12" y="26" fill="#94a3b8" ${T}>Safari, bottom of the screen</text>`),
  add: () => svg(`<rect x="40" y="6" width="240" height="100" rx="14" fill="#1e293b"/>
    <text x="58" y="30" fill="#94a3b8" ${T}>Copy</text><line x1="40" y1="39" x2="280" y2="39" stroke="#334155"/>
    <text x="58" y="57" fill="#94a3b8" ${T}>Add to Bookmarks</text><line x1="40" y1="66" x2="280" y2="66" stroke="#334155"/>
    <text x="58" y="84" fill="#f1f5f9" font-weight="700" ${T}>Add to Home Screen</text>
    <g transform="translate(256 80)" stroke="#e2e8f0" stroke-width="2" fill="none" stroke-linecap="round"><rect x="-9" y="-9" width="18" height="18" rx="4"/><path d="M0 -4V4M-4 0H4"/></g>
    <rect x="46" y="68" width="228" height="26" rx="8" ${RING}/><text x="58" y="102" fill="#94a3b8" ${T}> </text>`),
  toggle: () => svg(`<rect x="40" y="6" width="240" height="100" rx="14" fill="#1e293b"/>
    <text x="54" y="26" fill="#94a3b8" ${T}>Cancel</text><text x="160" y="26" fill="#f1f5f9" font-weight="700" text-anchor="middle" ${T}>Add to Home Screen</text>
    <rect x="236" y="11" width="38" height="20" rx="10" fill="#2563eb"/><text x="255" y="25" fill="#fff" font-weight="700" text-anchor="middle" ${T}>Add</text>
    <rect x="230" y="8" width="50" height="26" rx="13" ${RING}/>
    <image href="/icons/icon-192.png" x="54" y="44" width="36" height="36"/><text x="102" y="66" fill="#f1f5f9" ${T}>Blueprint</text>
    <line x1="40" y1="88" x2="280" y2="88" stroke="#334155"/><text x="54" y="102" fill="#cbd5e1" ${T}>Open as Web App</text>
    <rect x="232" y="91" width="34" height="14" rx="7" fill="#22c55e"/><circle cx="259" cy="98" r="5.5" fill="#fff"/>`),
  open: () => svg(`<rect x="12" y="8" width="296" height="96" rx="14" fill="#1e293b"/>
    <g fill="#334155"><rect x="36" y="22" width="38" height="38" rx="9"/><rect x="98" y="22" width="38" height="38" rx="9"/><rect x="222" y="22" width="38" height="38" rx="9"/><rect x="36" y="66" width="0" height="0"/></g>
    <image href="/icons/icon-192.png" x="160" y="22" width="38" height="38"/><rect x="156" y="18" width="46" height="46" rx="11" ${RING}/>
    <g fill="#64748b" ${T} text-anchor="middle"><text x="55" y="76">Mail</text><text x="117" y="76">Maps</text><text x="241" y="76">Notes</text></g>
    <text x="179" y="76" fill="#f1f5f9" font-weight="700" text-anchor="middle" ${T}>Blueprint</text>`),
};

const WAIT_MS = 2000, MAX_WAITS = 15;

export function mountInstallPrompt({ win = window, doc = document, getUserId = () => null, isIdle = () => true, delayMs = 2500, now = () => Date.now() } = {}) {
  const nav = win.navigator;
  const mm = (q) => { try { return !!(win.matchMedia && win.matchMedia(q).matches); } catch (e) { return false; } };
  const device = () => classifyDevice({ userAgent: nav.userAgent, platform: nav.platform, maxTouchPoints: nav.maxTouchPoints });
  const installedLaunch = () => isInstalledLaunch({
    displayModeStandalone: ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some((m) => mm(`(display-mode: ${m})`)),
    navigatorStandalone: nav.standalone === true,
  });

  const keyFor = (uid) => INSTALL_STATE_PREFIX + uid;
  const load = (uid) => { try { return readInstallState(win.localStorage.getItem(keyFor(uid))); } catch (e) { return readInstallState(null); } };
  // Chrome only offers its install prompt when the app is not installed, so an offer outranks an old "installed" note (it was uninstalled).
  const current = (uid) => { const s = load(uid); return deferred && s.installedAt ? { ...s, installedAt: null } : s; };
  const save = (uid, s) => { try { win.localStorage.setItem(keyFor(uid), JSON.stringify(s)); } catch (e) { /* private mode: the card just comes back */ } };

  // The browser may offer its install prompt before this file has loaded, so the page
  // catches it from the start (a three-line script in <head>) and hands it over here.
  let deferred = win.__bpInstallPrompt || null;       // the browser's own install prompt, when it offered one
  let nativeDeclined = false;
  let card = null, sheet = null, lastFocus = null, timer = null;

  if (!doc.getElementById('bpi-css')) {
    const st = doc.createElement('style'); st.id = 'bpi-css'; st.textContent = CSS; doc.head.appendChild(st);
  }

  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', onClick); return b; };

  function closeCard() { if (card) { card.remove(); card = null; } }
  function closeSheet() {
    if (!sheet) return;
    sheet.remove(); sheet = null;
    doc.removeEventListener('keydown', onKey, true);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* element gone */ } }
    lastFocus = null;
  }
  function onKey(e) {
    if (!sheet) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
    if (e.key !== 'Tab') return;
    const f = [...sheet.querySelectorAll('button')].filter((b) => !b.disabled);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function markInstalled() {
    const uid = getUserId();
    if (uid) save(uid, withInstalled(load(uid), now()));
    closeCard(); closeSheet(); refreshEntry();
  }

  async function runNative() {
    const ev = deferred; deferred = null; win.__bpInstallPrompt = null;
    if (!ev || typeof ev.prompt !== 'function') { nativeDeclined = true; return renderSheet(); }
    try {
      ev.prompt();
      const choice = await ev.userChoice;
      if (choice && choice.outcome === 'accepted') { markInstalled(); return; }
    } catch (e) { /* treat as declined */ }
    nativeDeclined = true;       // an install event can be used once; offer the menu steps instead
    if (sheet) renderSheet();
  }

  function renderSheet() {
    const g = guideFor({ device: device(), nativeAvailable: !!deferred, nativeDeclined });
    const panel = el('div', 'bpi-panel');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', 'bpi-h');
    const head = el('div', 'bpi-head');
    const h = el('h2', 'bpi-h', g.title); h.id = 'bpi-h';
    const x = btn('bpi-x', '×', closeSheet); x.setAttribute('aria-label', 'Close');
    head.append(h, x);
    panel.append(head, el('p', 'bpi-lead', g.lead));
    if (g.native) panel.append(btn('bpi-primary bpi-done', g.native, runNative));
    if (g.steps.length) {
      const ol = el('ol', 'bpi-steps');
      g.steps.forEach((s, i) => {
        const li = el('li', 'bpi-step');
        const body = el('div'); body.append(el('p', 'bpi-st', s.text)); if (s.detail) body.append(el('p', 'bpi-sd', s.detail));
        li.append(el('span', 'bpi-n', String(i + 1)), body);
        if (s.art && ART_SVG[s.art]) { const a = el('div', 'bpi-art'); a.innerHTML = ART_SVG[s.art](); li.append(a); }
        ol.append(li);
      });
      panel.append(ol);
    }
    panel.append(btn(g.native ? 'bpi-quiet bpi-done' : 'bpi-primary bpi-done', g.native ? 'Not now' : 'Got it', closeSheet));
    if (!sheet) {
      sheet = el('div', 'bpi-sheet');
      sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
      doc.body.appendChild(sheet);
      doc.addEventListener('keydown', onKey, true);
    }
    sheet.replaceChildren(panel);
    (g.native ? panel.querySelector('.bpi-primary') : x).focus({ preventScroll: true });
  }

  function openGuide() {
    if (installedLaunch()) return;
    lastFocus = doc.activeElement;
    nativeDeclined = false;
    renderSheet();
  }

  function dismissCard() {
    const uid = getUserId();
    if (uid) save(uid, withDismissed(load(uid), now()));
    closeCard();
  }

  function showCard(uid) {
    if (card || sheet) return;
    const nativeNow = !!deferred && device().os !== 'ios';
    card = el('section', 'bpi-card'); card.setAttribute('aria-label', 'Add to Home Screen');
    const icon = el('img', 'bpi-icon'); icon.src = '/icons/icon-192.png'; icon.alt = ''; icon.width = 44; icon.height = 44;
    const copy = el('div'); copy.append(el('p', 'bpi-title', INVITE.title), el('p', 'bpi-body', INVITE.body), el('p', 'bpi-hint', INVITE.hint));
    const x = btn('bpi-x', '×', dismissCard); x.setAttribute('aria-label', 'Dismiss');
    const actions = el('div', 'bpi-actions');
    actions.append(
      btn('bpi-primary', nativeNow ? INVITE.add : INVITE.show, () => {
        // Asking for the steps is an answer: do not bring the card back on top of it.
        const id = getUserId(); if (id) save(id, withDismissed(load(id), now()));
        closeCard();
        if (nativeNow) { nativeDeclined = false; runNative(); } else openGuide();
      }),
      btn('bpi-quiet', INVITE.later, dismissCard),
    );
    card.append(icon, copy, x, actions);
    doc.body.appendChild(card);
    save(uid, withShown(load(uid), now()));
  }

  /**
   * Called when a member has just got in. Safe to call as often as the page likes.
   * It waits for a quiet screen rather than competing with whatever the app is
   * already showing (the one-time update notice, the tour, a session), checking
   * every couple of seconds for a little while, then leaves it for the next visit.
   */
  function maybeInvite() {
    const uid = getUserId();
    if (!uid) return;
    if (installedLaunch()) { save(uid, withInstalled(load(uid), now())); refreshEntry(); return; }
    const eligible = () => shouldInvite({
      device: device(), installedLaunch: false, state: current(uid), memberReady: true, now: now(),
      urlClean: !urlCarriesCredential(win.location.search, win.location.hash),
    });
    if (!eligible()) return;
    win.clearTimeout(timer);
    let tries = 0;
    const attempt = () => {
      // The page may have moved on: signed out, signed in as someone else, or installed meanwhile.
      if (getUserId() !== uid || installedLaunch() || !eligible()) return;
      if (isIdle()) { showCard(uid); return; }
      if (++tries < MAX_WAITS) timer = win.setTimeout(attempt, WAIT_MS);
    };
    timer = win.setTimeout(attempt, delayMs);
  }

  function refreshEntry() {
    const row = doc.getElementById('account-install-row');
    if (!row) return;
    const uid = getUserId();
    const installed = uid ? !!current(uid).installedAt : false;
    row.classList.toggle('hidden', !entryAvailable({ installedLaunch: installedLaunch() }) || installed);
  }

  win.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; win.__bpInstallPrompt = e; nativeDeclined = false; refreshEntry(); });
  win.addEventListener('appinstalled', markInstalled);
  const open = doc.getElementById('account-install-open');
  if (open) open.addEventListener('click', openGuide);
  refreshEntry();

  return { maybeInvite, openGuide, refreshEntry, _state: () => ({ card: !!card, sheet: !!sheet, native: !!deferred }) };
}
