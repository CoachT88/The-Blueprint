import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    WEEK_TEMPLATES, WEEK_EXTRAS, EXTRA_TYPES, extraTypeFor, extraViolations,
    legacyScheduleFor, templateEntryFor, primaryViolations, weekViolations, WEEKDAYS,
} from '../src/weeklyTemplates.js';
import { attributeEntry, canAttribute, performedByAttribution, ATTRIBUTION, EXTRA_TYPE }
    from '../src/sessionAttribution.js';
import {
    isQualifyingSession, qualifyingSessionDays, lifetimeVolume, countQualifyingDaysInWeek,
    rpeTolerance, programmeStartOnCompletion, provablyFirstMechanicalSession, MECHANICAL_MISSIONS,
} from '../src/progression.js';
import { reconcileLedger, deloadState } from '../src/progressionLedger.js';
import { weekCompletion } from '../src/weekCompletion.js';
import { getCurrentWeekKey } from '../src/weekUtils.js';

/**
 * OPTIONAL EXTRA WORK, the pure half.
 *
 * Goal D (All of It) may offer a Stamina session on Saturday beside Girth. It
 * is an extra: it is in no weekly target, it never satisfies a day, it never
 * qualifies a week and progression never reads it. The page logs it under its
 * own type for that reason, and these tests hold the other end of that: that
 * the type fails closed, in every module that counts.
 *
 * Everything the page does with it sits behind a code flag that ships false;
 * the page half is tests/e2e/optional-extra.test.js.
 */

/* ── The table ──────────────────────────────────────────────────────────── */

describe('which weekday offers which extra', () => {
    test('exactly one: All of It offers Stamina on Saturday (the owner\'s decision, as a literal)', () => {
        expect(WEEK_EXTRAS).toEqual({ all: [null, null, null, null, null, 'stamina', null] });
        expect(WEEKDAYS[5]).toBe('Sat');
        expect(EXTRA_TYPES).toEqual(['stamina']);
    });

    test('the table is sound against its week', () => {
        for (const goal of Object.keys(WEEK_EXTRAS)) {
            expect(WEEK_TEMPLATES, goal).toHaveProperty(goal);
            expect(extraViolations(WEEK_EXTRAS[goal], WEEK_TEMPLATES[goal]), goal).toEqual([]);
        }
    });

    test('the validator names every way a row can be wrong', () => {
        const week = WEEK_TEMPLATES.all;                              // Mon L, Tue G, Wed S, Thu rest, Fri L, Sat G, Sun rest
        const row = (i, x) => { const r = [null, null, null, null, null, null, null]; r[i] = x; return r; };
        expect(extraViolations(row(3, 'stamina'), week)).toEqual(['Thu: extra on a day with no primary']);
        expect(extraViolations(row(6, 'stamina'), week)).toEqual(['Sun: extra on a day with no primary']);
        expect(extraViolations(row(2, 'stamina'), week)).toEqual(['Wed: extra repeats the primary']);
        expect(extraViolations(row(5, 'girth'), week)).toEqual(['Sat: unknown extra girth']);
        expect(extraViolations(row(5, 'length'), week)).toEqual(['Sat: unknown extra length']);
        expect(extraViolations([null], week)).toEqual(['not seven days']);
        expect(extraViolations(row(5, 'stamina'), null)).toEqual(['not seven days']);
        expect(extraViolations(row(5, 'stamina'), week)).toEqual([]);
    });
});

describe('the extra adds an offer and takes nothing from the week', () => {
    test('no template entry carries an extra, so every reader of the week reads what it always read', () => {
        for (const [goal, week] of Object.entries(WEEK_TEMPLATES)) {
            for (const d of week) expect(Object.keys(d).sort(), goal).toEqual(['items', 'primary', 'support']);
        }
    });

    test('All of It still has one primary per day: Saturday is Girth, and Stamina stays on Wednesday', () => {
        expect(WEEK_TEMPLATES.all.map(d => d.primary)).toEqual(['length', 'girth', 'stamina', null, 'length', 'girth', null]);
        expect(primaryViolations(WEEK_TEMPLATES.all)).toEqual([]);
        expect(weekViolations(WEEK_TEMPLATES.all)).toEqual([]);
    });

    test('the legacy seven-slot column, and so the weekly target, is exactly what it was', () => {
        // Sunday-first. Five training days, whatever any flag says: the extra is not a sixth.
        expect(legacyScheduleFor('all')).toEqual(['rest', 'length', 'girth', 'stamina', 'rest', 'length', 'girth']);
        expect(legacyScheduleFor('all').filter(s => s !== 'rest')).toHaveLength(5);
        for (const goal of Object.keys(WEEK_TEMPLATES)) {
            expect(legacyScheduleFor(goal).filter(s => s !== 'rest').length, goal)
                .toBe(WEEK_TEMPLATES[goal].filter(d => d.primary).length);
        }
    });
});

/* ── Asking for one ─────────────────────────────────────────────────────── */

describe('extraTypeFor', () => {
    // 2026-12-19 is a Saturday.
    const SAT = '2026-12-19', FRI = '2026-12-18', SUN = '2026-12-20', MON = '2026-12-21';

    test('Saturday, All of It, a Girth day: Stamina, when enabled', () => {
        expect(extraTypeFor('all', SAT, 'girth', true)).toBe('stamina');
    });

    test('and only when enabled is exactly true: a forgotten or loose flag offers nothing', () => {
        for (const off of [false, undefined, null, 0, 1, 'true', 'yes', {}, []]) {
            expect(extraTypeFor('all', SAT, 'girth', off), String(off)).toBeNull();
        }
        expect(extraTypeFor('all', SAT, 'girth')).toBeNull();
    });

    test('no other weekday, no other goal', () => {
        expect(extraTypeFor('all', FRI, 'length', true)).toBeNull();
        expect(extraTypeFor('all', SUN, 'rest', true)).toBeNull();
        expect(extraTypeFor('all', MON, 'length', true)).toBeNull();
        for (const goal of ['size', 'stamina', 'eq']) expect(extraTypeFor(goal, SAT, 'length', true), goal).toBeNull();
        expect(extraTypeFor('nope', SAT, 'girth', true)).toBeNull();
        expect(extraTypeFor(undefined, SAT, 'girth', true)).toBeNull();
    });

    test('over a whole year of dates, only the Saturdays of All of It on a Girth slot ever offer one', () => {
        let offered = 0;
        for (const goal of ['size', 'stamina', 'eq', 'all']) {
            for (let n = 0; n < 366; n++) {
                const d = new Date(2026, 0, 1 + n, 12);
                const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                for (const slot of ['length', 'girth', 'stamina', 'rest']) {
                    const x = extraTypeFor(goal, key, slot, true);
                    if (x !== null) {
                        offered++;
                        expect([goal, d.getDay(), slot, x], key).toEqual(['all', 6, 'girth', 'stamina']);
                    }
                }
            }
        }
        expect(offered).toBe(52);   // the Saturdays of 2026
    });

    test('the slot has to agree with the template, so a day whose primary came from elsewhere offers none', () => {
        expect(extraTypeFor('all', SAT, 'length', true)).toBeNull();
        expect(extraTypeFor('all', SAT, 'stamina', true)).toBeNull();     // would repeat nothing, but the slot disagrees
        expect(extraTypeFor('all', SAT, 'rest', true)).toBeNull();
        expect(extraTypeFor('all', SAT, undefined, true)).toBeNull();
    });

    test('bad date keys offer nothing', () => {
        for (const bad of ['', '2026-12-1', '2026-02-31', '2026-13-01', 'sat', null, undefined, 20261219, {}]) {
            expect(extraTypeFor('all', bad, 'girth', true), String(bad)).toBeNull();
        }
    });

    test('asking never changes what templateEntryFor says about the same day', () => {
        const before = JSON.stringify(templateEntryFor('all', SAT, 'girth'));
        extraTypeFor('all', SAT, 'girth', true);
        expect(JSON.stringify(templateEntryFor('all', SAT, 'girth'))).toBe(before);
    });
});

/* ── Nothing that counts can see it ─────────────────────────────────────── */

describe('an extra never counts', () => {
    // Saturday 19 Dec 2026, local noon, and the Girth session that day.
    const SAT_KEY = '2026-12-19';
    const girth = { date: '2026-12-19T09:00:00.000Z', routineType: 'girth', prescriptionDate: SAT_KEY, scheduledType: 'girth', rpe: 6 };
    const extra = { date: '2026-12-19T11:00:00.000Z', routineType: EXTRA_TYPE, workKind: 'extra', extraOf: 'stamina',
        prescriptionDate: SAT_KEY, scheduledType: 'girth', rpe: 10 };
    const MECH = ['length', 'girth', 'stamina'];

    test('the type is not mechanical, by construction, so every reader fails closed', () => {
        expect(EXTRA_TYPE).toBe('extra');
        expect(MECHANICAL_MISSIONS).not.toContain(EXTRA_TYPE);
        expect(MECH).not.toContain(EXTRA_TYPE);
        expect(isQualifyingSession(extra)).toBe(false);
        expect(isQualifyingSession(girth)).toBe(true);
    });

    test('attribution: it is attributed to no prescription, however it is dated', () => {
        expect(attributeEntry(extra)).toEqual({ kind: ATTRIBUTION.UNKNOWN, key: null });
        expect(canAttribute(extra)).toBe(false);
        // a dated one, a legacy-dated one (no prescriptionDate) and a null one all answer the same
        const legacy = { date: extra.date, routineType: EXTRA_TYPE };
        const nul = { ...extra, prescriptionDate: null };
        for (const e of [extra, legacy, nul]) expect(attributeEntry(e)).toEqual({ kind: ATTRIBUTION.UNKNOWN, key: null });
        // and the same entry typed as the real thing is attributed, so it is the TYPE doing this
        expect(attributeEntry({ ...extra, routineType: 'stamina' })).toEqual({ kind: ATTRIBUTION.DATED, key: SAT_KEY });
    });

    test('satisfaction: an extra beside the day\'s session changes nothing, and alone satisfies nothing', () => {
        const base = performedByAttribution([girth], MECH);
        for (const log of [[girth, extra], [extra, girth]]) {
            const got = performedByAttribution(log, MECH);
            expect([...got.dated]).toEqual([...base.dated]);
            expect([...got.legacy]).toEqual([...base.legacy]);
        }
        const alone = performedByAttribution([extra], MECH);
        expect(alone.dated.size).toBe(0);
        expect(alone.legacy.size).toBe(0);
    });

    test('qualifying days, volume, the RPE window and the programme start do not see it', () => {
        expect(qualifyingSessionDays([girth, extra])).toEqual(qualifyingSessionDays([girth]));
        expect(qualifyingSessionDays([extra])).toEqual([]);
        expect(lifetimeVolume([girth, extra]).mechanical).toBe(1);
        expect(lifetimeVolume([girth, extra]).total).toBe(2);              // performed volume is honest
        // an extra rated 10/10 does not move the mean the hold reads
        expect(rpeTolerance([girth, extra])).toEqual(rpeTolerance([girth]));
        expect(programmeStartOnCompletion({ programmeStartDate: null, completedEntry: extra, now: new Date(2026, 11, 19) })).toBeNull();
        // and an extra is not "a mechanical session before" for the first-session proof, nor does it count as the first
        expect(provablyFirstMechanicalSession({ sessionLog: [extra, girth], allTimeSessionCount: 2 })).toBe(true);
        const days = qualifyingSessionDays([girth, extra]);
        expect(countQualifyingDaysInWeek([girth, extra], getCurrentWeekKey(new Date(2026, 11, 19, 12)))).toBe(days.length);
    });

    test('the ledger row for the week, and the deload count, are identical with and without it', () => {
        const now = new Date(2026, 11, 19, 20, 0, 0);
        const weekKey = getCurrentWeekKey(now);
        const schedule = ['rest', 'length', 'girth', 'stamina', 'rest', 'length', 'girth'];
        const week = [
            { date: '2026-12-14T09:00:00.000Z', routineType: 'length' },
            { date: '2026-12-15T09:00:00.000Z', routineType: 'girth' },
            { date: '2026-12-16T09:00:00.000Z', routineType: 'stamina' },
            girth,
        ];
        const without = reconcileLedger([], { weekKey, schedule, sessionLog: week, now });
        const withExtra = reconcileLedger([], { weekKey, schedule, sessionLog: [...week, extra], now });
        expect(withExtra).toEqual(without);
        // an extra on a day with no session of its own does not make that day count either
        const lone = reconcileLedger([], { weekKey, schedule, sessionLog: week.slice(0, 3).concat([extra]), now });
        expect(lone).toEqual(reconcileLedger([], { weekKey, schedule, sessionLog: week.slice(0, 3), now }));
        expect(deloadState(withExtra, [...week, extra], { now })).toEqual(deloadState(without, week, { now }));
    });

    test('the legacy completion column is not ticked by it: weekCompletion reads the log through attribution', () => {
        const now = new Date(2026, 11, 19, 20, 0, 0);
        const schedule = ['rest', 'length', 'girth', 'stamina', 'rest', 'length', 'girth'];
        const none = [false, false, false, false, false, false, false];
        const args = (log) => weekCompletion(schedule, none, { now, authoritative: true, sessionLog: log, mechanicalTypes: MECH });
        const alone = args([extra]);
        const nothing = args([]);
        expect(alone.completed).toBe(nothing.completed);
        expect(alone.satisfied).toEqual(nothing.satisfied);
        expect(args([girth, extra]).completed).toBe(args([girth]).completed);
    });
});

/* ── What the page may and may not do with it ───────────────────────────── */

describe('the page keeps the extra behind its flag and out of the accounting', () => {
    const app = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');

    test('the flag ships false', () => {
        expect(app).toMatch(/^let EXTRA_SESSIONS_ENABLED=false;/m);
    });

    test('the offer asks the pure rule with the flag, and returns before touching anything when it is off', () => {
        const fn = app.slice(app.indexOf('function todaysExtra('), app.indexOf('const EXTRA_COPY'));
        expect(fn).toContain('if(!EXTRA_SESSIONS_ENABLED');
        expect(fn).toContain('extraTypeFor(goal,plan.date,plan.primarySession.type,EXTRA_SESSIONS_ENABLED)');
        // the flag is read before any state is
        expect(fn.indexOf('EXTRA_SESSIONS_ENABLED')).toBeLessThan(fn.indexOf('todayPlan()'));
    });

    test('finishing reads the mark from the session, never from the flag', () => {
        const fin = app.slice(app.indexOf('function finishSession()'), app.indexOf('let _passEarnedThisSession'));
        expect(fin).toContain('const _isExtra=session.isExtra===true&&!session.dailyPracticeOnly;');
        expect(fin).not.toContain('EXTRA_SESSIONS_ENABLED');
        // the type, the weekday tick, the override and the substitution marks all follow it
        expect(fin).toContain('routineType:_isExtra?window.BP.EXTRA_TYPE:session.routineType');
        expect(fin).toContain('!session.dailyPracticeOnly&&!_isExtra) _nextCompletedDays');
        expect(fin).toContain('manualOverride:!_isExtra&&');
        expect(fin).toContain('if(!_isExtra&&(_snap.source===');
    });

    test('resuming reads the mark from the draft, never from the flag', () => {
        const res = app.slice(app.indexOf('function resumeSession()'), app.indexOf('function renderLog()'));
        expect(res).toContain('session.isExtra=draft.extra===true;');
        expect(res).not.toContain('EXTRA_SESSIONS_ENABLED');
    });
});
