import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { openApp, signIn } from './harness.js';
import { LEGACY_PRESET_WEEKS } from '../../src/programmeMigration.js';

/**
 * Optional extra work, through the real page.
 *
 * Goal D (All of It) may offer a Stamina session on Saturday, after Girth.
 * It is bonus work and nothing counts it: not the weekly target, not the day,
 * not progression. This drives the real offer, the real launch and the real
 * finishSession(), and reads what the member and the accounting then hold.
 *
 * It is offered only once the day's own session is done and today's soreness
 * has been answered, so most tests first do the day the way a member does:
 * answer soreness at Ready (setSoreness), then run and finish Girth.
 *
 * Everything sits behind EXTRA_SESSIONS_ENABLED, which ships false. These
 * tests flip it inside the page only.
 *
 * The week is Monday 2026-12-14 to Sunday 2026-12-20, in UTC; Saturday is the
 * 19th, fixed at noon.
 */
const SAT = new Date(Date.UTC(2026, 11, 19, 12));
const DAY = (d, h = 12) => new Date(Date.UTC(2026, 11, 14 + d, h));      // d: 0 = Monday
const SAT_KEY = '2026-12-19';

let app;
beforeAll(async () => { app = await openApp({ clock: SAT, timezoneId: 'UTC' }); }, 60_000);
afterAll(async () => { await app?.close(); });

/** A preset member, cut over by the real classifier and generator on render, with the flag as given. */
async function member(goal = 'all', { flag = true, profile = 'standard', id } = {}) {
    await signIn(app.page, { id: id || 'extra-' + goal + '-' + Math.random().toString(36).slice(2, 8) });
    await app.page.evaluate(({ goal, profile, week, flag }) => {
        /* A session left running by an earlier test must not write a draft when the page goes home. */
        session.step = 0; session.isExtra = false; session._resuming = false;
        try { localStorage.clear(); } catch (e) {}
        EXTRA_SESSIONS_ENABLED = flag;
        persisted.programme = null; persisted.dayPlans = []; persisted.primaryGoal = goal;
        persisted.schedule = week.slice(); persisted.pelvicProfile = profile;
        persisted.allTimeSessionCount = 12; persisted.totalXp = 0; persisted.sessionLog = [];
        persisted.completedDays = [false, false, false, false, false, false, false];
        goToStep(0); renderDashboard();
    }, { goal, profile, week: LEGACY_PRESET_WEEKS[goal], flag });
}

/** What the member sees on Today, and what the resolver and the offer say. */
const today = () => app.page.evaluate(() => {
    goToStep(0); renderDashboard();
    const r = window.BP.nextBestAction(buildResolverInput());
    const el = (id) => document.getElementById(id);
    /* Seen, not merely un-hidden: an ancestor's display:none counts, and the card
       hides its whole actions container once the day is COMPLETE. */
    const shown = (id) => el(id).getClientRects().length > 0;
    return {
        state: r.state, mission: r.mission || null, headline: el('today-headline').textContent.trim(),
        launch: shown('launch-btn'), launchText: el('launch-btn').textContent.trim(),
        box: shown('today-extra'), btn: shown('today-extra-btn'), label: el('today-extra-label').textContent.trim(),
        btnText: el('today-extra-btn').textContent.trim(), note: el('today-extra-note').textContent.trim(),
        offer: todaysExtra(r),
    };
});

/** Every number and surface an extra must leave alone. */
const accounting = () => app.page.evaluate(() => {
    goToStep(0); renderDashboard();
    const w = currentWeekCompletion();
    return {
        state: window.BP.nextBestAction(buildResolverInput()).state,
        week: JSON.stringify({ completed: w.completed, target: w.target, satisfied: w.satisfied, allDone: w.allDone }),
        ledger: JSON.stringify(persisted.progressionLedger),
        completedDays: JSON.stringify(persisted.completedDays),
        strip: document.getElementById('hq-week-strip').innerHTML,
        qualifying: persisted.sessionLog.filter(e => window.BP.isQualifyingSession(e)).length,
        deload: isDeloadWeek(),
        schedule: JSON.stringify(persisted.schedule),
        programmeStart: persisted.programmeStartDate || null,
    };
});

/** The member's answer at Ready, through the real setter. Every session asks it first. */
const answer = (level = 'none') => app.page.evaluate((level) => setSoreness(level), level);

/** The day's own session, the way a member does it: the answer at Ready, then the real door and the real finish. */
const doGirth = async ({ answered = true } = {}) => {
    if (answered) await answer('none');
    return app.page.evaluate(() => {
        startMission('girth', 'prescribed'); _sessionStartTime = Date.now() - 6e5; selectedRPE = 6;
        finishSession(); closeSessionSummary();
        return persisted.sessionLog.at(-1);
    });
};

/** Every goal, every weekday: answer soreness, do the day's own session if it has one, and say where an extra shows. */
async function sweep(flag) {
    const offered = [];
    for (const goal of ['size', 'stamina', 'eq', 'all']) {
        await member(goal, { flag });
        for (let d = 0; d < 7; d++) {
            await app.page.clock.setFixedTime(DAY(d));
            await answer('none');
            await app.page.evaluate(() => {
                goToStep(0); renderDashboard();
                const r = window.BP.nextBestAction(buildResolverInput());
                if (r.state === 'TRAIN') {
                    startMission(r.mission, 'prescribed'); _sessionStartTime = Date.now() - 6e5; selectedRPE = 6;
                    goToStep(5);                                            // the success screen, where Finish lives
                    finishSession(); closeSessionSummary();
                }
            });
            const t = await today();
            if (t.box || t.offer) offered.push(`${goal} ${d}`);
        }
        await app.page.clock.setFixedTime(SAT);
    }
    return offered;
}

/** The member taps the offer, and the session they land in. */
const tapExtra = () => app.page.evaluate(() => {
    document.getElementById('today-extra-btn').click();
    if (session.step !== 4 || session.isExtra !== true) throw new Error('the extra did not start: step ' + session.step);
    return { step: session.step, type: session.routineType, isExtra: session.isExtra === true,
             performed: _launchedPrescription && _launchedPrescription.performedType,
             scheduled: _launchedPrescription && _launchedPrescription.scheduledType,
             date: _launchedPrescription && _launchedPrescription.prescriptionDate };
});

const finishExtra = () => app.page.evaluate(() => {
    _sessionStartTime = Date.now() - 6e5; selectedRPE = 9;
    goToStep(5);                                                            // the success screen, where Finish lives
    const before = { n: persisted.sessionLog.length, xp: persisted.totalXp, count: persisted.allTimeSessionCount };
    finishSession(); closeSessionSummary();
    return { before, entry: persisted.sessionLog.at(-1), n: persisted.sessionLog.length,
             xp: persisted.totalXp, count: persisted.allTimeSessionCount };
});

describe('with the flag off, which is how it ships', () => {
    test('the flag is false in the shipped page', async () => {
        const shipped = await app.page.evaluate(async () => {
            const html = await (await fetch(location.pathname)).text();
            return /^let EXTRA_SESSIONS_ENABLED=false;/m.test(html);
        });
        expect(shipped).toBe(true);
    });

    test('Saturday is Girth Day and nothing else is offered, before the day and after it', async () => {
        await member('all', { flag: false });
        await answer('none');
        expect(await today()).toMatchObject({ state: 'TRAIN', mission: 'girth', headline: 'Girth Day', launch: true, box: false, offer: null });
        await doGirth();
        // the one place the flag would offer an extra, and it does not
        expect(await today()).toMatchObject({ state: 'COMPLETE', box: false, offer: null });
    });

    test('no goal on no weekday offers anything, even with the day done and soreness answered', async () => {
        expect(await sweep(false)).toEqual([]);
    });

    test('a draft written with the flag off carries no extra key', async () => {
        await member('all', { flag: false });
        const draft = await app.page.evaluate(() => {
            startMission('stamina', 'manual');
            const id = currentUser.id;
            goToStep(0);
            return JSON.parse(localStorage.getItem('bp_session_draft_' + id) || 'null');
        });
        expect(draft).not.toBeNull();
        expect(Object.keys(draft)).not.toContain('extra');
    });
});

describe('with the flag on', () => {
    test('Saturday is Girth Day first; once it is done, one optional Stamina session is offered after it', async () => {
        await member('all');
        await answer('none');
        // before the day's own session there is nothing to add to: the day is the offer
        const before = await today();
        expect(before).toMatchObject({ state: 'TRAIN', mission: 'girth', headline: 'Girth Day', launch: true, launchText: 'START GIRTH SESSION' });
        expect(before.box).toBe(false);
        expect(before.offer).toBeNull();
        await doGirth();
        const t = await today();
        expect(t.state).toBe('COMPLETE');
        expect(t.box).toBe(true);
        expect(t.label).toBe('Optional extra');
        expect(t.btn).toBe(true);
        expect(t.btnText).toBe('Add a Stamina session');
        expect(t.note).toBe("Bonus work after today's session. Your weekly target stays the same.");
        expect(t.offer).toEqual({ type: 'stamina', date: SAT_KEY, done: false });
        const chip = await app.page.evaluate(() => completeSummaryHtml());
        expect(chip).toContain('Girth');
    });

    test('it is offered nowhere else: four goals, seven days, each with its own session done, one cell', async () => {
        expect(await sweep(true)).toEqual(['all 5']);
    });

    test('and it is withdrawn the moment the day is reduced or withheld after all', async () => {
        for (const [name, setup] of [
            ['moderate soreness reported after the day', () => setSoreness('moderate')],
            ['high soreness reported after the day', () => setSoreness('high')],
            ['a deload week', () => { window.__deload = isDeloadWeek; isDeloadWeek = () => true; }],
            ['an open pelvic comfort review', () => { persisted.sessionLog = [...persisted.sessionLog, { sid: 'p', date: '2026-12-18T10:00:00.000Z', routineType: 'recovery',
                pelvicCare: true, pelvicPractice: { v: 1, date: '2026-12-18', mode: 'daily', completedIndices: [8], feedback: 'painful' } }]; }],
        ]) {
            await member('all');
            await doGirth();
            expect((await today()).box, `${name}: offered before`).toBe(true);
            await app.page.evaluate(setup);
            const t = await today();
            expect(t.box, name).toBe(false);
            expect(t.offer, name).toBeNull();
            await app.page.evaluate(() => { if (window.__deload) { isDeloadWeek = window.__deload; window.__deload = null; } });
        }
    });

    test('and it needs today\'s soreness answered: the day done on another device offers nothing here', async () => {
        await member('all');
        await doGirth({ answered: false });                                  // the day's session, no answer recorded on this device
        const none = await today();
        expect(none.state).toBe('COMPLETE');
        expect(none.box).toBe(false);
        expect(none.offer).toBeNull();
        await answer('mild');                                                 // any answer below moderate
        expect((await today()).box).toBe(true);
    });

    test('and not when Stamina already stood in for Girth: no second Stamina the same day', async () => {
        await member('all');
        await answer('none');
        await app.page.evaluate(() => {
            startMission('stamina', 'manual'); _sessionStartTime = Date.now() - 6e5; selectedRPE = 6;
            goToStep(5);                                                    // the success screen, where Finish lives
            finishSession(); closeSessionSummary();
        });
        const t = await today();
        expect(t.state).toBe('COMPLETE');                                    // the stand-in satisfied the day
        expect(t.box).toBe(false);
        expect(t.offer).toBeNull();
    });

    test('a custom week, or a plan from before the templates, is offered nothing', async () => {
        await member('all');
        await doGirth();
        expect((await today()).offer).not.toBeNull();
        await app.page.evaluate(() => { persisted.programme = { custom: true, migration: { source: 'custom' } }; persisted.dayPlans = []; });
        expect((await today()).offer).toBeNull();
        await member('all');
        await doGirth();
        expect((await today()).offer).not.toBeNull();
        await app.page.evaluate(() => { persisted.dayPlans = persisted.dayPlans.map(p => ({ ...p, generatedFrom: { ...p.generatedFrom, version: 1 } })); });
        expect((await today()).offer).toBeNull();
    });

    test('with the extra done as well, the closure still names Girth and never the extra', async () => {
        await member('all');
        await doGirth();
        await tapExtra(); await finishExtra();
        const t = await today();
        expect(t.state).toBe('COMPLETE');
        const chip = await app.page.evaluate(() => completeSummaryHtml());
        expect(chip).toContain('Girth');
        expect(chip.toLowerCase()).not.toContain('extra');
        expect(t.offer).toEqual({ type: 'stamina', date: SAT_KEY, done: true });
        expect(t.btn).toBe(false);                                           // one extra a day: nothing left to tap
        expect(t.note).toBe('Stamina extra done today.');
    });

    test('tapping it opens an ordinary Stamina session, marked as an extra', async () => {
        await member('all');
        await doGirth();
        const s = await tapExtra();
        expect(s).toEqual({ step: 4, type: 'stamina', isExtra: true, performed: 'stamina', scheduled: 'girth', date: SAT_KEY });
    });

    test('a Stamina session chosen from Mission Select is not an extra, flag on or off', async () => {
        await member('all');
        const s = await app.page.evaluate(() => { startMission('stamina', 'manual'); return { step: session.step, isExtra: session.isExtra }; });
        expect(s).toEqual({ step: 4, isExtra: false });
        await app.page.evaluate(() => { goToStep(0); localStorage.removeItem('bp_session_draft_' + currentUser.id); });
        await member('all', { flag: false });
        const off = await app.page.evaluate(() => { startMission('stamina', 'manual'); return { step: session.step, isExtra: session.isExtra }; });
        expect(off).toEqual({ step: 4, isExtra: false });
    });
});

describe('finishing an extra', () => {
    test('is one record under its own type, with the recovery award, and the day\'s other facts as they were', async () => {
        await member('all');
        await doGirth();
        await tapExtra();
        const f = await finishExtra();
        expect(f.n).toBe(f.before.n + 1);
        expect(f.entry).toMatchObject({
            routineType: 'extra', workKind: 'extra', extraOf: 'stamina',
            prescriptionDate: SAT_KEY, scheduledType: 'girth', manualOverride: false, xpEarned: 5,
        });
        expect(f.entry.substituted).toBeUndefined();
        expect(f.xp).toBe(f.before.xp + 5);                                  // the small recovery award, not a session's
        expect(f.count).toBe(f.before.count + 1);                            // it is logged, so it is counted as logged
    });

    test('and accounting does not move: the week, the strip, the ledger, the weekday column, the deload count', async () => {
        await member('all');
        await doGirth();
        const before = await accounting();
        await tapExtra();
        await finishExtra();
        expect(await accounting()).toEqual(before);
    });

    /* The page never offers an extra before the day's own session, so these two reach one by the
       door itself (the same startMission the offer uses, then the mark). They hold the accounting
       whichever way an extra comes to be done: from a draft carried over, or if the rule above is
       ever relaxed. */
    const extraByTheDoor = () => app.page.evaluate(() => { startMission('stamina', 'extra'); session.isExtra = true; });

    test('done alone, by whatever route, it satisfies nothing: Saturday is still Girth Day, still to do', async () => {
        await member('all');
        await answer('none');
        const before = await accounting();
        await extraByTheDoor();
        const f = await finishExtra();
        expect(f.entry.routineType).toBe('extra');
        const after = await accounting();
        expect(after).toEqual(before);
        expect(after.state).toBe('TRAIN');
        expect(after.qualifying).toBe(0);
        const t = await today();
        expect(t).toMatchObject({ state: 'TRAIN', mission: 'girth', headline: 'Girth Day', launch: true, box: false });
    });

    test('Girth done after an extra completes the day exactly as it would have alone', async () => {
        await member('all');
        await doGirth();
        const alone = await accounting();
        expect(alone.state).toBe('COMPLETE');
        await member('all');
        await answer('none');
        await extraByTheDoor(); await finishExtra();
        await doGirth();
        expect(await accounting()).toEqual(alone);
    });

    test('an extra\'s rating is not one of the recent sessions the Elite EQ condition averages', async () => {
        await member('all');
        const r = await app.page.evaluate(() => {
            const mech = (i, eq) => ({ sid: 'm' + i, date: `2026-12-${String(5 + i).padStart(2, '0')}T10:00:00.000Z`, routineType: 'girth', eq });
            const extra = (i, eq) => ({ sid: 'x' + i, date: `2026-12-19T1${i}:00:00.000Z`, routineType: 'extra', workKind: 'extra', extraOf: 'stamina', ...(eq === undefined ? {} : { eq }) });
            const nine = Array.from({ length: 10 }, (_, i) => mech(i, 9));
            const out = {};
            persisted.sessionLog = nine;
            out.alone = eliteEqConditionMet();                                              // ten 9s: met
            persisted.sessionLog = [...nine, extra(1, 1)];
            out.lowExtra = eliteEqConditionMet();                                           // a low rating on an extra changes nothing
            persisted.sessionLog = [mech(0, 9), mech(1, 9), mech(2, 9), ...Array.from({ length: 8 }, (_, i) => extra(i))];
            out.crowding = eliteEqConditionMet();                                           // unrated extras do not push rated sessions out of the ten
            persisted.sessionLog = [...nine, { ...mech(11, 1) }];
            out.control = eliteEqConditionMet();                                            // the same low rating on a real session does count
            return out;
        });
        expect(r).toEqual({ alone: true, lowExtra: true, crowding: true, control: false });
    });

    test('the legacy weekday column is not ticked by it, though a Stamina session on the same day ticks it', async () => {
        const legacy = () => app.page.evaluate(() => { window.__oap = onAuthoritativePlans; onAuthoritativePlans = () => false; });
        const restore = () => app.page.evaluate(() => { onAuthoritativePlans = window.__oap; });
        const days = () => app.page.evaluate(() => persisted.completedDays.map(Boolean));
        try {
            // control: an ordinary Stamina session on a legacy-model member ticks Saturday
            await member('all'); await legacy();
            await app.page.evaluate(() => { startMission('stamina', 'manual'); });
            await finishExtra();
            expect(await days()).toEqual([false, false, false, false, false, false, true]);
            await restore();
            // the extra: opened through the same door, marked, and ticking nothing
            await member('all'); await legacy();
            await app.page.evaluate(() => { startMission('stamina', 'extra'); session.isExtra = true; });
            const f = await finishExtra();
            expect(f.entry.routineType).toBe('extra');
            expect(await days()).toEqual([false, false, false, false, false, false, false]);
        } finally { await restore(); }
    });

    test('the engine runs it to the summary, and the figure it shows is the one it records', async () => {
        await member('all');
        await doGirth();
        await tapExtra();
        const r = await app.page.evaluate(() => {
            for (let i = 0; i < 200; i++) {
                if (session.timer) { session.timer.cancel(); session.timer = null; }
                onSetDone();
                if (!document.getElementById('rest-overlay').classList.contains('hidden')) skipRest();
                const s5 = document.getElementById('step-5');
                if (s5 && !s5.classList.contains('hidden-step')) break;
            }
            return { step: session.step, isExtra: session.isExtra, success: document.getElementById('success-xp-text').innerText };
        });
        expect(r).toEqual({ step: 5, isExtra: true, success: '+5 XP EARNED' });
        const f = await finishExtra();
        expect(f.entry.xpEarned).toBe(5);
        expect(app.errors).toEqual([]);
    });
});

describe('resuming an extra', () => {
    test('the draft carries the mark, and a resume finishes it as an extra even after the flag is switched off', async () => {
        await member('all');
        await doGirth();
        await tapExtra();
        const draft = await app.page.evaluate(() => {
            goToStep(0);
            return JSON.parse(localStorage.getItem('bp_session_draft_' + currentUser.id));
        });
        expect(draft.extra).toBe(true);
        expect(draft.routineType).toBe('stamina');
        const resumed = await app.page.evaluate(() => {
            EXTRA_SESSIONS_ENABLED = false;                                 // flipped back while it was paused
            resumeSession();
            return { isExtra: session.isExtra, step: session.step };
        });
        expect(resumed).toEqual({ isExtra: true, step: 4 });
        const f = await finishExtra();
        expect(f.entry).toMatchObject({ routineType: 'extra', xpEarned: 5, prescriptionDate: SAT_KEY });
    });

    test('an ordinary draft resumes as an ordinary session', async () => {
        await member('all');
        const r = await app.page.evaluate(() => {
            startMission('stamina', 'manual'); goToStep(0);
            const draft = JSON.parse(localStorage.getItem('bp_session_draft_' + currentUser.id));
            resumeSession();
            return { extra: draft.extra, isExtra: session.isExtra };
        });
        expect(r).toEqual({ extra: undefined, isExtra: false });
    });

    test('a mark cannot outlive its session: the next fresh session is not an extra', async () => {
        await member('all');
        await doGirth();
        await tapExtra();
        const r = await app.page.evaluate(() => {
            goToStep(0);
            localStorage.removeItem('bp_session_draft_' + currentUser.id);
            startMission('stamina', 'manual');
            return session.isExtra;
        });
        expect(r).toBe(false);
    });
});

describe('what the member reads afterwards', () => {
    test('history calls it a stamina extra, never the day\'s Stamina session', async () => {
        await member('all');
        await doGirth();
        await tapExtra(); await finishExtra();
        const r = await app.page.evaluate(() => {
            renderLog();
            return {
                log: document.getElementById('progress-session-log').textContent.replace(/\s+/g, ' ').trim(),
                label: logTypeLabel(persisted.sessionLog.at(-1)),
                other: logTypeLabel({ routineType: 'stamina' }),
            };
        });
        expect(r.label).toBe('stamina extra');
        expect(r.other).toBe('stamina');
        expect(r.log.toLowerCase()).toContain('stamina extra');
        expect(app.errors).toEqual([]);
    });
});
