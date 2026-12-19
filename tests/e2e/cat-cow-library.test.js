import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { openApp, signIn } from './harness.js';
import { LEGACY_PRESET_WEEKS } from '../../src/programmeMigration.js';

/**
 * Cat-Cow in the shared Recovery library, through the real page.
 *
 * It was already the tenth entry of ROUTINES.recovery and already listed in the
 * picker for every member, but unfinished: no picker details (so a placeholder
 * icon and no category), a "Select All 9" label that selected ten, and no
 * place in the daily-practice engine. It is now a complete member of the
 * library, available to every goal and pinned to no weekday.
 *
 * Thursday 2026-12-17 (a rest day in every week) is used for the plan tests.
 */
const THU = new Date(Date.UTC(2026, 11, 17, 12));
const CAT = { id: 'catCow', index: 9, sets: 2, duration: 45, restDur: 15 };

async function member(app, id, profile) {
    await signIn(app.page, { id });
    await app.page.evaluate(({ profile, week }) => {
        persisted.programme = null; persisted.dayPlans = []; persisted.primaryGoal = 'stamina';
        persisted.schedule = week.slice(); persisted.pelvicProfile = profile;
        persisted.allTimeSessionCount = 12; persisted.sessionLog = [];
        renderDashboard();
    }, { profile, week: LEGACY_PRESET_WEEKS.stamina });
}

describe('Cat-Cow is a finished member of the Recovery library', () => {
    let app, picker, selectAll;
    beforeAll(async () => {
        app = await openApp({ clock: THU, timezoneId: 'UTC' });
        await member(app, 'cc-standard', 'standard');
        picker = await app.page.evaluate(() => {
            goToRecoveryPicker();
            const cards = [...document.querySelectorAll('#recovery-ex-list .ex-pick-card')];
            const cat = cards.find(c => +c.dataset.idx === 9);
            return {
                recovery: ROUTINES.recovery.length, meta: RECOVERY_META.length,
                titles: cards.map(c => c.querySelector('p').textContent.trim()),
                placeholders: cards.filter(c => c.querySelector('.ex-pick-top i.fa-circle')).length,
                icon: cat.querySelector('.ex-pick-top i.fa-cat') ? 'fa-cat' : '',
                text: cat.querySelector('.ex-pick-top').textContent.replace(/\s+/g, ' ').trim(),
                benefit: cat.querySelector('.ex-pick-benefit').textContent.trim(),
                tod: [...cat.querySelectorAll('.ex-pick-tod')].map(x => x.textContent.trim()),
                label: document.getElementById('recovery-select-all-btn').textContent.trim(),
            };
        });
        selectAll = {};
        for (const profile of ['standard', 'tight']) {
            await app.page.evaluate((profile) => { persisted.pelvicProfile = profile; goToRecoveryPicker(); }, profile);
            selectAll[profile] = await app.page.evaluate(() => {
                document.getElementById('recovery-select-all-btn').click();
                return { label: document.getElementById('recovery-select-all-btn').textContent.trim(),
                         selected: selectedRecoveryIndices.slice(),
                         cards: document.querySelectorAll('#recovery-ex-list .ex-pick-card.selected').length };
            });
        }
    }, 90_000);
    afterAll(async () => { await app?.close(); });

    test('the picker lists it as the tenth exercise, with its own icon, category, time of day and benefit', () => {
        expect(picker.titles).toHaveLength(10);
        expect(picker.titles[9]).toBe('Cat-Cow');
        expect(picker.icon).toBe('fa-cat');
        expect(picker.text).toContain('Spine + Hips');
        expect(picker.tod).toEqual(['morning', 'afternoon']);
        expect(picker.benefit).toMatch(/^A slow, breath-led movement for the spine and hips/);
    });

    test('every exercise in the library has picker details, so the next one cannot ship unfinished', () => {
        expect(picker.meta).toBe(picker.recovery);
        expect(picker.placeholders).toBe(0);
    });

    test('Select All says how many there are and selects every exercise the member may do', () => {
        expect(picker.label).toBe('Select All 10');
        expect(selectAll.standard.label).toBe('Select All 10');
        expect(selectAll.standard.selected).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(selectAll.standard.cards).toBe(10);
        /* Screened tight: the two contractions stay locked; Cat-Cow is not one. */
        expect(selectAll.tight.label).toBe('Select All 10');
        expect(selectAll.tight.selected).toEqual([1, 2, 4, 5, 6, 7, 8, 9]);
    });

    test('the two places that count the library say ten, and the Help list describes it', async () => {
        const r = await app.page.evaluate(() => ({
            tile: [...document.querySelectorAll('p')].filter(p => /exercises — breathing/.test(p.textContent)).map(p => p.textContent.trim()),
            help: document.getElementById('m-recovery').textContent,
        }));
        expect(r.tile).toHaveLength(2);
        for (const t of r.tile) expect(t).toMatch(/^10 exercises/);
        expect(r.help).toContain('Cat-Cow');
        expect(app.errors).toEqual([]);
    });
});

describe('a plan that holds Cat-Cow runs like any other practice', () => {
    let app, std, tight, summary;
    /** Today's stored plan (Thursday, rest: breathing, release, one mobility item) with Cat-Cow as the mobility step. */
    const withCat = () => app.page.evaluate(() => {
        goToStep(0); renderDashboard();
        const plan = persisted.dayPlans.find(p => p.date === window.BP.planDateKey(new Date()));
        const dose = plan.dailyPractice[0].dose;
        dose.steps = dose.steps.slice(0, 2).concat([{ id: 'catCow', index: 9, sets: 2, duration: 45, restDur: 15 }]);
        renderDashboard();
        const p = currentPelvicPracticePlan();
        goToRecoveryPicker();
        const card = document.querySelector('#recovery-ex-list .ex-pick-card[data-idx="9"]');
        goToStep(0); renderDashboard();
        return {
            steps: p.steps.map(s => s.index), mode: p.mode,
            note: document.getElementById('daily-pelvic-note').textContent.trim(),
            adjustedHidden: document.getElementById('daily-pelvic-adjusted').classList.contains('hidden'),
            recommended: getDailyRecommended(),
            badge: /Today/.test(card.querySelector('.ex-pick-top').textContent), locked: card.classList.contains('pick-locked'),
            selected: card.classList.contains('selected'),
            seconds: window.BP.practiceSeconds(p),
        };
    });
    beforeAll(async () => {
        app = await openApp({ clock: THU, timezoneId: 'UTC' });
        await member(app, 'cc-plan-std', 'standard'); std = await withCat();
        await member(app, 'cc-plan-tight', 'tight'); tight = await withCat();
        summary = await app.page.evaluate(() => window.BP.PRACTICE_EXERCISES.catCow);
    }, 90_000);
    afterAll(async () => { await app?.close(); });

    test('the stored plan is valid: Today names it as mobility and counts its time', () => {
        expect(summary).toBe(9);
        for (const v of [std, tight]) {
            expect(v.steps).toEqual([8, 1, 9]);
            expect(v.mode).toBe('daily');
            expect(v.note).toMatch(/ · Breathing, release & mobility\.$/);
            expect(v.seconds).toBe(120 + 45 + 2 * 45 + 15);
        }
    });

    test('the picker recommends and pre-selects it, and a member the contraction gate blocks keeps it', () => {
        for (const v of [std, tight]) {
            expect(v.recommended).toEqual([8, 1, 9]);
            expect(v.badge).toBe(true);
            expect(v.selected).toBe(true);
            expect(v.locked).toBe(false);
            expect(v.adjustedHidden, 'no substitution happened, so no adjustment note').toBe(true);
        }
        expect(app.errors).toEqual([]);
    });
});
