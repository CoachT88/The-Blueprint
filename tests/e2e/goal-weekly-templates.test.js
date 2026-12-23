import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { openApp, signIn, authSignIn } from './harness.js';
import { WEEK_TEMPLATES, legacyScheduleFor } from '../../src/weeklyTemplates.js';
import { LEGACY_PRESET_WEEKS } from '../../src/programmeMigration.js';

/**
 * Goal-based weekly schedules, through the real page.
 *
 * The unit suites pin the tables and the practice engine. This proves what a
 * member actually meets: the state, headline and banner for every weekday of
 * every goal; that the Recovery picker recommends exactly the day's practice;
 * that the contraction gate substitutes release work and says so; that an
 * existing member's stored week is replaced from tomorrow onward and nothing
 * before it; and that a member who skipped the goal question still gets their
 * first choice immediately.
 *
 * The week used is Monday 2026-12-14 to Sunday 2026-12-20, in UTC.
 */
const DAY = (d, h = 12) => new Date(Date.UTC(2026, 11, 14 + d, h));      // d: 0 = Monday
const DATE = (d) => `2026-12-${14 + d}`;
const WEEKDAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PRACTICE = { breathing: 8, reverseRelease: 1, floorRelease: 2, squat: 4, happyBaby: 5, pigeon: 6, butterfly: 7, kegel: 0, enduranceHold: 3 };
const TIGHT_LINE = 'Adjusted to Release work to protect pelvic-floor balance based on your screener.';
const UNSCREENED_LINE = 'Adjusted to Release work to protect pelvic-floor balance while your pelvic check is not yet done.';
const CUE = {
    stamina: 'Hip mobility and gentle pelvic-floor work today: unhurried and comfortable.',
    eq: 'Hip mobility, breathing and gentle pelvic-floor work today. Keep it comfortable.',
};

/** A preset member, cut over by the real classifier and generator on render.
    Unclassified, so they hold what a real unclassified member holds: the week
    the previous release wrote for their goal. */
async function presetMember(app, goal, profile) {
    await signIn(app.page, { id: 'gw-' + goal + '-' + (profile || 'none') });
    await app.page.evaluate(({ goal, profile, week }) => {
        persisted.programme = null;
        persisted.dayPlans = [];
        persisted.primaryGoal = goal;
        persisted.schedule = week.slice();
        persisted.pelvicProfile = profile;
        persisted.allTimeSessionCount = 12;
        persisted.sessionLog = [];
        renderDashboard();
    }, { goal, profile, week: LEGACY_PRESET_WEEKS[goal] });
}

/** What the member sees on Today and on Mission Select, read off the page. */
const observe = (page) => page.evaluate(() => {
    goToStep(0); renderDashboard();
    const r = window.BP.nextBestAction(buildResolverInput());
    const txt = (id) => document.getElementById(id).textContent.trim();
    const shown = (id) => !document.getElementById(id).classList.contains('hidden');
    const today = {
        state: r.state, headline: txt('today-headline'), eyebrow: txt('today-state-label'),
        icon: document.getElementById('today-state-icon').className,
        sub: shown('today-sub') ? txt('today-sub') : '', why: shown('today-why') ? txt('today-why') : '',
        blackout: isBlackoutDay(), mission: r.mission || null,
    };
    const strip = [...document.querySelectorAll('#hq-week-strip .week-cell')].map(c => {
        const i = c.querySelector('i');
        return { weekday: +c.dataset.weekday, state: c.dataset.state, support: c.dataset.support === '1',
                 icon: i.className, opacity: getComputedStyle(i).opacity, aria: c.getAttribute('aria-label') };
    });
    const week = (() => { const w = currentWeekCompletion(); return { completed: w.completed, target: w.target }; })();
    goToStep(3);
    const missions = {
        blackoutBanner: shown('blackout-banner'), supportBanner: shown('support-day-banner'),
        supportBannerIcon: document.querySelector('#support-day-banner i').className,
        disabled: ['mission-length-btn', 'mission-girth-btn', 'mission-stamina-btn'].map(id => document.getElementById(id).disabled),
        recoveryEnabled: !document.getElementById('mission-recovery-btn').disabled,
    };
    goToStep(0);
    const plan = persisted.dayPlans.find(p => p.date === window.BP.planDateKey(new Date()));
    return { today, missions, strip, week, from: plan && plan.generatedFrom,
             labels: Object.fromEntries(['length', 'girth', 'stamina'].map(t => [t, sessionLabel(t)])) };
});

describe.each(['size', 'stamina', 'eq', 'all'])('the %s week, day by day', (goal) => {
    let app; const seen = [];
    beforeAll(async () => {
        app = await openApp({ clock: DAY(0), timezoneId: 'UTC' });
        await presetMember(app, goal, 'standard');
        for (let d = 0; d < 7; d++) {
            await app.page.clock.setFixedTime(DAY(d));
            seen.push(await observe(app.page));
        }
    }, 120_000);
    afterAll(async () => { await app?.close(); });

    test.each([0, 1, 2, 3, 4, 5, 6])(`${goal} %i: state, headline and banner`, (d) => {
        const entry = WEEK_TEMPLATES[goal][d];
        const o = seen[d];
        const at = `${goal} ${WEEKDAY[d]}`;
        expect(o.from, at).toEqual({ programmeKey: { size: 'size', stamina: 'lastLonger', eq: 'erectionQuality', all: 'everything' }[goal], version: 2 });
        if (entry.primary) {
            expect(o.today.state, at).toBe('TRAIN');
            expect(o.today.mission, at).toBe(entry.primary);
            expect(o.today.headline, at).toBe(`${o.labels[entry.primary]} Day`);
            expect(o.today.blackout, at).toBe(false);
            expect(o.missions.blackoutBanner, at).toBe(false);
            expect(o.missions.supportBanner, at).toBe(false);
            expect(o.missions.disabled, at).toEqual([false, false, false]);
            return;
        }
        /* Every day without a primary stays REST, blacked out, with the three
           mechanical missions disabled and Recovery on offer. */
        expect(o.today.state, at).toBe('REST');
        expect(o.today.blackout, at).toBe(true);
        expect(o.missions.disabled, at).toEqual([true, true, true]);
        expect(o.missions.recoveryEnabled, at).toBe(true);
        if (entry.support) {
            expect(o.today.headline, at).toBe('Support / Mobility Day');
            expect(o.today.eyebrow, at).toBe('Today · Support');
            /* The card keeps its words and takes the training flame: there is
               no third, walking icon, on the card or on the Mission Select banner. */
            expect(o.today.icon, at).toBe('fas fa-fire-flame-curved');
            expect(o.missions.supportBannerIcon, at).toContain('fa-fire-flame-curved');
            expect(o.today.sub, at).toBe(CUE[goal]);
            expect(JSON.stringify(o.today), at).not.toMatch(/Rest Day|Blackout/);
            expect(o.missions.supportBanner, at).toBe(true);
            expect(o.missions.blackoutBanner, at).toBe(false);
        } else {
            expect(o.today.headline, at).toBe('Rest Day');
            expect(o.today.eyebrow, at).toBe('Today · Rest');
            expect(o.missions.blackoutBanner, at).toBe(true);
            expect(o.missions.supportBanner, at).toBe(false);
        }
    });

    test(`${goal}: only Thursday and Sunday show the blackout banner where the goal has Support days`, () => {
        const blackout = seen.map((o, d) => o.missions.blackoutBanner ? WEEKDAY[d] : null).filter(Boolean);
        const expected = WEEK_TEMPLATES[goal].map((e, d) => !e.primary && !e.support ? WEEKDAY[d] : null).filter(Boolean);
        expect(blackout).toEqual(expected);
        expect(blackout).toEqual(['Thu', 'Sun']);
        expect(app.errors).toEqual([]);
    });

    test(`${goal}: the week strip uses two icons, a flame for every working day and a bed only for Thursday and Sunday`, () => {
        /* Read on every day of the week, so today's highlight lands on each
           cell once and changes nothing about which icon it carries. Sunday
           is weekday 0 in the strip's data and the last cell on screen. */
        const SUNDAY_FIRST = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        for (const [d, o] of seen.entries()) {
            const at = `${goal}, viewed ${WEEKDAY[d]}`;
            expect(o.strip).toHaveLength(7);
            const flame = o.strip.filter(c => /fa-fire-flame-curved/.test(c.icon)).map(c => SUNDAY_FIRST[c.weekday]);
            const bed = o.strip.filter(c => /fa-bed/.test(c.icon)).map(c => SUNDAY_FIRST[c.weekday]);
            expect(flame.sort(), at).toEqual(['Fri', 'Mon', 'Sat', 'Tue', 'Wed']);
            expect(bed.sort(), at).toEqual(['Sun', 'Thu']);
            for (const c of o.strip) expect(c.icon, at).not.toMatch(/fa-person-walking|fa-expand|fa-up-right-and-down-left-from-center/);
            for (const [m, entry] of WEEK_TEMPLATES[goal].entries()) {
                const c = o.strip.find(x => x.weekday === (m + 1) % 7);
                const name = `${at}: ${WEEKDAY[m]}`;
                /* A Support day is still rest to completion: same state, a
                   full-strength flame, and its own spoken name. */
                expect(c.support, name).toBe(!!entry.support);
                if (entry.support) {
                    expect(c.state, name).toBe('rest');
                    expect(c.opacity, name).toBe('1');
                    expect(c.aria, name).toMatch(/, Support \/ Mobility day$/);
                } else if (!entry.primary) {
                    expect(c.state, name).toBe('rest');
                    expect(Number(c.opacity), name).toBeLessThan(1);
                    expect(c.aria, name).toMatch(/, rest day$/);
                }
            }
            /* Support days never enter the weekly target: it counts primary sessions only. */
            expect(o.week.target, at).toBe(WEEK_TEMPLATES[goal].filter(e => e.primary).length);
        }
    });

    test(`${goal}: the week the page now holds is the template week`, async () => {
        expect(await app.page.evaluate(() => persisted.schedule)).toEqual(legacyScheduleFor(goal));
    });
});

/** Today's practice, the Recovery picker and the note, for one member on one day. */
const practiceView = (page) => page.evaluate(() => {
    goToStep(0); renderDashboard();
    const plan = currentPelvicPracticePlan();
    goToRecoveryPicker();
    const cards = [...document.querySelectorAll('#recovery-ex-list .ex-pick-card')];
    const picker = {
        recommended: getDailyRecommended(),
        todayBadges: cards.filter(c => /Today/.test(c.querySelector('.ex-pick-top').textContent)).map(c => +c.dataset.idx),
        locked: cards.filter(c => c.classList.contains('pick-locked')).map(c => +c.dataset.idx),
        selected: selectedRecoveryIndices.slice(),
        note: document.getElementById('recovery-practice-adjusted')?.textContent || '',
    };
    goToStep(0); renderDashboard();
    const cardNote = document.getElementById('daily-pelvic-adjusted');
    const box = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, width: b.width }; };
    return {
        layout: { card: box('daily-pelvic-card'), note: box('daily-pelvic-note'), adjusted: box('daily-pelvic-adjusted'),
                  start: box('daily-pelvic-start'), adjustedFontPx: parseFloat(getComputedStyle(cardNote).fontSize) },
        /* The card's one-line summary, e.g. "4 min · Breathing, release & mobility." */
        summary: document.getElementById('daily-pelvic-note').textContent.trim(),
        steps: plan ? plan.steps.map(s => s.index) : null, mode: plan && plan.mode,
        stored: (persisted.dayPlans.find(p => p.date === window.BP.planDateKey(new Date()))?.dailyPractice[0]?.dose.steps || []).map(s => s.index),
        picker,
        card: cardNote.classList.contains('hidden') ? '' : cardNote.textContent,
    };
});

describe('the Recovery picker recommends exactly the day\'s practice', () => {
    let app, tue, tueTight, swapped, eqTue, eqSwapped;
    beforeAll(async () => {
        app = await openApp({ clock: DAY(1), timezoneId: 'UTC' });
        await presetMember(app, 'stamina', 'tight');
        tueTight = await practiceView(app.page);
        await presetMember(app, 'stamina', 'standard');
        tue = await practiceView(app.page);
        /* The brief's optional swap: Butterfly for Happy Baby. Selectable, and
           the recommended set does not move. */
        swapped = await app.page.evaluate(() => {
            goToRecoveryPicker();
            toggleRecoveryEx(5); toggleRecoveryEx(7);
            return { selected: selectedRecoveryIndices.slice(), recommended: getDailyRecommended() };
        });
        await presetMember(app, 'eq', 'standard');
        eqTue = await practiceView(app.page);
        /* And Pigeon for Butterfly. */
        eqSwapped = await app.page.evaluate(() => {
            goToRecoveryPicker();
            toggleRecoveryEx(7); toggleRecoveryEx(6);
            return { selected: selectedRecoveryIndices.slice(), recommended: getDailyRecommended() };
        });
    }, 90_000);
    afterAll(async () => { await app?.close(); });

    test('Last Longer Tuesday: breathing then the template items, recommended and pre-selected', () => {
        const want = [PRACTICE.breathing, PRACTICE.enduranceHold, PRACTICE.squat, PRACTICE.happyBaby];
        expect(tue.steps).toEqual(want);
        expect(tue.stored).toEqual(want);
        expect(tue.picker.recommended).toEqual(want);
        expect([...tue.picker.todayBadges].sort()).toEqual([...want].sort());
        expect([...tue.picker.selected].sort()).toEqual([...want].sort());
        expect(tue.picker.locked).toEqual([]);
        expect(tue.picker.note).toBe('');
        expect(tue.card).toBe('');
        expect(tue.summary).toMatch(/ · Breathing, contraction work & mobility\.$/);
    });

    test('Last Longer Tuesday for a tight member: release in the contraction\'s place, the screener line, a release-and-mobility summary', () => {
        /* The four-step Support day with a substitution in it: breathing, the
           release that took Endurance Hold's place, then the two mobility items. */
        const want = [PRACTICE.breathing, PRACTICE.reverseRelease, PRACTICE.squat, PRACTICE.happyBaby];
        expect(tueTight.steps).toEqual(want);
        expect(tueTight.stored).toEqual(want);
        expect(tueTight.picker.recommended).toEqual(want);
        expect(tueTight.picker.locked).toEqual([0, 3]);
        expect(tueTight.picker.note).toBe(TIGHT_LINE);
        expect(tueTight.card).toBe(TIGHT_LINE);
        expect(tueTight.summary).toMatch(/ · Breathing, release & mobility\.$/);
    });

    test('the screener line reads as a small note under the summary, across the card, above Start', () => {
        /* The card is a two-column grid on the phone; the note once fell into a
           narrow cell below Start, in body-sized type. */
        const { card, note, adjusted, start, adjustedFontPx } = tueTight.layout;
        expect(adjusted.width).toBeGreaterThan(card.width * 0.9);
        expect(adjusted.top).toBeGreaterThanOrEqual(note.bottom - 1);
        expect(adjusted.bottom).toBeLessThanOrEqual(start.top + 1);
        expect(adjustedFontPx).toBeLessThanOrEqual(13);
    });

    test('Happy Baby can be swapped for Butterfly without changing what is recommended', () => {
        expect(swapped.selected).toContain(7);
        expect(swapped.selected).not.toContain(5);
        expect(swapped.recommended).toEqual(tue.picker.recommended);
    });

    test('Butterfly can be swapped for Pigeon on the EQ Tuesday the same way', () => {
        const want = [PRACTICE.breathing, PRACTICE.enduranceHold, PRACTICE.squat, PRACTICE.butterfly];
        expect(eqTue.picker.recommended).toEqual(want);
        expect(eqSwapped.selected).toContain(6);
        expect(eqSwapped.selected).not.toContain(7);
        expect(eqSwapped.recommended).toEqual(want);
        expect(app.errors).toEqual([]);
    });
});

describe('the contraction gate substitutes release work, and says so once', () => {
    /* Last Longer Friday lists Kegel Contractions then Reverse Kegel Stretch. */
    const FRI = 4;
    const views = {};
    let app;
    beforeAll(async () => {
        app = await openApp({ clock: DAY(FRI), timezoneId: 'UTC' });
        for (const profile of ['standard', 'tight', '']) {
            await presetMember(app, 'stamina', profile);
            views[profile || 'unscreened'] = await practiceView(app.page);
        }
        /* A stale stored plan: generated while screened standard, and the
           member has since re-screened tight. The stored record still names
           the contraction; nothing may hand it out. */
        await presetMember(app, 'stamina', 'standard');
        views.stale = await app.page.evaluate(() => { persisted.pelvicProfile = 'tight'; return null; })
            .then(() => practiceView(app.page));
    }, 120_000);
    afterAll(async () => { await app?.close(); });

    test('a member screened standard gets the contraction and no note', () => {
        const v = views.standard;
        expect(v.steps).toEqual([PRACTICE.breathing, PRACTICE.kegel, PRACTICE.reverseRelease]);
        expect(v.picker.recommended).toContain(PRACTICE.kegel);
        expect(v.picker.note).toBe('');
        expect(v.card).toBe('');
    });

    test('a member screened tight gets release in its place and the screener line', () => {
        const v = views.tight;
        expect(v.steps).toEqual([PRACTICE.breathing, PRACTICE.floorRelease, PRACTICE.reverseRelease]);
        expect(v.stored).toEqual(v.steps);
        expect(v.picker.recommended).not.toContain(PRACTICE.kegel);
        expect(v.picker.locked).toEqual([0, 3]);
        expect(v.picker.note).toBe(TIGHT_LINE);
        expect(v.card).toBe(TIGHT_LINE);
    });

    test('a member not yet screened gets release in its place and the check line', () => {
        const v = views.unscreened;
        expect(v.steps).toEqual([PRACTICE.breathing, PRACTICE.floorRelease, PRACTICE.reverseRelease]);
        expect(v.picker.recommended).not.toContain(PRACTICE.kegel);
        expect(v.picker.note).toBe(UNSCREENED_LINE);
        expect(v.card).toBe(UNSCREENED_LINE);
    });

    test('a stale stored contraction is never handed out once the gate has closed', () => {
        const v = views.stale;
        expect(v.stored).toContain(PRACTICE.kegel);            // the record is left as written
        expect(v.steps).not.toContain(PRACTICE.kegel);         // but what Today offers is rebuilt
        expect(v.steps).not.toContain(PRACTICE.enduranceHold);
        expect(v.picker.recommended).not.toContain(PRACTICE.kegel);
        expect(v.card).toBe(TIGHT_LINE);
        expect(app.errors).toEqual([]);
    });
});

describe('an existing member\'s stored week is replaced from tomorrow, and nothing before it', () => {
    /* Today is Thursday 2026-12-17. The stored plans were generated on Monday
       under the version-1 Last Longer week, exactly as a member on the
       previous release has them. */
    const THU = 3;
    const OLD_STAMINA = ['stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest', 'rest'];
    let app, before, after;
    beforeAll(async () => {
        app = await openApp({ clock: DAY(THU), timezoneId: 'UTC' });
        await signIn(app.page, { id: 'gw-existing', loaded: false });
        before = await app.page.evaluate(async ({ old, monday }) => {
            const tables = { routines: ROUTINES, difficulties: DIFFICULTIES, girthCircuit: GIRTH_CIRCUIT,
                directionals: DIRECTIONALS, exExperience: EX_EXPERIENCE };
            const programme = { key: null, version: 1, adoptedAt: null, custom: false, cyclePosition: null,
                migration: { source: 'preset', presetKey: 'stamina', reason: 'preset_shape_matches_stated_goal', classifiedAt: '2026-11-01' } };
            const v1 = window.BP.cutoverPlan({ permitted: true, programme, existingPlans: [],
                presets: { stamina: old }, tables, tier: 'intermediate', now: new Date(monday),
                dailyPracticeFor: (date, slot) => window.BP.dailyPracticeItems(window.BP.buildPelvicPracticePlan(
                    { date, dayKind: slot === 'rest' ? 'rest' : 'primary', profile: 'standard' })) });
            const dayPlans = v1.dayPlans.map(p => ({ ...p, generatedFrom: { ...p.generatedFrom, version: 1 } }));
            const sessionLog = [{ date: '2026-12-14T18:00:00.000Z', routineType: 'stamina', eq: 7, rpe: 5, xpEarned: 15, note: '' }];
            const progressionLedger = [{ weekKey: '2026_w50', targetSessions: 3, qualifyingSessions: 1, verdict: 'missed' }];
            try { localStorage.setItem(getTodayKey(), '1250'); } catch (e) {}
            window.__row = {
                id: 'gw-existing', total_xp: 400, difficulty: 'intermediate', schedule: old,
                completed_days: [true, false, false, false, false, false, false],
                session_log: sessionLog, measurements: [], seen_milestones: [], progression_ledger: progressionLedger,
                all_time_session_count: 12, xp_migrated: true, week_key: '', primary_goal: 'stamina',
                pelvic_profile: 'standard', programme: { ...programme, key: 'lastLonger', version: 1 },
                day_plans: dayPlans, updated_at: new Date().toISOString(),
            };
            await loadPersisted();
            return JSON.parse(JSON.stringify({ dayPlans: persisted.dayPlans, sessionLog: persisted.sessionLog,
                ledger: persisted.progressionLedger, hydration: localStorage.getItem(getTodayKey()),
                programme: persisted.programme }));
        }, { old: OLD_STAMINA, monday: DAY(0).toISOString() });
        after = await app.page.evaluate(() => {
            renderDashboard();
            return JSON.parse(JSON.stringify({ dayPlans: persisted.dayPlans, sessionLog: persisted.sessionLog,
                ledger: persisted.progressionLedger, hydration: localStorage.getItem(getTodayKey()),
                programme: persisted.programme, schedule: persisted.schedule }));
        });
    }, 90_000);
    afterAll(async () => { await app?.close(); });

    test('the member really started on the old week', () => {
        expect(before.programme.version).toBe(1);
        expect(before.dayPlans.every(p => p.generatedFrom.version === 1)).toBe(true);
        expect(before.dayPlans.find(p => p.date === DATE(0)).primarySession).toBeNull();   // old Monday was rest
    });

    test('every plan dated after today is the new week, at version 2', () => {
        const future = after.dayPlans.filter(p => p.date > DATE(THU));
        expect(future.map(p => p.date)).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22',
            '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
        const want = legacyScheduleFor('stamina');
        for (const p of future) {
            const weekday = new Date(p.date + 'T12:00:00Z').getUTCDay();
            expect(p.generatedFrom, p.date).toEqual({ programmeKey: 'lastLonger', version: 2 });
            expect(p.primarySession ? p.primarySession.type : 'rest', p.date).toBe(want[weekday]);
        }
        expect(after.programme.version).toBe(2);
        expect(after.schedule).toEqual(want);
    });

    test('today and every past plan are byte-identical', () => {
        const kept = before.dayPlans.filter(p => p.date <= DATE(THU));
        expect(kept.length).toBe(4);
        for (const p of kept) expect(after.dayPlans.find(n => n.date === p.date), p.date).toEqual(p);
    });

    test('the session log, closed ledger weeks and hydration are untouched', () => {
        expect(after.sessionLog).toEqual(before.sessionLog);
        /* Closed weeks are historical truth and are byte-identical. The live
           week (2026_w51) is re-recorded on every load by the existing rule,
           against the schedule held now; Last Longer has three sessions in
           both the old and the new week, so its target is unchanged. */
        expect(after.ledger.filter(r => r.weekKey !== '2026_w51')).toEqual(before.ledger.filter(r => r.weekKey !== '2026_w51'));
        expect(after.ledger.find(r => r.weekKey === '2026_w51')).toMatchObject({ targetSessions: 3, qualifyingSessions: 1 });
        expect(after.hydration).toBe('1250');
        expect(after.hydration).toBe(before.hydration);
        expect(app.errors).toEqual([]);
    });
});

describe('a member who skipped the goal question still gets their first choice immediately', () => {
    /* Their generated Size week used to equal the default week, which is what
       selectGoal's "untouched" test compares against. It no longer does, and
       without care their first goal would be queued for next Monday behind a
       confirmation. */
    let app, r;
    beforeAll(async () => {
        app = await openApp({ row: null, clock: DAY(1), timezoneId: 'UTC' });
        await app.page.evaluate(() => { window.__members = ['skip@example.com']; });
        await authSignIn(app.page, { id: 'SKIP1', email: 'skip@example.com', row: null });
        r = await app.page.evaluate(() => {
            finishOnboarding(); renderDashboard();
            const cut = JSON.parse(JSON.stringify(persisted.programme));
            let asked = 0; const original = window.confirm;
            window.confirm = () => { asked++; return true; };
            try { selectGoal('stamina'); } finally { window.confirm = original; }
            return { cut, asked, programme: persisted.programme, schedule: persisted.schedule,
                     note: document.getElementById('goal-confirm').textContent };
        });
    }, 60_000);
    afterAll(async () => { await app?.close(); });

    test('they were on the default cohort\'s Size programme first', () => {
        expect(r.cut.migration.source).toBe('default');
        expect(r.cut.key).toBe('size');
    });

    test('the choice applies today, with no confirmation and no queued change', () => {
        expect(r.asked).toBe(0);
        expect(r.programme.key).toBe('lastLonger');
        expect(r.programme.pendingChange == null).toBe(true);
        expect(r.schedule).toEqual(legacyScheduleFor('stamina'));
        expect(r.note).toBe('Weekly schedule set for lasting longer.');
        expect(app.errors).toEqual([]);
    });
});

describe('a zero-session member can change their mind, and only they can', () => {
    /* In version 1 the Size preset WAS the default week, so a member with no
       sessions who chose Size stayed "untouched" and their next choice
       applied today too. The new Size week restores that by being one of the
       two weeks selectGoal treats as the app's own. A member with a session,
       or one on another goal's week, is still asked and queued for Monday. */
    const freshAccount = async (id) => {
        const app = await openApp({ row: null, clock: DAY(1), timezoneId: 'UTC' });
        await app.page.evaluate((id) => { window.__members = [id + '@example.com']; }, id);
        await authSignIn(app.page, { id, email: id + '@example.com', row: null });
        await app.page.evaluate(() => { finishOnboarding(); renderDashboard(); });
        return app;
    };
    const choose = (app, goal) => app.page.evaluate((goal) => {
        let asked = 0; const original = window.confirm;
        window.confirm = () => { asked++; return true; };
        try { selectGoal(goal); } finally { window.confirm = original; }
        return { asked, key: persisted.programme.key, pending: persisted.programme.pendingChange || null,
                 schedule: persisted.schedule.slice(), goal: persisted.primaryGoal,
                 note: document.getElementById('goal-confirm').textContent };
    }, goal);
    const apps = [];
    afterAll(async () => { for (const a of apps) await a.close().catch(() => {}); });

    test('chooses Size, then Lasting longer: both apply today, no confirmation, nothing queued', async () => {
        const app = await freshAccount('MIND1'); apps.push(app);
        const first = await choose(app, 'size');
        expect(first.asked).toBe(0);
        expect(first.key).toBe('size');
        expect(first.schedule).toEqual(legacyScheduleFor('size'));
        const second = await choose(app, 'stamina');
        expect(second.asked).toBe(0);
        expect(second.key).toBe('lastLonger');
        expect(second.pending).toBe(null);
        expect(second.schedule).toEqual(legacyScheduleFor('stamina'));
        expect(second.note).toBe('Weekly schedule set for lasting longer.');
        expect(app.errors).toEqual([]);
    }, 60_000);

    test('a member with one session is asked, and the change waits for Monday', async () => {
        const app = await freshAccount('MIND2'); apps.push(app);
        await app.page.evaluate(() => {
            persisted.allTimeSessionCount = 1;
            persisted.sessionLog = [{ date: new Date(Date.now() - 864e5).toISOString(), routineType: 'length', xpEarned: 10, sid: 'one' }];
        });
        const r = await choose(app, 'stamina');
        expect(r.asked).toBe(1);
        expect(r.key).toBe('size');
        expect(r.pending).not.toBe(null);
        expect(r.pending.key).toBe('lastLonger');
    }, 60_000);

    test('a zero-session member on the Last Longer week choosing Size is asked, and it waits for Monday', async () => {
        const app = await freshAccount('MIND3'); apps.push(app);
        const first = await choose(app, 'stamina');
        expect(first.asked).toBe(0);
        expect(first.schedule).toEqual(legacyScheduleFor('stamina'));
        const r = await choose(app, 'size');
        expect(r.asked).toBe(1);
        expect(r.key).toBe('lastLonger');
        expect(r.pending).not.toBe(null);
        expect(r.pending.key).toBe('size');
    }, 60_000);
});

describe('an unclassified member is migrated on the week the app wrote, never on a coincidence', () => {
    /* The classifier's own standard: prefer a false negative. No earlier
       build wrote the CURRENT preset weeks, so an unclassified member holding
       one arranged it themselves. Only the stated goal's legacy week is
       evidence, and it moves them onto the goal's new week. */
    const load = (app, goal, week) => app.page.evaluate(async ({ goal, week }) => {
        try { localStorage.removeItem('bp_data_' + currentUser.id); } catch (e) {}
        window.__row = {
            id: 'gw-cls', total_xp: 300, difficulty: 'intermediate', schedule: week,
            completed_days: [false, false, false, false, false, false, false],
            session_log: [], measurements: [], seen_milestones: [], all_time_session_count: 8,
            xp_migrated: true, week_key: '', primary_goal: goal, pelvic_profile: 'standard',
            programme: null, day_plans: [], updated_at: new Date().toISOString(),
        };
        await loadPersisted();
        renderDashboard();
        return JSON.parse(JSON.stringify({ programme: persisted.programme, plans: persisted.dayPlans.length,
            schedule: persisted.schedule }));
    }, { goal, week });
    let app;
    beforeAll(async () => {
        app = await openApp({ clock: DAY(1), timezoneId: 'UTC' });
        await signIn(app.page, { id: 'gw-cls', loaded: false });
    }, 60_000);
    afterAll(async () => { await app?.close(); });

    const KEYS = { size: 'size', stamina: 'lastLonger', eq: 'erectionQuality', all: 'everything' };
    for (const goal of ['size', 'stamina', 'eq', 'all']) {
        test(`${goal}: holding the CURRENT preset week, they stay custom, nothing generated, week untouched`, async () => {
            const week = legacyScheduleFor(goal);
            const r = await load(app, goal, week);
            expect(r.programme.custom).toBe(true);
            expect(r.programme.key).toBe(null);
            expect(r.programme.migration.reason).toBe('preset_shape_without_matching_goal');
            expect(r.plans).toBe(0);
            expect(r.schedule).toEqual(week);
        }, 60_000);

        test(`${goal}: holding the legacy week, they migrate onto the new week`, async () => {
            const r = await load(app, goal, LEGACY_PRESET_WEEKS[goal]);
            expect(r.programme.custom).toBe(false);
            expect(r.programme.migration.source).toBe('preset');
            expect(r.programme.migration.presetKey).toBe(goal);
            expect(r.programme.key).toBe(KEYS[goal]);
            expect(r.plans).toBeGreaterThanOrEqual(8);
            expect(r.schedule).toEqual(legacyScheduleFor(goal));
            expect(app.errors).toEqual([]);
        }, 60_000);
    }
});

describe('a goal change queued before the deploy keeps the plans and the column in step', () => {
    /* A Last Longer member queued a switch to Size on the previous release,
       so every stored plan is version 1 and this week's are the OLD stamina
       week. Today is Thursday 2026-12-17. The column is projected from the
       CURRENT Last Longer week (the notification function reads it), so the
       plans from tomorrow to Sunday must be that week too. Today's plan is
       immutable and stays as written: the one stated exception. */
    const THU = 3;
    const OLD = { stamina: ['stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest', 'rest'],
                  size: ['length', 'girth', 'rest', 'length', 'girth', 'rest', 'rest'] };
    let app, before, after;
    beforeAll(async () => {
        app = await openApp({ clock: DAY(THU), timezoneId: 'UTC' });
        await signIn(app.page, { id: 'gw-queued', loaded: false });
        before = await app.page.evaluate(async ({ old, monday, tuesday }) => {
            const tables = { routines: ROUTINES, difficulties: DIFFICULTIES, girthCircuit: GIRTH_CIRCUIT,
                directionals: DIRECTIONALS, exExperience: EX_EXPERIENCE };
            const practice = (date, slot) => window.BP.dailyPracticeItems(window.BP.buildPelvicPracticePlan(
                { date, dayKind: slot === 'rest' ? 'rest' : 'primary', profile: 'standard' }));
            const programme = { key: null, version: 1, adoptedAt: null, custom: false, cyclePosition: null,
                migration: { source: 'preset', presetKey: 'stamina', reason: 'preset_shape_matches_stated_goal', classifiedAt: '2026-11-01' } };
            const v1 = window.BP.cutoverPlan({ permitted: true, programme, existingPlans: [], presets: old,
                tables, tier: 'intermediate', now: new Date(monday), dailyPracticeFor: practice });
            const queued = window.BP.goalChangePlan({ goal: 'size', programme: v1.programme, existingPlans: v1.dayPlans,
                legacySchedule: v1.schedule, presets: old, tables, tier: 'intermediate', now: new Date(tuesday),
                dailyPracticeFor: practice });
            const dayPlans = queued.dayPlans.map(p => ({ ...p, generatedFrom: { ...p.generatedFrom, version: 1 } }));
            try { localStorage.removeItem('bp_data_' + currentUser.id); } catch (e) {}
            window.__row = {
                id: 'gw-queued', total_xp: 400, difficulty: 'intermediate', schedule: queued.schedule,
                completed_days: [false, false, false, false, false, false, false],
                session_log: [], measurements: [], seen_milestones: [], all_time_session_count: 12,
                xp_migrated: true, week_key: '', primary_goal: 'size', pelvic_profile: 'standard',
                programme: { ...queued.programme, version: 1 }, day_plans: dayPlans,
                updated_at: new Date().toISOString(),
            };
            return JSON.parse(JSON.stringify({ dayPlans, programme: queued.programme }));
        }, { old: OLD, monday: DAY(0).toISOString(), tuesday: DAY(1).toISOString() });
        after = await app.page.evaluate(async () => {
            await loadPersisted();
            renderDashboard();
            window.__writes = [];
            _flushSaveNow();
            await new Promise(r => setTimeout(r, 60));
            return JSON.parse(JSON.stringify({ dayPlans: persisted.dayPlans, schedule: persisted.schedule,
                programme: persisted.programme, written: (window.__writes[0] || {}).schedule }));
        });
    }, 90_000);
    afterAll(async () => { await app?.close(); });

    const slotOf = (p) => p.mode === 'rest' || !p.primarySession ? 'rest' : p.primarySession.type;
    const weekday = (date) => new Date(date + 'T12:00:00Z').getUTCDay();

    test('the fixture is a queued change from the previous release', () => {
        expect(before.programme.key).toBe('lastLonger');
        expect(before.programme.pendingChange).toMatchObject({ key: 'size', effectiveDate: '2026-12-21' });
        expect(before.dayPlans.every(p => p.generatedFrom.version === 1)).toBe(true);
    });

    test('the column is the current Last Longer week, in memory and in the save', () => {
        expect(after.programme.key).toBe('lastLonger');
        expect(after.programme.pendingChange).toMatchObject({ key: 'size', effectiveDate: '2026-12-21' });
        expect(after.schedule).toEqual(legacyScheduleFor('stamina'));
        expect(after.written).toEqual(legacyScheduleFor('stamina'));
    });

    test('every plan from tomorrow to Sunday matches the column; today is kept as written', () => {
        const today = DATE(THU);
        const todayPlan = after.dayPlans.find(p => p.date === today);
        expect(todayPlan).toEqual(before.dayPlans.find(p => p.date === today));
        /* The stated exception: today's immutable version-1 plan is the old
           week's Thursday Stamina, where the current week rests. */
        expect(todayPlan.generatedFrom.version).toBe(1);
        expect(slotOf(todayPlan)).toBe('stamina');
        expect(after.schedule[weekday(today)]).toBe('rest');

        const between = after.dayPlans.filter(p => p.date > today && p.date < '2026-12-21');
        expect(between.map(p => p.date)).toEqual(['2026-12-18', '2026-12-19', '2026-12-20']);
        for (const p of between) {
            expect(p.generatedFrom, p.date).toEqual({ programmeKey: 'lastLonger', version: 2 });
            expect(slotOf(p), p.date).toBe(after.schedule[weekday(p.date)]);
        }
    });

    test('from the effective date the plans are the new goal\'s', () => {
        const next = after.dayPlans.filter(p => p.date >= '2026-12-21');
        expect(next.length).toBe(7);
        const want = legacyScheduleFor('size');
        for (const p of next) {
            expect(p.generatedFrom, p.date).toEqual({ programmeKey: 'size', version: 2 });
            expect(slotOf(p), p.date).toBe(want[weekday(p.date)]);
        }
        expect(app.errors).toEqual([]);
    });
});

describe('a saved practice step is not a permit: resume re-applies the gate', () => {
    /* normalisePelvicPracticePlan accepts Kegel (0) and Endurance Hold (3),
       so a draft saved while contractions were allowed carries them back in.
       The resume-time check against isExerciseBlocked is the only barrier
       for a member whose state changed between pausing and resuming. */
    const CONTRACTIONS = [PRACTICE.kegel, PRACTICE.enduranceHold];
    const CASES = [
        ['re-screened tight', () => { persisted.pelvicProfile = 'tight'; }],
        ['no longer screened', () => { persisted.pelvicProfile = ''; }],
        ['last practice reported tense', () => {
            /* Yesterday's practice, so today's is still to do. */
            const yesterday = new Date(Date.now() - 864e5);
            persisted.sessionLog = [{ date: yesterday.toISOString(), routineType: 'recovery', pelvicCare: true,
                pelvicPractice: { v: 1, date: window.BP.planDateKey(yesterday), mode: 'daily', completedIndices: [8], feedback: 'tense' } }];
        }],
    ];
    const apps = [];
    afterAll(async () => { for (const a of apps) await a.close().catch(() => {}); });

    for (const [label, change] of CASES) {
        test(`${label}: the resumed plan holds no contraction and the runner never serves one`, async () => {
            const app = await openApp({ clock: DAY(4), timezoneId: 'UTC' }); apps.push(app);
            await signIn(app.page, { id: 'gw-resume' });
            const r = await app.page.evaluate(({ changeSrc }) => {
                persisted.pelvicProfile = 'standard';
                persisted.sessionLog = [];
                const today = window.BP.planDateKey(new Date());
                const plan = { v: 1, date: today, mode: 'daily', steps: [
                    { id: 'breathing', index: 8, sets: 1, duration: 120, restDur: 0 },
                    { id: 'kegel', index: 0, sets: 1, duration: 60, restDur: 0 },
                    { id: 'enduranceHold', index: 3, sets: 1, duration: 60, restDur: 0 },
                ] };
                const savedAllowed = [0, 3].map(i => isExerciseBlocked(i));
                const accepted = window.BP.normalisePelvicPracticePlan(plan);
                localStorage.setItem('bp_session_draft_' + currentUser.id, JSON.stringify({
                    v: DRAFT_SCHEMA_VERSION, exerciseIndex: 0, setIndex: 0, routineType: 'stamina',
                    directionalIndex: 0, xp: 0, eqStepIndices: null, girthRound: 0, girthTotalRounds: 0,
                    dailyPelvicPhase: true, dailyPelvicDone: false, dailyPracticeOnly: false, dailyPracticeRecoveryDay: false,
                    pelvicPracticePlan: plan, pelvicPracticeIndex: 1, practiceCompletedIndices: [8],
                    recoveryDoseByIndex: {}, recoveryQueue: null, recoveryQueuePos: 0,
                    sessionStartTime: Date.now() - 3e5, savedAt: Date.now(), prescription: null,
                }));
                eval(`(${changeSrc})()`);
                const blockedNow = [0, 3].map(i => isExerciseBlocked(i));
                resumeSession();
                const resumed = session.pelvicPracticePlan ? session.pelvicPracticePlan.steps.map(s => s.index) : [];
                const served = [];
                const saved = session.pelvicPracticeIndex;
                session.dailyPelvicPhase = true;
                for (let n = 0; n < (session.pelvicPracticePlan ? session.pelvicPracticePlan.steps.length : 0); n++) {
                    session.pelvicPracticeIndex = n;
                    served.push(getCurEx().title);
                }
                session.pelvicPracticeIndex = saved;
                return { savedAllowed, accepted: !!accepted && accepted.steps.map(s => s.index),
                         blockedNow, resumed, served,
                         contractionTitles: [0, 3].map(i => ROUTINES.recovery[i].title) };
            }, { changeSrc: change.toString() });
            /* The draft really carried contractions the member was allowed when it was saved. */
            expect(r.savedAllowed).toEqual([false, false]);
            expect(r.accepted).toEqual([8, 0, 3]);
            expect(r.blockedNow).toEqual([true, true]);
            expect(r.served.length).toBeGreaterThan(0);
            for (const i of CONTRACTIONS) expect(r.resumed, `index ${i}`).not.toContain(i);
            for (const t of r.contractionTitles) expect(r.served, t).not.toContain(t);
            expect(app.errors).toEqual([]);
        }, 60_000);
    }
});
