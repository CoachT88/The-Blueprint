import { describe, test, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { openApp, authSignIn, authSignOut } from './harness.js';

/**
 * Training Camp in the real app: the HQ card, the Tools entry, the roadmap
 * sheet, and the start date that sits under all of them.
 *
 * WHAT IS EMULATED. The browser is Chromium at a phone width, the clock is
 * Playwright's, and Supabase is the harness stub. Two "devices" are two
 * separate browsers that share one Node-side stand-in for the auth server, so
 * a read on one sees a write from the other. WHAT IS NOT PROVEN HERE: GoTrue's
 * own behaviour (that updateUser merges the top-level keys of `data`, which is
 * what the existing preferred-name code already relies on), real network loss
 * on a phone, and real iOS or Android rendering. Those are on the manual
 * checklist in the report.
 */

const NOON = (iso) => new Date(`${iso}T12:00:00Z`);
const KEY = 'training_camp_start';
const FLAGS = ['bp_welcomed_', 'bp_onboarded_', 'bp_tour_done_', 'bp_update_notice_v1_'];

const EVERY_DAY = ['length', 'length', 'length', 'length', 'length', 'length', 'length'];
const established = (over = {}) => ({
  id: 'x',
  schedule: [...EVERY_DAY],
  completed_days: [false, false, false, false, false, false, false],
  session_log: [{ date: new Date(Date.now() - 2 * 86400000).toISOString(), routineType: 'length', duration: 30 }],
  all_time_session_count: 40,
  first_session_date: '2025-01-01T00:00:00.000Z',
  primary_goal: 'all',
  pelvic_profile: 'standard',
  pelvic_screen_date: '2025-01-01',
  progression_ledger: [],
  ...over,
});

/** The member is past the welcome gate, onboarding, the tour and the update notice, as a settled member is. */
const settle = (page, id, { updateNotice = true } = {}) => page.evaluate(({ id, FLAGS, updateNotice }) => {
  for (const f of FLAGS) { if (f === 'bp_update_notice_v1_' && !updateNotice) continue; localStorage.setItem(f + id, '1'); }
}, { id, FLAGS, updateNotice });

const join = async (app, { id = 'U1', meta = {}, row = null, updateNotice = true } = {}) => {
  await settle(app.page, id, { updateNotice });
  await authSignIn(app.page, { id, email: `${id.toLowerCase()}@example.com`, row, user_metadata: meta });
};

const card = (page) => page.evaluate(() => {
  const c = document.getElementById('camp-card'), slot = document.getElementById('hq-camp-slot');
  return {
    shown: !!c && !slot.classList.contains('hidden') && c.getBoundingClientRect().height > 0,
    text: c ? c.textContent : null,
  };
});
/** The day the marker says, read from the marker itself: the card also lists DAY 1, 30, 60 and 90 as stops, so a text match on the card is ambiguous. */
const dayOf = (page) => page.evaluate(() => {
  const p = document.querySelector('#camp-card .tc-pill');
  const m = p && /DAY (\d+)$/.exec(p.textContent);
  return m ? Number(m[1]) : null;
});
const camp = (page) => page.evaluate(() => window.BPCamp._state());
const payloads = (page) => page.evaluate(() => window.__updateUserPayloads || []);
const sheet = (page) => page.evaluate(() => {
  const s = document.getElementById('camp-modal');
  if (!s) return null;
  const now = s.querySelector('.tc-stop.now');
  return {
    text: s.textContent,
    day: (s.querySelector('.tc-day b') || {}).textContent,
    nowTitle: now ? now.querySelector('h3').textContent : null,
    marker: (s.querySelector('.tc-mk') || {}).textContent || null,
    detail: (s.querySelector('#tc-detail-h') || {}).textContent || null,
    dialog: !!s.querySelector('[role="dialog"][aria-modal="true"]'),
  };
});
const setDay = async (page, iso) => { await page.clock.setFixedTime(NOON(iso)); await page.evaluate(() => window.BPCamp.refresh()); };
const addDays = (iso, n) => new Date(NOON(iso).getTime() + n * 86400000).toISOString().slice(0, 10);
const ready = (page) => page.waitForFunction(() => window.BPCamp && window.BPCamp._state().state.status === 'ready', null, { timeout: 15_000 });

/* ── An existing member, start date already on the account ───────────────── */

describe('Training Camp for a member whose start date is already on the account', () => {
  let app;
  const START = '2027-01-05';
  beforeAll(async () => {
    app = await openApp({ row: null, clock: NOON('2027-01-22') });
    await join(app, { id: 'EX1', meta: { preferred_name: 'Marcus', [KEY]: START }, row: established() });
    await ready(app.page);
  }, 120_000);
  afterAll(async () => { await app.close(); });

  test('the HQ card shows the day, the phase, the next checkpoint and what the marker means', async () => {
    const c = await card(app.page);
    expect(c.shown).toBe(true);
    expect(c.text).toMatch(/DAY 18/);
    expect(c.text).toMatch(/Phase 1 of 3 · Establish Your Foundation/);
    expect(c.text).toMatch(/Next checkpoint: Day 30 · 12 days to go/);
    expect(c.text).toMatch(/Days since you began, not sessions completed\./);
    for (const label of ['DAY 1', 'DAY 30', 'DAY 60', 'DAY 90']) expect(c.text).toContain(label);
  });

  test('it sits in the HQ after the week strip and before anything below it, in the app\'s own font', async () => {
    const r = await app.page.evaluate(() => {
      const idx = (id) => [...document.getElementById('step-0').querySelectorAll('[id]')].findIndex((n) => n.id === id);
      const body = getComputedStyle(document.body).fontFamily, c = getComputedStyle(document.getElementById('camp-card')).fontFamily;
      return { week: idx('hq-week-card'), camp: idx('hq-camp-slot'), nudge: idx('hq-nudge-band'), body, c };
    });
    expect(r.camp).toBeGreaterThan(r.week);
    expect(r.nudge).toBeGreaterThan(r.camp);
    expect(r.c).toBe(r.body);
  });

  test('an account that already has a date writes nothing, and a returning member is not welcomed again', async () => {
    expect(await payloads(app.page)).toEqual([]);
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    expect((await camp(app.page)).state.created).toBe(false);
  });

  test('the Tools entry is there for good, reads "Your roadmap · Day N", and opens the full roadmap', async () => {
    await app.page.evaluate(() => document.getElementById('hq-tools-btn').click());
    const row = app.page.locator('#camp-tools-btn');
    await expect.poll(() => row.isVisible()).toBe(true);
    expect(await app.page.locator('#camp-tools-sub').textContent()).toBe('Your roadmap · Day 18');
    await row.click();
    await expect.poll(() => app.page.locator('#camp-modal').count()).toBe(1);
    const s = await sheet(app.page);
    expect(s.dialog).toBe(true);
    expect(s.day).toBe('DAY 18');
    expect(s.nowTitle).toBe('Establish Your Foundation');
    await app.page.evaluate(() => window.BPCamp.closeSheet());
    await app.page.evaluate(() => goToStep(0));
  });

  test('the full roadmap names the same checkpoints as the storefront and lists Physical and Both signs without tags', async () => {
    await app.page.locator('#camp-card').click();
    await expect.poll(() => app.page.locator('#camp-modal').count()).toBe(1);
    const s = await sheet(app.page);
    for (const t of ['Establish Your Foundation', 'Find Your Rhythm', 'Build Your Game', 'Stay Game Ready']) expect(s.text).toContain(t);
    for (const t of ['Checkpoint · Day 30', 'Checkpoint · Day 60', 'Checkpoint · Day 90']) expect(s.text).toContain(t);
    expect(s.text).toContain('Possible signs of progress to look for');
    expect(s.text).toContain('Better hip mobility, and possibly more comfortable movement during sex.');      // Physical
    await app.page.locator('#camp-modal .tc-others button', { hasText: 'Build Your Game' }).click();
    expect((await sheet(app.page)).text).toContain('Greater ejaculatory control, which may help some men last longer.');   // Both
    const tags = await app.page.evaluate(() => [...document.querySelectorAll('#camp-modal *')]
      .filter((n) => /^(Physical|Both|Mental)$/i.test(n.textContent.trim())).length);
    expect(tags).toBe(0);
    expect(s.text).not.toContain('\u2014');
    expect(s.text).toContain('It isn\'t a measure of sessions completed or a promise of results.');
  });

  test('another phase can be chosen; it takes focus so it is announced, and the current one stays marked', async () => {
    const before = await sheet(app.page);
    await app.page.locator('#camp-modal .tc-others button').first().click();
    const after = await sheet(app.page);
    expect(after.detail).not.toBe(before.detail);
    expect(after.nowTitle).toBe('Establish Your Foundation');
    expect(await app.page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('tc-detail-h');
  });

  test('Escape closes it and focus goes back to the card; the scrim and the × close it too', async () => {
    await app.page.keyboard.press('Escape');
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    expect(await app.page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('camp-card');
    await app.page.locator('#camp-card').click();
    await app.page.locator('#camp-modal .tc-x').click();
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    await app.page.locator('#camp-card').click();
    await app.page.mouse.click(195, 6);
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
  });

  test('Tab stays inside the open roadmap', async () => {
    await app.page.locator('#camp-card').click();
    for (let i = 0; i < 14; i++) {
      await app.page.keyboard.press('Tab');
      expect(await app.page.evaluate(() => !!document.activeElement.closest('#camp-modal')), `Tab ${i}`).toBe(true);
    }
    await app.page.keyboard.press('Shift+Tab');
    expect(await app.page.evaluate(() => !!document.activeElement.closest('#camp-modal'))).toBe(true);
    await app.page.keyboard.press('Escape');
  });

  test('a new day re-draws the card and an open roadmap by itself', async () => {
    await app.page.locator('#camp-card').click();
    expect((await sheet(app.page)).day).toBe('DAY 18');
    await setDay(app.page, '2027-01-23');
    expect((await sheet(app.page)).day).toBe('DAY 19');
    expect(await dayOf(app.page)).toBe(19);
    await app.page.evaluate(() => window.BPCamp.closeSheet());
    await setDay(app.page, '2027-01-22');
  });

  /* Every checkpoint boundary. Day N is the start date plus N-1 calendar days, so the checkpoint day itself is
     "today", the day after is the next phase, and nothing past Day 90 is ever "complete". */
  const BOUNDARIES = [
    // day, phase title, count text, checkpoint line (null = none)
    [1,   'Establish Your Foundation', 'Phase 1 of 3', 'Day 30 · 29 days to go'],
    [2,   'Establish Your Foundation', 'Phase 1 of 3', 'Day 30 · 28 days to go'],
    [29,  'Establish Your Foundation', 'Phase 1 of 3', 'Day 30 is tomorrow'],
    [30,  'Establish Your Foundation', 'Phase 1 of 3', 'Day 30 is today'],
    [31,  'Find Your Rhythm',          'Phase 2 of 3', 'Day 60 · 29 days to go'],
    [59,  'Find Your Rhythm',          'Phase 2 of 3', 'Day 60 is tomorrow'],
    [60,  'Find Your Rhythm',          'Phase 2 of 3', 'Day 60 is today'],
    [61,  'Build Your Game',           'Phase 3 of 3', 'Day 90 · 29 days to go'],
    [89,  'Build Your Game',           'Phase 3 of 3', 'Day 90 is tomorrow'],
    [90,  'Build Your Game',           'Phase 3 of 3', 'Day 90 is today'],
    [91,  'Stay Game Ready',           null,           null],
    [92,  'Stay Game Ready',           null,           null],
    [104, 'Stay Game Ready',           null,           null],
    [400, 'Stay Game Ready',           null,           null],
  ];
  test.each(BOUNDARIES)('Day %i: card and roadmap say %s', async (day, title, count, next) => {
    await setDay(app.page, addDays(START, day - 1));
    const c = await card(app.page);
    expect(await dayOf(app.page)).toBe(day);
    expect(c.text).toContain(title);
    if (count) {
      expect(c.text).toContain(count);
      expect(c.text).toContain(next);
      expect(c.text).not.toMatch(/Stay Game Ready|continues/i);
    } else {
      // Past Day 90 the count keeps going, and nothing says the journey is finished.
      expect(c.text).toMatch(/Your route continues\. Keep going\./);
      expect(c.text).not.toMatch(/days to go|Next checkpoint|\bcomplete\b|finished|graduat|\bdone\b/i);
    }
    await app.page.evaluate(() => window.BPCamp.open());
    const s = await sheet(app.page);
    expect(s.day).toBe(`DAY ${day}`);
    expect(s.nowTitle).toBe(title);
    expect(s.marker).toContain(`DAY ${day}`);
    if (day >= 91) {
      expect(s.text).toContain('The Bedroom Athlete mentality is a lifestyle.');
      expect(s.text).not.toMatch(/\bcomplete\b|finished|graduat/i);
    }
    await app.page.evaluate(() => window.BPCamp.closeSheet());
    expect(await payloads(app.page)).toEqual([]);
  });

  test('the date is never moved by a later day: it is still the one on the account', async () => {
    await setDay(app.page, '2027-01-22');
    expect((await camp(app.page)).state.start).toBe(START);
  });

  test.each([320, 390, 430])('at %ipx wide nothing scrolls sideways and the marker stays inside the route', async (w) => {
    await app.page.setViewportSize({ width: w, height: 844 });
    for (const iso of ['2027-01-05', '2027-01-22', '2027-02-03', '2027-04-05', '2027-04-19']) {
      await setDay(app.page, iso);
      const m = await app.page.evaluate(() => {
        const c = document.getElementById('camp-card').getBoundingClientRect();
        const f = document.querySelector('#camp-card .tc-field').getBoundingClientRect();
        const p = document.querySelector('#camp-card .tc-pill').getBoundingClientRect();
        return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
                 cl: c.left, cr: c.right, fl: f.left, fr: f.right, pl: p.left, pr: p.right };
      });
      expect(m.sw, `${w} ${iso}`).toBeLessThanOrEqual(m.cw);
      expect(m.cl).toBeGreaterThanOrEqual(0);
      expect(m.cr).toBeLessThanOrEqual(m.cw);
      expect(m.pl, `pill ${w} ${iso}`).toBeGreaterThanOrEqual(m.fl - 1);
      expect(m.pr, `pill ${w} ${iso}`).toBeLessThanOrEqual(m.fr + 1);
    }
    await app.page.evaluate(() => window.BPCamp.open());
    const o = await app.page.evaluate(() => {
      const p = document.querySelector('#camp-modal .tc-panel');
      return { over: p.scrollWidth > p.clientWidth, w: p.getBoundingClientRect().width, vw: innerWidth };
    });
    expect(o.over).toBe(false);
    expect(o.w).toBeLessThanOrEqual(o.vw);
    await app.page.evaluate(() => window.BPCamp.closeSheet());
    await app.page.setViewportSize({ width: 390, height: 844 });
    await setDay(app.page, '2027-01-22');
  });

  test('no console or page errors across all of it', () => {
    expect(app.errors).toEqual([]);
  });
});

describe('Training Camp with reduced motion', () => {
  let app;
  beforeAll(async () => {
    app = await openApp({ row: null, clock: NOON('2027-01-22') });
    await app.page.emulateMedia({ reducedMotion: 'reduce' });
    await join(app, { id: 'RM1', meta: { [KEY]: '2027-01-05' }, row: established() });
    await ready(app.page);
    await app.page.waitForTimeout(600);
  }, 120_000);
  afterAll(async () => { await app.close(); });

  test('the card is on screen and fully visible, and the roadmap opens without an entrance animation', async () => {
    const r = await app.page.evaluate(() => {
      const slot = document.getElementById('hq-camp-slot'), card = document.getElementById('camp-card');
      const s = getComputedStyle(slot), b = card.getBoundingClientRect();
      return { opacity: parseFloat(s.opacity), shown: s.display !== 'none' && b.width > 0 && b.height > 0 };
    });
    expect(r.shown).toBe(true);
    expect(r.opacity).toBeGreaterThan(0.9);
    await app.page.evaluate(() => window.BPCamp.open());
    const anim = await app.page.evaluate(() => {
      const st = getComputedStyle(document.querySelector('#camp-modal .tc-panel'));
      return { name: st.animationName, dur: parseFloat(st.animationDuration) };
    });
    expect(anim.name === 'none' || anim.dur <= 0.001).toBe(true);
    await app.page.evaluate(() => window.BPCamp.closeSheet());
  });
});

/* ── Day 1: the first time a member is seen ──────────────────────────────── */

describe('Day 1, and the one welcome', () => {
  let app;
  beforeEach(async () => { app = await openApp({ row: null, clock: NOON('2027-01-22') }); }, 120_000);
  afterEach(async () => { await app.close(); });

  test('a brand-new member starts at Day 1 today, writes exactly one key, and is welcomed once', async () => {
    await join(app, { id: 'NEW1', meta: { preferred_name: 'Marcus' }, row: null });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2027-01-22');
    expect(await payloads(app.page)).toEqual([{ [KEY]: '2027-01-22' }]);
    expect(await dayOf(app.page)).toBe(1);
    await expect.poll(() => app.page.locator('#camp-modal').count(), { timeout: 8_000 }).toBe(1);
    const s = await sheet(app.page);
    expect(s.text).toContain('Welcome to Day 1 of Training Camp.');
    expect(s.text).toContain('Every session you complete builds your history');
    expect(s.text).not.toContain('all still here');
    expect(s.day).toBe('DAY 1');
    expect(await app.page.evaluate(() => document.activeElement && document.activeElement.className)).not.toContain('tc-x');
    await app.page.locator('#camp-modal .tc-go').click();
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    // The same device signing out and back in is not welcomed twice, and writes nothing new.
    await authSignOut(app.page);
    await authSignIn(app.page, { id: 'NEW1', email: 'new1@example.com', row: null, user_metadata: { preferred_name: 'Marcus', [KEY]: '2027-01-22' } });
    await app.page.waitForTimeout(2_500);
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    expect((await payloads(app.page)).length).toBe(1);
  });

  test('an existing member with history is told their training is still here, and none of it is touched', async () => {
    const row = established();
    const before = await app.page.evaluate(() => JSON.stringify(window.__rowsByUser));
    await join(app, { id: 'OLD1', meta: { preferred_name: 'Marcus' }, row });
    await ready(app.page);
    const seeded = await app.page.evaluate(() => JSON.stringify({
      log: persisted.sessionLog, n: persisted.allTimeSessionCount, ledger: persisted.progressionLedger, goal: persisted.primaryGoal,
    }));
    expect(seeded).toContain('40');                        // the seeded history really is there to be compared
    await expect.poll(() => app.page.locator('#camp-modal').count(), { timeout: 8_000 }).toBe(1);
    const s = await sheet(app.page);
    expect(s.text).toContain('Your training history, goals and progress are all still here.');
    expect(s.text).toContain('your sessions stay exactly as they are.');
    expect(s.text).not.toMatch(/erased|reset|start over|fresh start/i);
    expect(s.day).toBe('DAY 1');
    // Training Camp added a key to the account and wrote nothing to the training row.
    expect(await payloads(app.page)).toEqual([{ [KEY]: '2027-01-22' }]);
    const writes = await app.page.evaluate(() => window.__writes.map((w) => JSON.stringify(w)));
    for (const w of writes) expect(w).not.toMatch(/camp/i);
    expect(await app.page.evaluate(() => Object.keys(persisted).filter((k) => /camp/i.test(k)))).toEqual([]);
    const after = await app.page.evaluate(() => JSON.stringify({
      log: persisted.sessionLog, n: persisted.allTimeSessionCount, ledger: persisted.progressionLedger, goal: persisted.primaryGoal,
    }));
    expect(after).toBe(seeded);
    expect(before).toBeTruthy();
    expect(await app.page.evaluate(() => EQ_SESSIONS_ENABLED === false && EXTRA_SESSIONS_ENABLED === false)).toBe(true);
  });

  test('the welcome waits behind the App Update notice and appears after it is dismissed', async () => {
    await join(app, { id: 'OLD2', row: established(), updateNotice: false });
    await ready(app.page);
    await app.page.waitForTimeout(2_500);
    expect(await app.page.locator('#update-notice-modal').isVisible()).toBe(true);
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    await app.page.evaluate(() => dismissUpdateNotice());
    await expect.poll(() => app.page.locator('#camp-modal').count(), { timeout: 8_000 }).toBe(1);
  });

  test('the start date is the member\'s own calendar day, not the UTC day', async () => {
    await app.close();
    // 20:00 UTC on Jan 22 is already Jan 23 in Auckland.
    app = await openApp({ row: null, clock: new Date('2027-01-22T20:00:00Z'), timezoneId: 'Pacific/Auckland' });
    await join(app, { id: 'NZ1', row: null });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2027-01-23');
    expect(await dayOf(app.page)).toBe(1);
  });

  test('launch day for a member west of UTC: it is still 31 December where they are, and that is their Day 1, kept on every reopen', async () => {
    await app.close();
    // 03:00 UTC on 1 January is 19:00 on 31 December in Los Angeles.
    app = await openApp({ row: null, clock: new Date('2027-01-01T03:00:00Z'), timezoneId: 'America/Los_Angeles' });
    await join(app, { id: 'LA1', row: null });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2026-12-31');
    expect(await dayOf(app.page)).toBe(1);
    expect(await payloads(app.page)).toEqual([{ [KEY]: '2026-12-31' }]);
    // Reopened: the same date is read back as valid, and nothing is written again.
    await app.page.evaluate(() => { window.BPCamp.signedOut(); window.BPCamp.signedIn(currentUser); });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2026-12-31');
    expect((await payloads(app.page)).length).toBe(1);
  });

  test('a date in the account that cannot be right (far future, wrong shape, before launch) is ignored, not shown', async () => {
    for (const [i, bad] of ['2099-01-01', '2026-12-30', 'not a date', '2027-13-45', 20270105].entries()) {
      if (i) { await app.close(); app = await openApp({ row: null, clock: NOON('2027-01-22') }); }
      await join(app, { id: 'BAD' + i, meta: { [KEY]: bad }, row: null });
      await ready(app.page);
      expect((await camp(app.page)).state.start, String(bad)).toBe('2027-01-22');
    }
  }, 120_000);
});

/* ── Offline, slow and stale ─────────────────────────────────────────────── */

describe('Offline recovery', () => {
  let app;
  beforeEach(async () => { app = await openApp({ row: null, clock: NOON('2027-01-22') }); }, 120_000);
  afterEach(async () => { await app.close(); });

  test('no connection at first open: Day 1 today is shown, nothing is written, and it is sent when the connection returns', async () => {
    await app.page.evaluate(() => { window.__getUserFails = true; });
    await join(app, { id: 'OFF1', meta: { preferred_name: 'Marcus' }, row: null });
    await ready(app.page);
    let s = await camp(app.page);
    expect(s.state.start).toBe('2027-01-22');
    expect(s.state.pending).toBe(true);
    expect(await dayOf(app.page)).toBe(1);
    expect(await payloads(app.page)).toEqual([]);
    // Back online.
    await app.page.evaluate(() => { window.__getUserFails = false; window.dispatchEvent(new Event('online')); });
    await expect.poll(async () => (await payloads(app.page)).length, { timeout: 10_000 }).toBe(1);
    expect(await payloads(app.page)).toEqual([{ [KEY]: '2027-01-22' }]);
    await expect.poll(async () => (await camp(app.page)).state.pending).toBe(false);
    expect(await app.page.evaluate(() => window.__authUser.user_metadata)).toEqual({ preferred_name: 'Marcus', [KEY]: '2027-01-22' });
  });

  test('a returning member who opens the app with no connection keeps their day and is never sent back to Day 1', async () => {
    await app.page.evaluate(() => { window.__getUserFails = true; });
    await join(app, { id: 'OFF2', meta: { [KEY]: '2027-01-05' }, row: established() });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2027-01-05');
    expect(await dayOf(app.page)).toBe(18);
    expect(await payloads(app.page)).toEqual([]);
  });

  test('a session whose copy of the account is out of date does not decide there is no date: the server is asked first', async () => {
    // The session (as a stale token carries it) has no date; the account has had one since January 5.
    await app.page.evaluate((KEY) => {
      window.__getUserCalls = 0;
      window.__remoteGetUser = async () => ({ data: { user: { id: 'STALE1', email: 'stale1@example.com', user_metadata: { preferred_name: 'Marcus', [KEY]: '2027-01-05' } } }, error: null });
    }, KEY);
    await join(app, { id: 'STALE1', meta: {}, row: established() });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2027-01-05');
    expect((await card(app.page)).text).toMatch(/Establish Your Foundation/);
    expect(await dayOf(app.page)).toBe(18);
    expect(await payloads(app.page)).toEqual([]);                  // it did not start a second Day 1
    expect(await app.page.evaluate(() => window.__getUserCalls)).toBeGreaterThan(0);
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
  });

  test('a read that never answers does not hold the member up: Day 1 shows, pending, after the deadline', async () => {
    await app.page.evaluate(() => { window.__hangGetUser = true; });
    await join(app, { id: 'HANG1', row: null });
    await expect.poll(async () => (await camp(app.page)).state.status, { timeout: 10_000 }).toBe('ready');
    const s = await camp(app.page);
    expect(s.state.pending).toBe(true);
    expect(s.state.start).toBe('2027-01-22');
    expect(await payloads(app.page)).toEqual([]);
  });

  test('a date made offline on this device gives way to an earlier one the account already holds', async () => {
    await app.page.evaluate(() => { window.__getUserFails = true; });
    await join(app, { id: 'OFF3', row: null });
    await ready(app.page);
    expect((await camp(app.page)).state.start).toBe('2027-01-22');
    // Meanwhile another device began two days ago.
    await app.page.evaluate((KEY) => { window.__authUser.user_metadata = { [KEY]: '2027-01-20' }; window.__getUserFails = false; window.dispatchEvent(new Event('online')); }, KEY);
    await expect.poll(async () => (await camp(app.page)).state.start, { timeout: 10_000 }).toBe('2027-01-20');
    expect(await dayOf(app.page)).toBe(3);
    expect(await payloads(app.page)).toEqual([]);
    expect(await app.page.evaluate(() => window.__authUser.user_metadata)).toEqual({ [KEY]: '2027-01-20' });
  });

  test('coming back to the app on a later day re-checks the account and shows the right day', async () => {
    await join(app, { id: 'BACK1', meta: { [KEY]: '2027-01-05' }, row: established() });
    await ready(app.page);
    expect(await dayOf(app.page)).toBe(18);
    await app.page.clock.setFixedTime(NOON('2027-02-05'));
    await app.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.BPCamp.refresh(); });
    await expect.poll(() => dayOf(app.page)).toBe(32);
    expect((await card(app.page)).text).toMatch(/Find Your Rhythm/);
  });
});

/* ── Two devices ─────────────────────────────────────────────────────────── */

/**
 * One stand-in auth server that several browsers talk to. Reads and writes can be gated by kind, and each held call
 * is released by hand, one device at a time, so a test can put two devices in exactly the order it wants.
 */
function sharedServer(meta = {}) {
  const s = { user: { id: 'U1', email: 'u1@example.com' }, meta: { ...meta }, writes: [], reads: 0, held: [], gate: new Set() };
  s.snapshot = () => ({ ...s.user, user_metadata: { ...s.meta } });
  s.pass = async (kind, who, fn) => {
    if (s.gate.has(kind)) await new Promise((res) => s.held.push({ kind, who, res }));
    return fn();
  };
  s.read = (who) => s.pass('read', who, async () => { s.reads++; return s.snapshot(); });
  s.write = (who, data) => s.pass('write', who, async () => { s.writes.push({ who, ...data }); Object.assign(s.meta, data); return s.snapshot(); });
  const pending = (kind, who) => s.held.filter((h) => h.kind === kind && (!who || h.who === who));
  s.hold = (...kinds) => kinds.forEach((k) => s.gate.add(k));
  s.count = (kind, who) => pending(kind, who).length;
  s.releaseOne = async (kind, who) => {
    await until(() => pending(kind, who).length > 0);
    const h = pending(kind, who)[0];
    s.held.splice(s.held.indexOf(h), 1);
    h.res();
    await new Promise((r) => setTimeout(r, 120));          // let the page act on the answer before the next release
  };
  s.releaseAll = (kind) => { s.gate.delete(kind); s.held.filter((h) => h.kind === kind).forEach((h) => { s.held.splice(s.held.indexOf(h), 1); h.res(); }); };
  return s;
}
async function attach(page, server, who) {
  await page.exposeFunction('__nodeRead', () => server.read(who));
  await page.exposeFunction('__nodeWrite', (d) => server.write(who, d));
  await page.evaluate(() => {
    window.__remoteGetUser = async () => ({ data: { user: await window.__nodeRead() }, error: null });
    window.__remoteUpdateUser = async (data) => ({ data: { user: await window.__nodeWrite(data) }, error: null });
  });
}
const until = async (fn, ms = 10_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out'); };

describe('Two devices, one account', () => {
  let a, b, server;
  const open = async (clockA = '2027-01-22', clockB = '2027-01-22', meta = {}) => {
    server = sharedServer(meta);
    a = await openApp({ row: null, clock: NOON(clockA) });
    b = await openApp({ row: null, clock: NOON(clockB) });
    await attach(a.page, server, 'A'); await attach(b.page, server, 'B');
  };
  afterEach(async () => { await Promise.all([a && a.close(), b && b.close()]); a = b = null; });

  const signBoth = (metaA = {}, metaB = {}) => Promise.all([
    join(a, { id: 'U1', meta: metaA, row: established() }),
    join(b, { id: 'U1', meta: metaB, row: established() }),
  ]);

  test('a returning member sees the same start date and the same day on both devices', async () => {
    await open('2027-01-22', '2027-01-22', { preferred_name: 'Marcus', [KEY]: '2027-01-05' });
    await signBoth({ preferred_name: 'Marcus', [KEY]: '2027-01-05' }, { preferred_name: 'Marcus', [KEY]: '2027-01-05' });
    await Promise.all([ready(a.page), ready(b.page)]);
    expect((await camp(a.page)).state.start).toBe('2027-01-05');
    expect((await camp(b.page)).state.start).toBe('2027-01-05');
    expect(await dayOf(a.page)).toBe(18);
    expect(await dayOf(b.page)).toBe(18);
    expect(server.writes).toEqual([]);
  }, 120_000);

  test('SIMULTANEOUS FIRST ACCESS, same day: both read "no date" at once, one date ends up on the account, both show Day 1', async () => {
    await open();
    server.hold('read');
    const both = signBoth();
    await until(() => server.count('read') >= 2);       // both devices are waiting on an empty answer
    server.releaseAll('read');
    await both;
    await Promise.all([ready(a.page), ready(b.page)]);
    await until(async () => (await camp(a.page)).state.pending === false && (await camp(b.page)).state.pending === false);
    expect(server.meta[KEY]).toBe('2027-01-22');
    expect(server.writes.every((w) => Object.keys(w).filter((k) => k !== 'who').join() === KEY)).toBe(true);
    expect((await camp(a.page)).state.start).toBe('2027-01-22');
    expect((await camp(b.page)).state.start).toBe('2027-01-22');
    expect(await dayOf(a.page)).toBe(1);
    expect(await dayOf(b.page)).toBe(1);
  }, 120_000);

  test('SIMULTANEOUS FIRST ACCESS across a date line, later date written last: the account ends on the earlier date, and the other device catches up when it returns', async () => {
    await open('2027-01-22', '2027-01-23', { preferred_name: 'Marcus' });
    server.hold('read', 'write');
    const both = signBoth({ preferred_name: 'Marcus' }, { preferred_name: 'Marcus' });
    await until(() => server.count('read') >= 2);
    await server.releaseOne('read', 'A'); await server.releaseOne('read', 'B');     // both are told "no date yet"
    await until(() => server.count('write') >= 2);
    await server.releaseOne('write', 'A');                                        // account: 22 Jan
    await server.releaseOne('write', 'B');                                        // account: 23 Jan, over A's
    await server.releaseOne('read', 'B');                                         // B checks: sees its own 23 Jan and is done
    server.gate.delete('write');
    await server.releaseOne('read', 'A');                                         // A checks: sees a later date over its own and puts 22 Jan back
    await server.releaseOne('read', 'A');                                         // and checks again
    server.releaseAll('read');
    await both;
    await Promise.all([ready(a.page), ready(b.page)]);
    expect(server.meta[KEY]).toBe('2027-01-22');                                   // the earlier date is the one that stands
    expect(server.meta.preferred_name).toBe('Marcus');                             // the other metadata is still there
    for (const w of server.writes) expect(Object.keys(w).filter((k) => k !== 'who')).toEqual([KEY]);
    expect((await camp(a.page)).state.start).toBe('2027-01-22');
    /* B never saw A put its date back, so until it next looks it still shows 23 Jan. That is the documented window:
       it closes when B returns to the app (after the recheck interval), and it never moves B's date later. */
    expect((await camp(b.page)).state.start).toBe('2027-01-23');
    await b.page.clock.setFixedTime(new Date('2027-01-23T12:45:00Z'));
    await b.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await until(async () => (await camp(b.page)).state.start === '2027-01-22');
    expect(await dayOf(a.page)).toBe(1);
    expect(await dayOf(b.page)).toBe(2);                                           // the same start date; B's own calendar is a day on
    expect(server.meta[KEY]).toBe('2027-01-22');
    expect(server.writes.filter((w) => w.who === 'B').length).toBe(1);              // B wrote once and never again
  }, 120_000);

  test('SIMULTANEOUS FIRST ACCESS across a date line, earlier date written last: it replaces the later one and the other device adopts it at once', async () => {
    await open('2027-01-22', '2027-01-23');
    server.hold('read', 'write');
    const both = signBoth();
    await until(() => server.count('read') >= 2);
    await server.releaseOne('read', 'A'); await server.releaseOne('read', 'B');
    await until(() => server.count('write') >= 2);
    await server.releaseOne('write', 'B');                                        // account: 23 Jan
    await server.releaseOne('write', 'A');                                        // account: 22 Jan, over B's
    server.gate.delete('write');
    await server.releaseOne('read', 'B');                                         // B checks: sees an earlier date than its own and adopts it
    await server.releaseOne('read', 'A');
    server.releaseAll('read');
    await both;
    await Promise.all([ready(a.page), ready(b.page)]);
    await until(async () => (await camp(b.page)).state.start === '2027-01-22');
    expect(server.meta[KEY]).toBe('2027-01-22');
    expect((await camp(a.page)).state.start).toBe('2027-01-22');
    expect(server.writes.filter((w) => w.who === 'B').length).toBe(1);             // B never wrote its later date again
    expect(await dayOf(b.page)).toBe(2);
  }, 120_000);

  test('a second device whose session is out of date asks the account first and does not start a second Day 1', async () => {
    await open('2027-01-22', '2027-01-22', { [KEY]: '2027-01-05' });
    // Device B signed in earlier: its session carries no date, though the account now has one.
    await signBoth({ [KEY]: '2027-01-05' }, {});
    await Promise.all([ready(a.page), ready(b.page)]);
    expect((await camp(b.page)).state.start).toBe('2027-01-05');
    expect(await dayOf(b.page)).toBe(18);
    expect(server.writes).toEqual([]);
    expect(await b.page.locator('#camp-modal').count()).toBe(0);
  }, 120_000);

  test('the welcome is shown on the device that began Training Camp and not on the one that joined later', async () => {
    await open();
    await join(a, { id: 'U1', meta: {}, row: established() });
    await ready(a.page);
    await expect.poll(() => a.page.locator('#camp-modal').count(), { timeout: 8_000 }).toBe(1);
    await join(b, { id: 'U1', meta: { [KEY]: '2027-01-22' }, row: established() });
    await ready(b.page);
    await b.page.waitForTimeout(2_500);
    expect(await b.page.locator('#camp-modal').count()).toBe(0);
    expect(await dayOf(b.page)).toBe(1);
  }, 120_000);

  test('the other account data survives in both directions: a name saved later does not drop the date, a date saved later does not drop the name', async () => {
    await open('2027-01-22', '2027-01-22', { preferred_name: 'Marcus' });
    await join(a, { id: 'U1', meta: { preferred_name: 'Marcus' }, row: established() });
    await ready(a.page);
    await until(() => !!server.meta[KEY]);
    expect(server.meta).toEqual({ preferred_name: 'Marcus', [KEY]: '2027-01-22' });
    // The app's own preferred-name save, sent as the app sends it, leaves the date alone.
    await a.page.evaluate(() => sb.auth.updateUser({ data: { preferred_name: 'Coach M' } }));
    expect(server.meta).toEqual({ preferred_name: 'Coach M', [KEY]: '2027-01-22' });
  }, 120_000);
});

/* ── Leaving and switching ───────────────────────────────────────────────── */

describe('Signing out and switching accounts', () => {
  let app;
  beforeAll(async () => { app = await openApp({ row: null, clock: NOON('2027-01-22') }); }, 120_000);
  afterAll(async () => { await app.close(); });

  test('signing out removes the card, the Tools entry and any open roadmap; the next account sees their own day', async () => {
    await join(app, { id: 'SW1', meta: { [KEY]: '2027-01-05' }, row: established() });
    await ready(app.page);
    await app.page.evaluate(() => window.BPCamp.open());
    expect(await app.page.locator('#camp-modal').count()).toBe(1);
    await authSignOut(app.page);
    expect(await app.page.locator('#camp-modal').count()).toBe(0);
    expect((await card(app.page)).shown).toBe(false);
    expect(await app.page.locator('#camp-tools-btn').isVisible()).toBe(false);
    expect((await camp(app.page)).uid).toBe(null);

    await join(app, { id: 'SW2', meta: { [KEY]: '2027-01-12' }, row: established() });
    await ready(app.page);
    expect((await camp(app.page)).uid).toBe('SW2');
    expect(await dayOf(app.page)).toBe(11);
    expect((await card(app.page)).text).not.toMatch(/DAY 18/);
  });
});
