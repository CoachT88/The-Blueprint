/**
 * Training Camp, the part that draws it.
 *
 * Decisions and words live in trainingCamp.js (pure, unit tested) and the start
 * date's journey lives in trainingCampSync.js. This file only paints: a compact
 * card in the HQ, a row in Tools, and one roadmap sheet that the card, the row
 * and the one-time welcome all open.
 *
 * ISOLATION. It reads no training data, XP, progression or goals, and nothing it
 * draws changes a prescription. It writes one localStorage key per member
 * (bp_camp_v1_<uid>, see the sync file) and one auth metadata key, and it makes
 * no analytics call. It adds one stylesheet to <head> and one sheet to <body>,
 * fills two slots the page already contains (#hq-camp-slot, #camp-tools-btn)
 * and touches nothing else. Every string is set with textContent. The page
 * loads this with a dynamic import, so if the file ever failed to load the
 * app would start exactly as it did before; the slots simply stay empty.
 *
 * THE FOUR MEMBER-FACING STATES, all from one date:
 *   loading        nothing is drawn (no Day 1 flashes while the server is asked)
 *   Days 1 to 90   the route, the marker, the phase and the next checkpoint
 *   Day 91 onward  Stay Game Ready: the route continues, the count keeps going
 *   welcome        once, on the device that created the date, over the roadmap
 */
import {
  CAMP_PHASES, CAMP_COPY, todayKey, campStatus, routePosition, phaseProgress,
  nextCheckpointText, phaseCountText, welcomeCopy, startLabel,
} from './trainingCamp.js';
import { createCampSync } from './trainingCampSync.js';

const CSS = `
.tc-card,.tc-sheet{font-family:inherit;color:var(--text,#f1f5f9);box-sizing:border-box}
.tc-card *,.tc-sheet *{box-sizing:border-box}
.tc-card{display:block;width:100%;appearance:none;text-align:left;cursor:pointer;background:var(--surface,#111726);border:1px solid var(--border,#253049);
  border-radius:var(--r-lg,20px);padding:14px 14px 12px;margin:0;font:inherit;-webkit-tap-highlight-color:transparent}
.tc-card:active{background:var(--surface-raised,#1a2235)}
.tc-card:focus-visible,.tc-sheet button:focus-visible,#camp-tools-btn:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
.tc-eyebrow{margin:0;font-size:11px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;color:var(--text-secondary,#9aa8bd)}
.tc-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.tc-more{font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-secondary,#9aa8bd);white-space:nowrap}
.tc-field{position:relative;height:108px;margin:8px 0 2px;border-radius:12px;overflow:hidden;border:1px solid var(--border,#253049);
  background:linear-gradient(180deg,rgba(255,255,255,.03),rgba(255,255,255,0)),repeating-linear-gradient(90deg,rgba(245,247,250,.06) 0 1px,transparent 1px 28px),#0d1320}
.tc-field::before,.tc-field::after{content:"";position:absolute;left:0;right:0;height:5px;background:repeating-linear-gradient(90deg,rgba(245,247,250,.16) 0 1px,transparent 1px 7px)}
.tc-field::before{top:0}.tc-field::after{bottom:0}
.tc-route{position:absolute;left:0;right:0;top:58px;height:0;border-top:3px dashed rgba(245,247,250,.62)}
.tc-done{position:absolute;left:0;top:-3px;height:3px;background:rgba(245,247,250,.62)}
.tc-node{position:absolute;top:58px;width:14px;height:14px;margin:-7.5px 0 0 -7px;border-radius:50%;border:3px solid rgba(245,247,250,.62);background:#0d1320}
.tc-node.past{background:rgba(245,247,250,.62)}
.tc-lab{position:absolute;top:80px;transform:translateX(-50%);font-size:11px;font-weight:800;letter-spacing:.08em;color:var(--text-secondary,#9aa8bd);white-space:nowrap}
.tc-lab.first{transform:translateX(-20%)}
.tc-arrow{position:absolute;top:58px;right:7px;width:12px;height:12px;margin-top:-7px;border-right:3px solid rgba(245,247,250,.62);border-top:3px solid rgba(245,247,250,.62);transform:rotate(45deg)}
.tc-marker{position:absolute;top:58px;width:0;height:0}
.tc-dot{position:absolute;left:-10px;top:-10px;width:20px;height:20px;border-radius:50%;background:#F97316;border:3px solid #fff;box-shadow:0 0 0 7px rgba(249,115,22,.22)}
.tc-pill{position:absolute;bottom:22px;white-space:nowrap;background:#F97316;color:#0B0E14;font-size:11px;font-weight:900;letter-spacing:.09em;padding:5px 10px;border-radius:999px;line-height:1.2}
.tc-phase{margin:8px 0 0;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--text,#f1f5f9);text-wrap:balance}
.tc-next{margin:3px 0 0;font-size:14px;color:var(--text,#f1f5f9)}
.tc-next b{font-weight:800}
.tc-cap{margin:6px 0 0;font-size:12px;line-height:1.35;color:var(--text-secondary,#9aa8bd)}
.tc-sheet{position:fixed;inset:0;z-index:var(--z-sheet,300);background:rgba(2,6,23,.8);display:flex;align-items:flex-end;justify-content:center}
.tc-panel{width:100%;max-width:28rem;max-height:90dvh;overflow-y:auto;overscroll-behavior:contain;background:#0f172a;border-top:1px solid rgba(100,116,139,.3);
  border-radius:24px 24px 0 0;padding:0 20px calc(28px + env(safe-area-inset-bottom,0px))}
.tc-bar{position:sticky;top:0;z-index:3;display:flex;align-items:center;justify-content:space-between;background:#0f172a;padding:20px 0 12px}
.tc-x{width:44px;height:44px;margin:-8px -10px -8px 0;display:flex;align-items:center;justify-content:center;border:0;background:none;color:#94a3b8;font-size:24px;line-height:1;cursor:pointer;border-radius:12px}
.tc-welcome h2,.tc-title{margin:0;font-weight:900;font-style:italic;text-transform:uppercase;letter-spacing:-.01em}
.tc-welcome h2{font-size:30px;line-height:1.02;margin-top:6px}
.tc-welcome .tc-eyebrow{color:#F97316}
.tc-welcome p{margin:12px 0 0;font-size:15px;line-height:1.6}
.tc-welcome p.tc-subtle{color:var(--text-secondary,#9aa8bd);font-size:14px}
.tc-where{background:var(--surface,#111726);border:1px solid var(--border,#253049);border-radius:var(--r-lg,20px);padding:16px}
.tc-day{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.tc-day b{font-size:46px;line-height:1;font-weight:900;font-style:italic;letter-spacing:-.02em}
.tc-day span{font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:#F97316}
.tc-where .tc-ph{margin:8px 0 0;font-size:16px;font-weight:800;text-transform:uppercase;letter-spacing:.02em}
.tc-where .tc-nx{margin:4px 0 0;font-size:14px}
.tc-where .tc-began{margin:8px 0 0;font-size:12px;color:var(--text-secondary,#9aa8bd)}
.tc-routeV{position:relative;list-style:none;margin:18px 0 0;padding:0}
.tc-routeV::before{content:"";position:absolute;left:13px;top:10px;bottom:10px;border-left:3px dashed rgba(245,247,250,.62)}
.tc-fill{position:absolute;left:13px;top:10px;width:3px;background:rgba(245,247,250,.62)}
.tc-stop{position:relative;padding:0 0 18px 46px}
.tc-stop:last-child{padding-bottom:6px}
.tc-stop .tc-n{position:absolute;left:5px;top:3px;width:19px;height:19px;border-radius:50%;border:3px solid rgba(245,247,250,.62);background:#0f172a}
.tc-stop.past .tc-n{background:rgba(245,247,250,.62)}
.tc-stop .tc-d{margin:0;font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:var(--text-secondary,#9aa8bd)}
.tc-stop.now .tc-d,.tc-stop.beyond .tc-d{color:#F97316}
.tc-stop h3{margin:2px 0 0;font-size:19px;line-height:1.1;font-weight:900;font-style:italic;text-transform:uppercase}
.tc-stop .tc-w{margin:5px 0 0;font-size:14px;line-height:1.45;color:var(--text-secondary,#9aa8bd)}
.tc-stop .tc-ck{margin:8px 0 0;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase}
.tc-stop .tc-mk{margin:0 0 8px;line-height:0}
.tc-stop .tc-mk span{display:inline-block;background:#F97316;color:#0B0E14;font-size:11px;font-weight:900;letter-spacing:.09em;padding:5px 10px;border-radius:999px;line-height:1.2}
.tc-rmark{position:absolute;left:0;width:0;height:0;z-index:2}
.tc-rmark i{position:absolute;left:-1px;top:-14px;width:28px;height:28px;border-radius:50%;background:#F97316;border:3px solid #fff;box-shadow:0 0 0 8px rgba(249,115,22,.22)}
.tc-elapsed{margin:12px 0 0;font-size:12px;line-height:1.45;color:var(--text-secondary,#9aa8bd)}
.tc-signs{margin-top:18px;background:var(--surface,#111726);border:1px solid var(--border,#253049);border-top:3px solid rgba(245,247,250,.62);border-radius:var(--r-lg,20px);padding:16px}
.tc-signs h4{margin:0;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--text-secondary,#9aa8bd)}
.tc-lead{margin:10px 0 0;font-size:15px;line-height:1.6}
.tc-sl{margin:16px 0 8px;padding-top:14px;border-top:1px solid var(--border,#253049);font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--text-secondary,#9aa8bd)}
.tc-signs ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.tc-signs li{border-left:3px solid var(--accent,#3b82f6);padding:2px 0 2px 12px;font-size:15px;line-height:1.5}
.tc-close{margin:14px 0 0;font-size:16px;font-weight:900;font-style:italic;text-transform:uppercase;line-height:1.2}
.tc-others{margin-top:10px;display:grid;gap:8px}
.tc-others button{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;min-height:52px;padding:6px 16px;background:var(--surface,#111726);
  border:1px solid var(--border,#253049);border-radius:var(--r-md,14px);font:inherit;font-size:13px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--text,#f1f5f9);text-align:left;cursor:pointer}
.tc-others small{display:block;font-size:11px;letter-spacing:.14em;color:var(--text-secondary,#9aa8bd);font-weight:800}
.tc-others i{font-style:normal;color:var(--text-secondary,#9aa8bd);font-size:18px}
.tc-note{margin-top:16px;border:1px solid var(--border,#253049);border-radius:var(--r-lg,20px);padding:14px 16px}
.tc-note p{margin:0}
.tc-note .tc-nh{font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--text-secondary,#9aa8bd)}
.tc-note .tc-nt{margin-top:8px;font-size:13px;line-height:1.55;color:var(--text-secondary,#9aa8bd)}
.tc-go{display:block;width:100%;min-height:48px;margin-top:16px;border:0;border-radius:12px;background:var(--accent-press,#2563eb);color:#fff;font:inherit;font-size:12px;font-weight:900;letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
`;

const STORAGE_PREFIX_GUARD = 'bp_camp_v1_';   // the sync file owns the key; named here only so a grep for the prefix finds both ends

export function mountTrainingCamp(opts) {
  const {
    getUser,            // () => the signed-in auth user, or null
    fetchUser,          // () => Promise<{ ok, user }>: a server read of the auth user
    writeStart,         // (key) => Promise<{ ok, user? }>: updateUser with the one key
    hasHistory,         // () => boolean: has this member trained before (words only)
    isIdle,             // () => boolean: is the HQ on screen with nothing else in the way
    isReady,            // () => boolean: is a confirmed member in, with their data loaded
    onWelcomeClosed,    // () => void: the one-time welcome has just closed, so whatever was waiting behind it can go next
    doc = document,
    win = window,
    storage = win.localStorage,
    now = () => new Date(),
    poll = { waitMs: 1500, maxWaits: 40 },
  } = opts;
  void STORAGE_PREFIX_GUARD;

  if (!doc.getElementById('bptc-css')) {
    const st = doc.createElement('style'); st.id = 'bptc-css'; st.textContent = CSS; doc.head.appendChild(st);
  }

  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  let uid = null, sync = null, state = { status: 'loading', start: null, created: false, pending: false };
  let sheet = null, sheetMode = 'roadmap', selectedPhase = null, sheetKey = '', lastFocus = null, ro = null, welcomeTimer = null;

  /* ── Reading the date ─────────────────────────────────────────────────── */
  function status() {
    if (state.status !== 'ready' || !state.start) return null;
    return campStatus(state.start, todayKey(now()));
  }

  /* ── The compact HQ card ──────────────────────────────────────────────── */
  const NODE_X = [0.07, 0.30, 0.53, 0.76];            // Day 1, 30, 60, 90 across the field
  const BEYOND_X = 0.895;                              // the run-on past Day 90
  const markerX = (day) => {
    const p = routePosition(day);
    if (p >= 3.5) return BEYOND_X;
    const i = Math.min(2, Math.floor(p));
    return NODE_X[i] + (NODE_X[i + 1] - NODE_X[i]) * (p - i);
  };

  function ariaFor(s) {
    const bits = [`Training Camp, Day ${s.day}.`];
    if (s.inCamp) bits.push(`${phaseCountText(s)}, ${CAMP_PHASES[s.phase].title}.`, `Next checkpoint: ${nextCheckpointText(s)}.`);
    else bits.push(`${CAMP_PHASES[3].title}. ${CAMP_COPY.continues} ${CAMP_COPY.keepGoing}`);
    bits.push(CAMP_COPY.elapsedShort, 'Open the full roadmap.');
    return bits.join(' ');
  }

  function fitPill(field) {
    const m = field.querySelector('.tc-marker'), pill = m && m.querySelector('.tc-pill');
    if (!pill || !field.clientWidth) return;
    const w = pill.offsetWidth, x = m.offsetLeft, lo = 6, hi = field.clientWidth - 6 - w;
    pill.style.left = (Math.min(Math.max(x - w / 2, lo), hi) - x) + 'px';
  }

  function buildCard(s) {
    const card = el('button', 'tc-card'); card.type = 'button';
    card.id = 'camp-card';
    card.setAttribute('aria-label', ariaFor(s));
    const head = el('div', 'tc-head');
    head.append(el('p', 'tc-eyebrow', CAMP_COPY.heading), el('span', 'tc-more', CAMP_COPY.fullRoadmap + ' ›'));
    const field = el('div', 'tc-field'); field.setAttribute('aria-hidden', 'true');
    const x = markerX(s.day);
    const route = el('div', 'tc-route'); const done = el('div', 'tc-done'); done.style.width = (x * 100) + '%'; route.append(done);
    field.append(route);
    const addNode = (frac, label, past, first) => {
      const n = el('i', 'tc-node' + (past ? ' past' : '')); n.style.left = (frac * 100) + '%';
      const l = el('span', 'tc-lab' + (first ? ' first' : ''), label); l.style.left = (frac * 100) + '%';
      field.append(n, l);
    };
    addNode(NODE_X[0], 'DAY 1', true, true);
    [30, 60, 90].forEach((c, i) => addNode(NODE_X[i + 1], 'DAY ' + c, s.day > c, false));
    field.append(el('i', 'tc-arrow'));
    const marker = el('div', 'tc-marker'); marker.style.left = (x * 100) + '%';
    marker.append(el('i', 'tc-dot'), el('span', 'tc-pill', `${CAMP_COPY.hereTag} · DAY ${s.day}`));
    field.append(marker);
    card.append(head, field);
    if (s.inCamp) {
      card.append(el('p', 'tc-phase', `${phaseCountText(s)} · ${CAMP_PHASES[s.phase].title}`));
      const next = el('p', 'tc-next');
      next.append(doc.createTextNode(s.checkpointToday ? 'Checkpoint: ' : 'Next checkpoint: '), el('b', null, nextCheckpointText(s)));
      card.append(next);
    } else {
      card.append(el('p', 'tc-phase', CAMP_PHASES[3].title));
      const next = el('p', 'tc-next'); next.append(doc.createTextNode(CAMP_COPY.continues + ' '), el('b', null, CAMP_COPY.keepGoing));
      card.append(next);
    }
    card.append(el('p', 'tc-cap', CAMP_COPY.elapsedShort));
    card.addEventListener('click', () => openSheet('roadmap'));
    return { card, field };
  }

  function renderCard() {
    const slot = doc.getElementById('hq-camp-slot');
    const row = doc.getElementById('camp-tools-btn');
    const s = status();
    if (!s) {
      if (slot) { slot.replaceChildren(); slot.classList.add('hidden'); }
      if (row) row.classList.add('hidden');
      return;
    }
    if (slot) {
      const { card, field } = buildCard(s);
      slot.replaceChildren(card);
      slot.classList.remove('hidden');
      fitPill(field);
      if (typeof win.ResizeObserver === 'function') {
        if (ro) ro.disconnect();
        ro = new win.ResizeObserver(() => fitPill(field));
        ro.observe(field);
      }
    }
    if (row) {
      const sub = doc.getElementById('camp-tools-sub');
      if (sub) sub.textContent = `Your roadmap · Day ${s.day}`;
      row.classList.remove('hidden');
    }
  }

  /* ── The roadmap sheet ────────────────────────────────────────────────── */
  function closeSheet() {
    if (!sheet) return;
    const wasWelcome = sheetMode === 'welcome';
    sheet.remove(); sheet = null; sheetMode = 'roadmap'; selectedPhase = null; sheetKey = '';
    doc.removeEventListener('keydown', onKey, true);
    win.removeEventListener('resize', placeMarker);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* element gone */ } }
    lastFocus = null;
    if (wasWelcome && onWelcomeClosed) { try { onWelcomeClosed(); } catch (e) { /* a neighbour's hook must never break this one */ } }
  }
  function onKey(e) {
    if (!sheet) return;
    if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
    if (e.key !== 'Tab') return;
    const f = [...sheet.querySelectorAll('button')].filter((b) => !b.disabled);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1], active = doc.activeElement;
    if (!f.includes(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }   // focus is on the dialog itself, or has strayed
    else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }

  /** Put the vertical marker a proportional way down the current phase's block. Needs layout, so it runs after the sheet is in the page. */
  function placeMarker() {
    if (!sheet) return;
    const route = sheet.querySelector('.tc-routeV'), mk = sheet.querySelector('.tc-rmark'), fill = sheet.querySelector('.tc-fill');
    const s = status();
    if (!route || !mk || !fill || !s) return;
    const stops = [...route.querySelectorAll('.tc-stop')];
    const top = (n) => n.offsetTop + 13;
    const cur = stops[s.phase], nxt = stops[s.phase + 1];
    const y = nxt ? top(cur) + (top(nxt) - top(cur)) * phaseProgress(s.day) : top(cur) + 6;
    mk.style.top = y + 'px';
    fill.style.height = Math.max(0, y - 10) + 'px';
  }

  function detailBox(p) {
    const ph = CAMP_PHASES[p];
    const box = el('section', 'tc-signs'); box.setAttribute('aria-labelledby', 'tc-detail-h');
    const h = el('h4', null, `${ph.days} · ${ph.title}`); h.id = 'tc-detail-h';
    box.append(h, el('p', 'tc-lead', ph.lead));
    if (ph.signs.length) {
      box.append(el('p', 'tc-sl', CAMP_COPY.signsLabel));
      const ul = el('ul'); ph.signs.forEach((t) => ul.append(el('li', null, t))); box.append(ul);
    }
    if (ph.close) box.append(el('p', 'tc-close', ph.close));
    return box;
  }

  function renderSheet(focus) {
    const s = status();
    if (!s) { closeSheet(); return; }
    if (selectedPhase === null) selectedPhase = s.phase;
    const panel = el('div', 'tc-panel');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', 'tc-sheet-h');
    const bar = el('div', 'tc-bar');
    const t = el('p', 'tc-eyebrow', CAMP_COPY.heading); t.id = 'tc-sheet-h'; t.style.color = 'var(--text,#f1f5f9)';
    const x = el('button', 'tc-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close Training Camp');
    x.addEventListener('click', closeSheet);
    bar.append(t, x);
    panel.append(bar);

    if (sheetMode === 'welcome') {
      const w = welcomeCopy({ hasHistory: !!hasHistory() });
      const wel = el('div', 'tc-welcome');
      wel.append(el('p', 'tc-eyebrow', w.eyebrow), el('h2', null, w.heading), el('p', null, w.lead), el('p', 'tc-subtle', w.sub));
      panel.append(wel);
    }

    const where = el('div', 'tc-where'); if (sheetMode === 'welcome') where.style.marginTop = '16px';
    const day = el('div', 'tc-day'); day.append(el('b', null, 'DAY ' + s.day), el('span', null, s.inCamp ? phaseCountText(s) : CAMP_PHASES[3].days));
    where.append(day, el('p', 'tc-ph', CAMP_PHASES[s.phase].title));
    const nx = el('p', 'tc-nx');
    if (s.inCamp) nx.append(doc.createTextNode(s.checkpointToday ? 'Checkpoint: ' : 'Next checkpoint: '), el('b', null, nextCheckpointText(s)));
    else nx.append(doc.createTextNode(CAMP_COPY.continues + ' '), el('b', null, CAMP_COPY.keepGoing));
    where.append(nx, el('p', 'tc-began', startLabel(state.start)));
    panel.append(where);

    const route = el('ol', 'tc-routeV');
    route.append(el('div', 'tc-fill'));
    CAMP_PHASES.forEach((ph, i) => {
      const li = el('li', 'tc-stop' + (i < s.phase ? ' past' : '') + (i === s.phase ? ' now' : '') + (i === 3 ? ' beyond' : ''));
      li.append(el('i', 'tc-n'));
      if (i === s.phase) { const mk = el('p', 'tc-mk'); mk.append(el('span', null, `${CAMP_COPY.hereTag} · DAY ${s.day}`)); li.append(mk); }
      li.append(el('p', 'tc-d', ph.days), el('h3', null, ph.title), el('p', 'tc-w', ph.teaser));
      if (ph.checkpoint) li.append(el('p', 'tc-ck', `Checkpoint · ${ph.checkpoint}`));
      route.append(li);
    });
    const rmark = el('div', 'tc-rmark'); rmark.append(el('i')); route.append(rmark);
    panel.append(route, el('p', 'tc-elapsed', CAMP_COPY.elapsedFull));

    panel.append(detailBox(selectedPhase));
    const others = el('div', 'tc-others');
    [0, 1, 2].filter((i) => i !== selectedPhase).forEach((i) => {
      const b = el('button'); b.type = 'button';
      const label = el('span'); label.append(el('small', null, CAMP_PHASES[i].days), doc.createTextNode(CAMP_PHASES[i].title));
      b.append(label, el('i', null, '›'));
      b.setAttribute('aria-label', `${CAMP_PHASES[i].days}, ${CAMP_PHASES[i].title}. Show this phase.`);
      b.addEventListener('click', () => { selectedPhase = i; renderSheet('detail'); });
      others.append(b);
    });
    if (selectedPhase !== 3 && s.phase === 3) {
      const b = el('button'); b.type = 'button';
      const label = el('span'); label.append(el('small', null, CAMP_PHASES[3].days), doc.createTextNode(CAMP_PHASES[3].title));
      b.append(label, el('i', null, '›'));
      b.setAttribute('aria-label', `${CAMP_PHASES[3].days}, ${CAMP_PHASES[3].title}. Show this phase.`);
      b.addEventListener('click', () => { selectedPhase = 3; renderSheet('detail'); });
      others.append(b);
    }
    if (others.childNodes.length) panel.append(others);

    const note = el('div', 'tc-note');
    note.append(el('p', 'tc-nh', CAMP_COPY.note.label), el('p', 'tc-nt', CAMP_COPY.note.text));
    panel.append(note);

    if (sheetMode === 'welcome') {
      const go = el('button', 'tc-go', welcomeCopy({ hasHistory: !!hasHistory() }).button); go.type = 'button';
      go.addEventListener('click', closeSheet);
      panel.append(go);
    }

    if (!sheet) {
      sheet = el('div', 'tc-sheet'); sheet.id = 'camp-modal';
      sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
      doc.body.appendChild(sheet);
      doc.addEventListener('keydown', onKey, true);
      win.addEventListener('resize', placeMarker);
    }
    const scroll = sheet.firstChild ? sheet.firstChild.scrollTop : 0;
    sheet.replaceChildren(panel);
    sheetKey = `${state.start}|${s.day}`;
    placeMarker();
    if (focus === 'detail') {
      // A phase was chosen from the list below: show it, and move focus to it so it is announced.
      const h = panel.querySelector('#tc-detail-h');
      if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); h.scrollIntoView({ block: 'start' }); }
    } else if (focus === 'close') {
      // A welcome that opens by itself puts focus on the dialog, not on a button, so no ring appears on a screen nobody has touched yet.
      if (sheetMode === 'welcome') { panel.tabIndex = -1; panel.style.outline = 'none'; panel.focus({ preventScroll: true }); }
      else x.focus({ preventScroll: true });
    } else if (scroll) {
      panel.scrollTop = scroll;
    }
  }

  /** Re-draw an open sheet only when what it says has changed (a new day, a corrected date). */
  function syncSheet() {
    if (!sheet) return;
    const s = status();
    if (!s) { closeSheet(); return; }
    if (sheetKey !== `${state.start}|${s.day}`) renderSheet();
  }

  function openSheet(mode) {
    const s = status();
    if (!s) return false;
    if (sheet) closeSheet();
    lastFocus = doc.activeElement;
    sheetMode = mode === 'welcome' ? 'welcome' : 'roadmap';
    selectedPhase = null;
    renderSheet('close');
    return true;
  }

  /* ── The one-time welcome ─────────────────────────────────────────────── */
  function maybeWelcome() {
    if (!sync || !state.created || state.status !== 'ready' || !sync.welcomePending()) return;
    const mine = uid;
    win.clearTimeout(welcomeTimer);
    let tries = 0;
    const attempt = () => {
      if (uid !== mine || !sync || !sync.welcomePending()) return;        // signed out, switched, or already shown
      if (sheet) return;
      if (isIdle()) { sync.noteWelcomed(); openSheet('welcome'); return; }
      if (++tries < poll.maxWaits) welcomeTimer = win.setTimeout(attempt, poll.waitMs);
    };
    welcomeTimer = win.setTimeout(attempt, 400);
  }

  /* ── Lifecycle ────────────────────────────────────────────────────────── */
  function onState(next) {
    state = next;
    renderCard();
    syncSheet();
    maybeWelcome();
  }

  function signedIn(user) {
    if (!user || !user.id) return;
    if (uid === user.id && sync) { sync.reconcile('open'); return; }
    signedOut();
    uid = user.id;
    state = { status: 'loading', start: null, created: false, pending: false };
    sync = createCampSync({
      uid,
      now,
      getSessionUser: () => { const u = getUser(); return u && u.id === uid ? u : null; },
      fetchUser: () => fetchUser(),
      writeStart: (key) => writeStart(key),
      storage,
      onState,
    });
    sync.reconcile('open');
  }

  function signedOut() {
    win.clearTimeout(welcomeTimer);
    if (sync) sync.dispose();
    sync = null; uid = null;
    state = { status: 'loading', start: null, created: false, pending: false };
    closeSheet();
    if (ro) { ro.disconnect(); ro = null; }
    renderCard();
  }

  /** Re-paint from the clock (a new day may have started) and retry anything waiting. Called whenever the HQ draws. */
  function refresh() {
    if (!sync) return;
    renderCard();
    syncSheet();
    maybeWelcome();
  }

  win.addEventListener('pageshow', () => { if (sync) sync.reconcile('resume').then(refresh); });
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible' && sync) sync.reconcile('resume').then(refresh); });
  win.addEventListener('online', () => { if (sync) sync.reconcile('online'); });

  const toolsBtn = doc.getElementById('camp-tools-btn');
  if (toolsBtn) toolsBtn.addEventListener('click', () => openSheet('roadmap'));

  // The member may already be in by the time this file arrives.
  if (isReady && isReady()) signedIn(getUser());

  return {
    signedIn, signedOut, refresh, closeSheet,
    open: () => openSheet('roadmap'),
    _state: () => ({ uid, state: { ...state }, sheet: !!sheet, sheetMode, status: status() }),
  };
}
