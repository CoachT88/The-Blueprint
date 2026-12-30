import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { openApp, authSignIn } from './harness.js';

/**
 * AN EQ COMPLETION DOES NOT ADVANCE EDGING OR STAMINA PROGRESSION.
 *
 * The Erection Quality session sits on the Monday, Wednesday and Friday
 * 'stamina' slots, so a finished one counts toward the week (three of three is
 * a full week). That is deliberate. What it must never do is move anything
 * that decides how hard the mechanical work gets: the weekly ledger the
 * progression gate reads, the programme clock, the difficulty tier or its
 * unlock date, the streak passes, and the doses the Edging and Stamina drills
 * are prescribed at.
 *
 * This is the real page, with the real onboarding and the real guided engine:
 * it finishes a session and reads back what was saved. tests/
 * eqProgressionIsolation.test.js holds the pure predicate and the ledger to
 * the same line. Every assertion here has a control that DOES move when the
 * same slot is done as the mechanical routine, so none of them can pass by
 * the keys simply never changing.
 *
 * The flag is flipped inside the page only. The shipped value stays false.
 */
const MON = new Date('2026-11-23T10:00:00Z');       // an EQ session day (weekday 1)
const WED = new Date('2026-11-25T10:00:00Z');
const FRI = new Date('2026-11-27T10:00:00Z');

/** Every persisted key that records progression, the programme clock or a tier. */
const KEYS = ['difficulty', 'diffUnlockedDate', 'firstSessionDate', 'progressionLedger', 'programmeStartDate',
              'streakPasses', 'passProtectedDates', 'lastPassEarnedDate'];

async function newMember(app, { goal, flag }) {
    await app.page.evaluate(() => { window.__members = ['new@example.com']; });
    await authSignIn(app.page, { id: 'NEW1', email: 'new@example.com', row: null });
    await app.page.evaluate(async ({ goal, flag }) => {
        EQ_SESSIONS_ENABLED = flag;                 // this page only, never persisted
        selectGoal(goal); finishOnboarding();
        await new Promise(r => setTimeout(r, 1200));
    }, { goal, flag });
}

/** The progression keys as saved, plus what the gate itself answers. */
const progression = (page) => page.evaluate((keys) => ({
    keys: Object.fromEntries(keys.map(k => [k, JSON.stringify(persisted[k] === undefined ? null : persisted[k])])),
    gate: JSON.stringify(currentProgression()),
    tier: getDiff().id,
}), KEYS);

/** Start, answer the readiness check, do every set the way a member does, and finish. */
const session1 = (page) => page.evaluate(() => {
    document.getElementById('launch-btn').click();
    document.querySelector('#soreness-btns [data-soreness="none"]').click();
    document.querySelector('#sleep-btns [data-sleep="good"]').click();
    document.getElementById('ready-cta').click();
    _sessionStartTime = Date.now() - 6e5; selectedEQ = 8; selectedRPE = 5;
    const routine = session.routineType;
    for (let i = 0; i < 900; i++) {
        if (session.timer) { session.timer.cancel(); session.timer = null; }
        onSetDone();
        if (!document.getElementById('rest-overlay').classList.contains('hidden')) skipRest();
        const s5 = document.getElementById('step-5');
        if (s5 && !s5.classList.contains('hidden-step')) break;
    }
    finishSession(); closeSessionSummary();
    const e = persisted.sessionLog.at(-1);
    return { routine, entry: { routineType: e.routineType, scheduledType: e.scheduledType, xpEarned: e.xpEarned },
             sessions: persisted.sessionLog.length,
             week: (() => { const w = currentWeekCompletion(); return { completed: w.completed, target: w.target }; })() };
});

const changed = (before, after) => Object.keys(before.keys).filter(k => before.keys[k] !== after.keys[k]);

describe('the control: the same slot, done as Stamina, moves progression', () => {
    let app, before, after, ran;
    beforeAll(async () => {
        app = await openApp({ row: null, clock: MON, timezoneId: 'UTC' });
        await newMember(app, { goal: 'eq', flag: false });
        before = await progression(app.page);
        ran = await session1(app.page);
        after = await progression(app.page);
    }, 120_000);
    afterAll(async () => { await app?.close(); });

    test('a Stamina session writes the ledger and starts the programme clock', () => {
        expect(ran.routine).toBe('stamina');
        expect(ran.entry.routineType).toBe('stamina');
        expect(changed(before, after)).toEqual(expect.arrayContaining(['progressionLedger', 'programmeStartDate']));
    });
});

describe('an EQ completion moves none of it', () => {
    let app, before, afterMon, afterWed, afterFri, mon, wed, fri;
    beforeAll(async () => {
        app = await openApp({ row: null, clock: MON, timezoneId: 'UTC' });
        await newMember(app, { goal: 'eq', flag: true });
        // A member on a higher tier, so a tier that moved would show.
        await app.page.evaluate(() => { persisted.difficulty = 'advanced'; });
        before = await progression(app.page);
        mon = await session1(app.page);
        afterMon = await progression(app.page);
        await app.page.clock.setFixedTime(WED);
        await app.page.evaluate(() => { goToStep(0); renderDashboard(); });
        wed = await session1(app.page);
        afterWed = await progression(app.page);
        await app.page.clock.setFixedTime(FRI);
        await app.page.evaluate(() => { goToStep(0); renderDashboard(); });
        fri = await session1(app.page);
        afterFri = await progression(app.page);
    }, 240_000);
    afterAll(async () => { await app?.close(); });

    test('each finished session is an EQ session, recorded as one', () => {
        for (const r of [mon, wed, fri]) {
            expect(r.routine).toBe('eq');
            expect(r.entry).toEqual({ routineType: 'eq', scheduledType: 'stamina', xpEarned: 5 });
        }
        expect(fri.sessions).toBe(3);
    });

    test('they do count toward the week, which is the point of putting them on the stamina slots', () => {
        expect(fri.week).toEqual({ completed: 3, target: 3 });
    });

    test('the weekly ledger, the programme clock, the tier and the passes are exactly as they were', () => {
        expect(changed(before, afterMon)).toEqual([]);
        expect(changed(before, afterWed)).toEqual([]);
        expect(changed(before, afterFri)).toEqual([]);
        expect(afterFri.keys.programmeStartDate).toBe('null');
        expect(afterFri.tier).toBe('advanced');
    });

    test('and what the progression gate answers is exactly what it answered before the first session', () => {
        expect(afterFri.gate).toBe(before.gate);
    });

    test('no uncaught page errors', () => { expect(app.errors).toEqual([]); });
});

describe('the doses the mechanical drills are prescribed at do not read an EQ session', () => {
    let app, r;
    beforeAll(async () => {
        app = await openApp({ row: null, clock: MON, timezoneId: 'UTC' });
        await newMember(app, { goal: 'eq', flag: true });
        r = await app.page.evaluate(() => {
            const out = { eq: {}, stamina: {} };
            for (const tier of ['beginner', 'intermediate', 'advanced', 'elite']) {
                persisted.difficulty = tier;
                session.routineType = 'eq';
                session.eqStepIndices = eqStepIndicesFor('2026-11-23');
                session.eqRoutine = eqStepsFrom(session.eqStepIndices);
                out.eq[tier] = session.eqRoutine.map((_, i) => { session.exerciseIndex = i; const x = getCurEx(); return [x.title, x.sets, x.duration]; });
                session.routineType = 'stamina'; session.eqRoutine = null;
                session.exerciseIndex = 0;
                const s = getCurEx();
                out.stamina[tier] = [s.title, s.sets, s.duration];
            }
            return out;
        });
    }, 90_000);
    afterAll(async () => { await app?.close(); });

    test('an EQ step is the same dose at every tier', () => {
        const tiers = Object.keys(r.eq);
        expect(tiers).toHaveLength(4);
        for (const tier of tiers) expect(r.eq[tier], tier).toEqual(r.eq.intermediate);
        expect(r.eq.beginner.map(s => s[0])).toEqual(['Diaphragmatic breathing', 'Pelvic Floor Release', 'Cat-Cow']);
    });

    test('the control: the Stamina drill in the same slot is a different dose at different tiers', () => {
        expect(r.stamina.beginner).not.toEqual(r.stamina.elite);
        expect(r.stamina.beginner[0]).toBe(r.stamina.elite[0]);
    });
});

describe('rolling the flag back loses nothing', () => {
    let app, onState, offState, offToday, ran;
    const snapshot = (page) => page.evaluate(() => ({
        schedule: persisted.schedule.slice(), n: persisted.sessionLog.length, xp: persisted.totalXp,
        count: persisted.allTimeSessionCount, log: JSON.stringify(persisted.sessionLog),
        week: (() => { const w = currentWeekCompletion(); return { completed: w.completed, target: w.target }; })(),
        headline: (document.getElementById('today-headline').textContent || '').trim(),
    }));
    beforeAll(async () => {
        app = await openApp({ row: null, clock: MON, timezoneId: 'UTC' });
        await newMember(app, { goal: 'eq', flag: true });
        ran = await session1(app.page);
        onState = await snapshot(app.page);
        await app.page.evaluate(() => { EQ_SESSIONS_ENABLED = false; renderDashboard(); });   // the rollback
        offState = await snapshot(app.page);
        offToday = await progression(app.page);
    }, 120_000);
    afterAll(async () => { await app?.close(); });

    test('the week, the history and the XP are exactly what they were', () => {
        expect(ran.routine).toBe('eq');
        expect(offState.schedule).toEqual(onState.schedule);
        expect(offState.n).toBe(1);
        expect(offState.log).toBe(onState.log);
        expect(offState.xp).toBe(onState.xp);
        expect(offState.count).toBe(onState.count);
    });

    test('progression is untouched on the way back too', () => {
        expect(offToday.keys.programmeStartDate).toBe('null');
        expect(offToday.keys.progressionLedger).not.toMatch(/"qualifyingSessions":[1-9]/);
    });

    test('with the flag off the member is back on the stamina words, on the same week', () => {
        expect(offState.headline).not.toMatch(/Erection Quality/);
    });

    test('KNOWN LIMIT: week credit follows the flag, so an EQ session done under it stops counting toward that week once it is off', () => {
        /* Week credit for an 'eq' entry is given only on an EQ day (src/weekCompletion.js), and an EQ day exists only
           while the flag is on. So rolling back mid-week leaves that week's EQ sessions in the history and the XP but
           not in the weekly count, and Today offers the stamina session again. Nothing is lost and no progression
           moves; the count is simply not carried back. Pinned so a change to it is deliberate, and reported in PR A. */
        expect(onState.week.completed).toBe(1);
        expect(offState.week.completed).toBe(0);
        expect(offState.week.target).toBe(3);
    });
});

describe('switching the flag on mid-week', () => {
    test('KNOWN LIMIT: a stamina session done before the switch stops counting toward that week, and loses nothing else', async () => {
        /* Week credit for a session on an EQ day is given to an EQ entry only (src/weekCompletion.js), so a stamina
           session logged on Monday before activation is not counted once Wednesday loads with the flag on. History, XP
           and progression are untouched, the ledger still records the stamina session, and it clears itself at the next
           Monday. Pinned so a change is deliberate; reported in PR A as a launch-timing choice for PR B. */
        const app = await openApp({ row: null, clock: MON, timezoneId: 'UTC' });
        try {
            await newMember(app, { goal: 'eq', flag: false });
            const done = await session1(app.page);
            expect(done.routine).toBe('stamina');
            const r = await app.page.evaluate(() => {
                const wk = () => { const w = currentWeekCompletion(); return { completed: w.completed, target: w.target }; };
                const off = { week: wk(), n: persisted.sessionLog.length, xp: persisted.totalXp, ledger: JSON.stringify(persisted.progressionLedger) };
                EQ_SESSIONS_ENABLED = true; renderDashboard();
                const on = { week: wk(), n: persisted.sessionLog.length, xp: persisted.totalXp, ledger: JSON.stringify(persisted.progressionLedger) };
                return { off, on };
            });
            expect(r.off.week).toEqual({ completed: 1, target: 3 });
            expect(r.on.week).toEqual({ completed: 0, target: 3 });
            expect({ n: r.on.n, xp: r.on.xp, ledger: r.on.ledger }).toEqual({ n: r.off.n, xp: r.off.xp, ledger: r.off.ledger });
        } finally { await app.close(); }
    }, 120_000);
});
