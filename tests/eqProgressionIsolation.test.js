import { describe, test, expect } from 'vitest';
import {
    isQualifyingSession, qualifyingSessionDays, programmeStartOnCompletion, MECHANICAL_MISSIONS,
} from '../src/progression.js';
import { reconcileLedger, progressionEligibility, weekQualified, WEEK_VERDICT } from '../src/progressionLedger.js';
import { getCurrentWeekKey } from '../src/weekUtils.js';

/**
 * AN EQ COMPLETION IS NOT PROGRESSION.
 *
 * The Erection Quality session is breathing, a pelvic floor release and one
 * gentle movement. It lives on the Mon/Wed/Fri 'stamina' slots, so every
 * schedule-shaped question in the app (the week strip, the weekly target)
 * counts it, but nothing that decides how hard the mechanical work gets may.
 * Edging and Stamina progression read the session log through
 * isQualifyingSession(), which asks one thing: is the routine one of the three
 * mechanical missions. An EQ entry is routineType 'eq', so it is not.
 *
 * This file is the pure half of that guarantee. It holds the predicate, the
 * qualifying-day count, the weekly ledger and the programme clock to it:
 * twelve weeks of EQ sessions move none of them, and the same weeks of Stamina
 * sessions move all of them, so every assertion below can fail.
 * tests/e2e/eq-progression-isolation.test.js holds the other half against the
 * real page: what a finished EQ session writes into a member's saved state.
 */

const DAY = 86400000;
const NOW = new Date(2026, 10, 25, 12, 0, 0);          // Wednesday 25 November 2026
const EQ_WEEK = ['rest', 'stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest'];   // GOALS.eq.eqSchedule
const MON_WED_FRI = [1, 3, 5];

/** The entry a finished EQ session writes, as the real page writes it (see eq-today-experience). */
const eqEntry = (date, extra = {}) => ({
    date: date.toISOString(), routineType: 'eq', scheduledType: 'stamina', xpEarned: 5, pelvicCare: true, ...extra });
const staminaEntry = (date) => ({ date: date.toISOString(), routineType: 'stamina', scheduledType: 'stamina', xpEarned: 40 });

/** Monday, Wednesday and Friday of the week that began `weeksBack` Mondays before NOW's, at noon. */
function weekDays(weeksBack) {
    const monday = new Date(NOW.getTime() - ((NOW.getDay() + 6) % 7) * DAY - weeksBack * 7 * DAY);
    return MON_WED_FRI.map(wd => new Date(monday.getTime() + (wd - 1) * DAY));
}
/** `weeks` full weeks of three sessions each, oldest first, built with `make`. */
const history = (weeks, make) =>
    Array.from({ length: weeks }, (_, i) => weekDays(weeks - 1 - i).map(make)).flat();

describe('the predicate every progression rule reads', () => {
    test('an EQ completion is not a qualifying session, whatever slot it sat in', () => {
        expect(isQualifyingSession(eqEntry(NOW))).toBe(false);
        expect(isQualifyingSession(eqEntry(NOW, { scheduledType: 'length' }))).toBe(false);
        expect(isQualifyingSession(eqEntry(NOW, { isExtra: true }))).toBe(false);
        // The control: the same slot, done as the mechanical routine, qualifies.
        expect(isQualifyingSession(staminaEntry(NOW))).toBe(true);
    });

    test('the mechanical missions are exactly the three drills, and EQ is not one of them', () => {
        expect(MECHANICAL_MISSIONS).toEqual(['length', 'girth', 'stamina']);
        expect(MECHANICAL_MISSIONS).not.toContain('eq');
    });
});

describe('the qualifying-day count and the programme clock', () => {
    test('twelve weeks of EQ sessions leave no qualifying day, and twelve of Stamina leave 36', () => {
        expect(qualifyingSessionDays(history(12, eqEntry))).toEqual([]);
        expect(qualifyingSessionDays(history(12, staminaEntry))).toHaveLength(36);
    });

    test('EQ sessions add nothing to a mixed history, even on the same day as a Stamina session', () => {
        const stamina = weekDays(0).map(staminaEntry);
        const withEq = [...stamina, ...weekDays(0).map(eqEntry)];
        expect(qualifyingSessionDays(withEq)).toEqual(qualifyingSessionDays(stamina));
        expect(qualifyingSessionDays(withEq)).toHaveLength(3);
    });

    test('a first EQ session does not start the programme clock, a first Stamina session does', () => {
        const date = weekDays(0)[0];
        expect(programmeStartOnCompletion({ programmeStartDate: null, completedEntry: eqEntry(date), now: date })).toBeNull();
        expect(programmeStartOnCompletion({ programmeStartDate: null, completedEntry: staminaEntry(date), now: date })).not.toBeNull();
    });
});

describe('the weekly ledger that gates progression', () => {
    const reconcile = (log, ledger = []) => reconcileLedger(ledger, {
        weekKey: getCurrentWeekKey(NOW), schedule: EQ_WEEK, sessionLog: log, now: NOW });

    test('four full weeks of EQ sessions record no qualifying session and earn no credit', () => {
        const ledger = reconcile(history(4, eqEntry));
        expect(ledger.length).toBeGreaterThan(0);
        for (const w of ledger) {
            expect(w.qualifyingSessions, w.weekKey).toBe(0);
            expect(weekQualified(w), w.weekKey).toBe(false);
        }
        // The live week targets three sessions and has none, so it is a miss, never a qualified week.
        expect(ledger.at(-1).targetSessions).toBe(3);
        expect(ledger.some(w => w.verdict === WEEK_VERDICT.QUALIFIED)).toBe(false);
    });

    test('the same four weeks as Stamina sessions are counted and the live week qualifies, so the assertion above can fail', () => {
        const ledger = reconcile(history(4, staminaEntry));
        const counted = ledger.reduce((n, w) => n + w.qualifyingSessions, 0);
        expect(counted).toBe(12);
        expect(weekQualified(ledger.at(-1))).toBe(true);
    });

    test('adding EQ sessions to a Stamina history changes no ledger row and no eligibility', () => {
        const stamina = history(4, staminaEntry);
        const both = [...stamina, ...history(4, eqEntry)];
        const a = reconcile(stamina);
        const b = reconcile(both);
        expect(b).toEqual(a);
        expect(progressionEligibility(b)).toEqual(progressionEligibility(a));
    });
});
