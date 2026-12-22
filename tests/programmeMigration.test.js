import { describe, test, expect } from 'vitest';
import {
    classifyLegacySchedule, migrationProgramme, mayGenerateOver,
    PROGRAMME_SOURCE, CLASSIFY_REASON, PROGRAMME_VERSION, LEGACY_PRESET_WEEKS,
} from '../src/programmeMigration.js';
import { legacyScheduleFor } from '../src/weeklyTemplates.js';

/**
 * The classifier decides whether generation may touch a member's week, so
 * every test here is ultimately one question: can a week somebody arranged
 * themselves ever come back as attributable?
 *
 * The matrix at the bottom is exhaustive on purpose. A spot check would have
 * missed the collision that shapes the whole table, which is that the `size`
 * preset is byte-identical to the factory default.
 */

/* The preset arrays as they shipped in programme content version 1, and the
   real DEFAULT_PERSISTED week. The rules below are tested against this
   injected table, which is still a valid table for them; the CURRENT presets
   (the goal-based weekly templates) and the version-1 weeks the classifier
   now recognises are tested in the block at the end of this file, and a
   browser test asserts the page passes the current ones. */
const PRESETS = {
    size:    ['length', 'girth', 'rest', 'length', 'girth', 'rest', 'rest'],
    stamina: ['stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest', 'rest'],
    eq:      ['stamina', 'rest', 'length', 'rest', 'stamina', 'rest', 'rest'],
    all:     ['length', 'girth', 'rest', 'stamina', 'length', 'rest', 'rest'],
};
const DEFAULT_WEEK = ['length', 'girth', 'rest', 'length', 'girth', 'rest', 'rest'];

/** A week no preset produces. Three days of girth is nobody's preset. */
const HANDMADE = ['girth', 'girth', 'rest', 'girth', 'rest', 'stamina', 'rest'];

/** Only the three types the original app could assign, which is a real shape. */
const OLD_HANDMADE = ['length', 'rest', 'girth', 'rest', 'length', 'girth', 'rest'];

const classify = (over = {}) => classifyLegacySchedule({
    schedule: DEFAULT_WEEK,
    scheduleRepaired: false,
    primaryGoal: '',
    presets: PRESETS,
    defaultSchedule: DEFAULT_WEEK,
    ...over,
});

describe('the collision the version-1 table was built around', () => {
    test('the version-1 size preset really is the factory default, byte for byte', () => {
        /* If this ever stops being true, rules 4, 5 and 6 need rereading:
           the default week would no longer be a preset week and the
           "contradicts stated goal" case changes shape. */
        expect(PRESETS.size).toEqual(DEFAULT_WEEK);
    });

    test('no other preset collides with the default or with another preset', () => {
        const serialised = Object.entries(PRESETS).map(([k, v]) => [k, JSON.stringify(v)]);
        const dupes = serialised.filter(([, v], i) =>
            serialised.findIndex(([, w]) => w === v) !== i);
        expect(dupes.map(([k]) => k)).toEqual([]);
    });
});

describe('a week this build cannot read is never attributable', () => {
    /* Rule 1. The module is tested directly, so a readable week is a
       precondition it checks rather than one it inherits from the page. */
    const unreadable = [
        ['a short array',            ['length', 'girth', 'rest']],
        ['a long array',             [...DEFAULT_WEEK, 'rest']],
        ['not an array',             'rest'],
        ['null',                     null],
        ['undefined',                undefined],
        ['an object',                { 0: 'length' }],
        ['a type outside the vocabulary', ['length', 'pump', 'rest', 'length', 'girth', 'rest', 'rest']],
        ['an empty slot',            ['length', '', 'rest', 'length', 'girth', 'rest', 'rest']],
        ['a non-string slot',        ['length', 3, 'rest', 'length', 'girth', 'rest', 'rest']],
        ['a hole',                   ['length', undefined, 'rest', 'length', 'girth', 'rest', 'rest']],
    ];

    test.each(unreadable)('%s is custom, with unreadable_shape', (_label, schedule) => {
        const r = classify({ schedule });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.UNREADABLE_SHAPE);
        expect(r.presetKey).toBe(null);
    });

    test('no input at all is custom rather than a throw', () => {
        expect(classifyLegacySchedule().verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(classifyLegacySchedule(null).verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(classifyLegacySchedule('nonsense').verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
    });

    test('a caller cannot widen the vocabulary to make a strange week readable', () => {
        /* classifySlot is called with no options on purpose. If this module
           ever passed options through, a caller could declare 'pump' a
           primary type and a week holding it would classify as readable. */
        const r = classify({
            schedule: ['pump', 'pump', 'rest', 'pump', 'pump', 'rest', 'rest'],
            primaryTypes: ['pump'],
            restTypes: ['rest'],
        });
        expect(r.reason).toBe(CLASSIFY_REASON.UNREADABLE_SHAPE);
    });
});

describe('a repaired schedule is never attributable', () => {
    /* Rule 2, and the reason it sits ahead of every shape comparison: by the
       time anything reads persisted.schedule the repair has already happened
       and is invisible in the value. A truncated week repaired into something
       that happens to equal a preset must not become auto-migratable. */
    test('the default week, repaired, is custom and not default', () => {
        const r = classify({ scheduleRepaired: true });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.REPAIRED);
    });

    test('a preset matching the stated goal, repaired, is still custom', () => {
        const r = classify({
            schedule: PRESETS.stamina, primaryGoal: 'stamina', scheduleRepaired: true,
        });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.REPAIRED);
        expect(r.presetKey).toBe(null);
    });

    test('only an explicit true counts, so a missing signal is not a repair', () => {
        /* The page always supplies it. A caller that forgets must not have
           every member silently classified custom, which would look like the
           safe direction and would actually hide a wiring bug. */
        expect(classify({ scheduleRepaired: undefined }).verdict).toBe(PROGRAMME_SOURCE.DEFAULT);
        expect(classify({ scheduleRepaired: 'yes' }).verdict).toBe(PROGRAMME_SOURCE.DEFAULT);
        expect(classify({ scheduleRepaired: 1 }).verdict).toBe(PROGRAMME_SOURCE.DEFAULT);
    });
});

describe('a goal this build cannot interpret is never used to attribute a shape', () => {
    /* Rule 3. The goal vocabulary has never changed in production, so this is
       reached through an imported backup or a future vocabulary change. */
    test('an unknown goal makes an exact preset match custom anyway', () => {
        const r = classify({ schedule: PRESETS.stamina, primaryGoal: 'girth-focus' });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.UNKNOWN_GOAL);
    });

    test('an unknown goal makes the default week custom too', () => {
        const r = classify({ primaryGoal: 'bulk' });
        expect(r.reason).toBe(CLASSIFY_REASON.UNKNOWN_GOAL);
    });

    test('a non-string goal is treated as never answered, not as unknown', () => {
        /* null and undefined are what an older row gives for a column that
           did not exist. That is "never answered", which rule 5 handles. */
        expect(classify({ primaryGoal: null }).reason).toBe(CLASSIFY_REASON.DEFAULT_NO_GOAL);
        expect(classify({ primaryGoal: undefined }).reason).toBe(CLASSIFY_REASON.DEFAULT_NO_GOAL);
    });

    test('a goal that only looks like a key is still unknown', () => {
        /* hasOwnProperty, not `in`, so an inherited name cannot pass. */
        expect(classify({ primaryGoal: 'toString' }).reason).toBe(CLASSIFY_REASON.UNKNOWN_GOAL);
        expect(classify({ primaryGoal: 'constructor' }).reason).toBe(CLASSIFY_REASON.UNKNOWN_GOAL);
    });
});

describe('the exhaustive matrix: every shape against every goal', () => {
    /* Six shapes by five goal values. Each cell states the verdict AND the
       reason, so a rule that produces the right answer by the wrong route
       fails here. */
    const SHAPES = {
        default:  DEFAULT_WEEK,
        size:     PRESETS.size,
        stamina:  PRESETS.stamina,
        eq:       PRESETS.eq,
        all:      PRESETS.all,
        handmade: HANDMADE,
    };
    const GOALS = ['', 'size', 'stamina', 'eq', 'all'];

    const D = PROGRAMME_SOURCE.DEFAULT;
    const P = PROGRAMME_SOURCE.PRESET;
    const C = PROGRAMME_SOURCE.CUSTOM;
    const R = CLASSIFY_REASON;

    /* shape -> goal -> [verdict, reason, presetKey]
       `default` and `size` are the same array, so their rows are identical
       by construction and both are written out rather than aliased. */
    const EXPECT = {
        default: {
            '':        [D, R.DEFAULT_NO_GOAL, null],
            size:      [P, R.PRESET_MATCHES_GOAL, 'size'],
            stamina:   [C, R.DEFAULT_CONTRADICTS_GOAL, null],
            eq:        [C, R.DEFAULT_CONTRADICTS_GOAL, null],
            all:       [C, R.DEFAULT_CONTRADICTS_GOAL, null],
        },
        size: {
            '':        [D, R.DEFAULT_NO_GOAL, null],
            size:      [P, R.PRESET_MATCHES_GOAL, 'size'],
            stamina:   [C, R.DEFAULT_CONTRADICTS_GOAL, null],
            eq:        [C, R.DEFAULT_CONTRADICTS_GOAL, null],
            all:       [C, R.DEFAULT_CONTRADICTS_GOAL, null],
        },
        stamina: {
            '':        [C, R.PRESET_WITHOUT_GOAL, null],
            size:      [C, R.PRESET_WITHOUT_GOAL, null],
            stamina:   [P, R.PRESET_MATCHES_GOAL, 'stamina'],
            eq:        [C, R.PRESET_WITHOUT_GOAL, null],
            all:       [C, R.PRESET_WITHOUT_GOAL, null],
        },
        eq: {
            '':        [C, R.PRESET_WITHOUT_GOAL, null],
            size:      [C, R.PRESET_WITHOUT_GOAL, null],
            stamina:   [C, R.PRESET_WITHOUT_GOAL, null],
            eq:        [P, R.PRESET_MATCHES_GOAL, 'eq'],
            all:       [C, R.PRESET_WITHOUT_GOAL, null],
        },
        all: {
            '':        [C, R.PRESET_WITHOUT_GOAL, null],
            size:      [C, R.PRESET_WITHOUT_GOAL, null],
            stamina:   [C, R.PRESET_WITHOUT_GOAL, null],
            eq:        [C, R.PRESET_WITHOUT_GOAL, null],
            all:       [P, R.PRESET_MATCHES_GOAL, 'all'],
        },
        handmade: {
            '':        [C, R.NO_RECOGNISED_SHAPE, null],
            size:      [C, R.NO_RECOGNISED_SHAPE, null],
            stamina:   [C, R.NO_RECOGNISED_SHAPE, null],
            eq:        [C, R.NO_RECOGNISED_SHAPE, null],
            all:       [C, R.NO_RECOGNISED_SHAPE, null],
        },
    };

    const cells = [];
    for (const shape of Object.keys(SHAPES)) {
        for (const goal of GOALS) cells.push([shape, goal || '(never answered)', goal]);
    }

    test('the matrix covers every combination', () => {
        expect(cells).toHaveLength(30);
    });

    test.each(cells)('%s week, goal %s', (shape, _label, goal) => {
        const [verdict, reason, presetKey] =
            EXPECT[shape][goal === '' ? '' : goal];
        const r = classify({ schedule: SHAPES[shape], primaryGoal: goal });
        expect(r).toEqual({ verdict, reason, presetKey });
    });

    test('23 of the 30 cells are custom, which is the design and not indecision', () => {
        /* 5 preset: the four goals matching their own shape, plus the second
           copy of that collision, since `default` and `size` are one array.
           2 default: those same two rows with no goal ever answered. */
        const all = cells.map(([shape, , goal]) =>
            classify({ schedule: SHAPES[shape], primaryGoal: goal }).verdict);
        expect(all.filter(v => v === PROGRAMME_SOURCE.CUSTOM)).toHaveLength(23);
        expect(all.filter(v => v === PROGRAMME_SOURCE.PRESET)).toHaveLength(5);
        expect(all.filter(v => v === PROGRAMME_SOURCE.DEFAULT)).toHaveLength(2);
    });

    test('repairing any cell turns it custom', () => {
        cells.forEach(([shape, , goal]) => {
            const r = classify({
                schedule: SHAPES[shape], primaryGoal: goal, scheduleRepaired: true,
            });
            expect(r.verdict, `${shape}/${goal}`).toBe(PROGRAMME_SOURCE.CUSTOM);
            expect(r.reason, `${shape}/${goal}`).toBe(CLASSIFY_REASON.REPAIRED);
        });
    });
});

describe('a week built with the original three day types', () => {
    /* The first version of the app could only assign length, girth and rest.
       A long-tenured hand-edited week may therefore contain no stamina at
       all, which is an ordinary custom shape and not a broken one. */
    test('it is readable, and custom', () => {
        const r = classify({ schedule: OLD_HANDMADE, primaryGoal: 'size' });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.NO_RECOGNISED_SHAPE);
    });
});

describe('tenure is not evidence about editing', () => {
    /* The ruling this module was built around. assignDay() has existed since
       the first commit, before sessions could be logged, so zero sessions is
       not proof of an untouched schedule. The fields are not inputs, and
       these tests exist so that reintroducing one fails. */
    const BUSY = {
        allTimeSessionCount: 400,
        sessionLog: Array.from({ length: 50 }, (_, i) => ({ date: `2026-01-${i + 1}`, xp: 20 })),
        firstSessionDate: '2024-01-01',
        progressionLedger: [{ weekKey: '2026_w1', verdict: 'qualified' }],
        difficulty: 'elite',
        programmeStartDate: '2024-01-01',
    };
    const FRESH = {
        allTimeSessionCount: 0,
        sessionLog: [],
        firstSessionDate: '',
        progressionLedger: [],
        difficulty: 'beginner',
        programmeStartDate: null,
    };

    test('a veteran and a brand-new account classify identically', () => {
        expect(classify(BUSY)).toEqual(classify(FRESH));
        expect(classify({ ...BUSY, schedule: HANDMADE })).toEqual(classify({ ...FRESH, schedule: HANDMADE }));
        expect(classify({ ...BUSY, schedule: PRESETS.eq, primaryGoal: 'eq' }))
            .toEqual(classify({ ...FRESH, schedule: PRESETS.eq, primaryGoal: 'eq' }));
    });

    test('a zero-session account with a hand-made week is still custom', () => {
        const r = classify({ ...FRESH, schedule: HANDMADE });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
    });

    test('a zero-session account whose goal contradicts the default is still custom', () => {
        const r = classify({ ...FRESH, primaryGoal: 'stamina' });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.DEFAULT_CONTRADICTS_GOAL);
    });
});

describe('pure', () => {
    test('it does not mutate its input', () => {
        const schedule = HANDMADE.slice();
        const presets = JSON.parse(JSON.stringify(PRESETS));
        const input = {
            schedule, scheduleRepaired: false, primaryGoal: 'size',
            presets, defaultSchedule: DEFAULT_WEEK.slice(),
        };
        const snapshot = JSON.stringify(input);
        classifyLegacySchedule(input);
        expect(JSON.stringify(input)).toBe(snapshot);
        expect(schedule).toEqual(HANDMADE);
    });

    test('the same input gives the same answer', () => {
        const input = { schedule: PRESETS.all, primaryGoal: 'all' };
        expect(classify(input)).toEqual(classify(input));
    });

    test('an empty preset table attributes nothing', () => {
        /* A caller that fails to pass the presets must not get a confident
           answer. With no table, nothing matches and the default week is
           still the default week only if defaultSchedule was supplied. */
        const r = classifyLegacySchedule({
            schedule: PRESETS.stamina, scheduleRepaired: false,
            primaryGoal: 'stamina', presets: {}, defaultSchedule: DEFAULT_WEEK,
        });
        expect(r.verdict).toBe(PROGRAMME_SOURCE.CUSTOM);
        expect(r.reason).toBe(CLASSIFY_REASON.UNKNOWN_GOAL);
    });
});

describe('the stored programme', () => {
    const NOW = new Date(2026, 9, 5, 23, 30);   // local, late evening

    /* The shape is long-lived programme state with the migration verdict
       nested under it, not the verdict itself. Writing the verdict AS the
       programme would mean generation had to replace the object rather than
       fill it in, and `adopted: false` would have to become a date the first
       time anything needed to know when. */

    test('a default classification', () => {
        const p = migrationProgramme(classify(), { now: NOW });
        expect(p).toEqual({
            key: null,
            version: PROGRAMME_VERSION,
            adoptedAt: null,
            custom: false,
            cyclePosition: null,
            migration: {
                source: 'default',
                presetKey: null,
                reason: CLASSIFY_REASON.DEFAULT_NO_GOAL,
                classifiedAt: '2026-10-05',
            },
        });
    });

    test('a preset classification keeps the legacy key, under migration', () => {
        const p = migrationProgramme(
            classify({ schedule: PRESETS.eq, primaryGoal: 'eq' }), { now: NOW });
        expect(p.migration.source).toBe('preset');
        expect(p.migration.presetKey).toBe('eq');
        expect(p.custom).toBe(false);
    });

    test('a custom classification sets custom and carries no key', () => {
        const p = migrationProgramme(classify({ schedule: HANDMADE }), { now: NOW });
        expect(p.migration.source).toBe('custom');
        expect(p.custom).toBe(true);
        expect(p.migration.presetKey).toBe(null);
        expect(p.migration.reason).toBe(CLASSIFY_REASON.NO_RECOGNISED_SHAPE);
    });

    const EVERY_VERDICT = [
        ['default', { }],
        ['preset',  { schedule: PRESETS.eq, primaryGoal: 'eq' }],
        ['custom',  { schedule: HANDMADE }],
    ];

    test.each(EVERY_VERDICT)('a %s classification writes no programme key', (_v, over) => {
        /* THE TRAP THIS GUARDS. migration.presetKey is the legacy vocabulary
           (size | stamina | eq | all) and `key` is the future programme
           vocabulary (size | lastLonger | erectionQuality | everything). Both
           contain `size` and it means different things in each, so an edit
           that assigns one from the other reads plausibly and is wrong.
           Mapping between them is the authority transition, not a migration
           record, so this module never writes a key. */
        const p = migrationProgramme(classify(over), { now: NOW });
        expect(p.key).toBe(null);
    });

    test.each(EVERY_VERDICT)('a %s classification is not adopted and has no cycle position', (_v, over) => {
        const p = migrationProgramme(classify(over), { now: NOW });
        expect(p.adoptedAt).toBe(null);
        expect(p.cyclePosition).toBe(null);
    });

    test.each(EVERY_VERDICT)('for %s, custom and migration.source cannot disagree', (_v, over) => {
        /* `custom` is duplicated at the top level on purpose: it is live state
           that gates generation, where migration.source is a historical fact
           a later phase must not rewrite. Duplication is only safe while the
           two agree at write time. */
        const p = migrationProgramme(classify(over), { now: NOW });
        expect(p.custom).toBe(p.migration.source === 'custom');
    });

    test('migration.presetKey only ever holds a legacy key', () => {
        const LEGACY = ['size', 'stamina', 'eq', 'all'];
        const FUTURE = ['lastLonger', 'erectionQuality', 'everything'];
        const keys = Object.keys(PRESETS).map(g =>
            migrationProgramme(classify({ schedule: PRESETS[g], primaryGoal: g }), { now: NOW })
                .migration.presetKey);
        expect(keys).toEqual(['size', 'stamina', 'eq', 'all']);
        keys.forEach(k => {
            expect(LEGACY).toContain(k);
            expect(FUTURE).not.toContain(k);
        });
    });

    test('the date is the local calendar day, not UTC', () => {
        /* Late evening in a timezone behind UTC would be tomorrow in UTC.
           The date recorded is the one the member would have seen. */
        const p = migrationProgramme(classify(), { now: new Date(2026, 0, 1, 23, 59) });
        expect(p.migration.classifiedAt).toBe('2026-01-01');
    });

    test('the stored shape is exactly these fields, at both levels', () => {
        /* Pinned so a field cannot be added or dropped silently. In
           particular there is no snapshot of the legacy schedule: the
           schedule column is already the preserved copy, and a second frozen
           representation would be another lifecycle to keep correct. */
        const p = migrationProgramme(classify({ schedule: HANDMADE }), { now: NOW });
        expect(Object.keys(p).sort()).toEqual(
            ['adoptedAt', 'custom', 'cyclePosition', 'key', 'migration', 'version']);
        expect(Object.keys(p.migration).sort()).toEqual(
            ['classifiedAt', 'presetKey', 'reason', 'source']);
    });

    test('a malformed classification stores as custom rather than throwing', () => {
        expect(migrationProgramme(null, { now: NOW }).custom).toBe(true);
        expect(migrationProgramme({ verdict: 'invented' }, { now: NOW }).migration.source).toBe('custom');
        expect(migrationProgramme({}, { now: NOW }).migration.reason)
            .toBe(CLASSIFY_REASON.NO_RECOGNISED_SHAPE);
    });

    test('a presetKey on a non-preset verdict is dropped', () => {
        const p = migrationProgramme(
            { verdict: 'custom', reason: 'x', presetKey: 'stamina' }, { now: NOW });
        expect(p.migration.presetKey).toBe(null);
    });

    test('a missing clock gives a null date rather than a wrong one', () => {
        expect(migrationProgramme(classify(), {}).migration.classifiedAt).toBe(null);
        expect(migrationProgramme(classify()).migration.classifiedAt).toBe(null);
    });
});

describe('may generation touch this member', () => {
    /* The invariant in one place, so no caller has to remember which fields
       to check. Built through migrationProgramme where possible, so these
       cannot pass against a shape the writer no longer produces. */
    const NOW = new Date(2026, 9, 5, 12, 0);
    const stored = (over = {}) => migrationProgramme(classify(over), { now: NOW });

    test('an unadopted custom member is off limits', () => {
        const p = stored({ schedule: HANDMADE });
        expect(p.custom).toBe(true);
        expect(p.adoptedAt).toBe(null);
        expect(mayGenerateOver(p)).toBe(false);
    });

    test('a custom member who has adopted is generatable', () => {
        const p = { ...stored({ schedule: HANDMADE }), adoptedAt: '2026-10-06' };
        expect(mayGenerateOver(p)).toBe(true);
    });

    test('default and preset members are generatable for migration', () => {
        expect(mayGenerateOver(stored())).toBe(true);
        expect(mayGenerateOver(stored({ schedule: PRESETS.eq, primaryGoal: 'eq' }))).toBe(true);
    });

    test('no classification is not permission', () => {
        expect(mayGenerateOver(null)).toBe(false);
        expect(mayGenerateOver(undefined)).toBe(false);
        expect(mayGenerateOver({})).toBe(false);
        expect(mayGenerateOver({ custom: false })).toBe(false);
    });

    test('a programme with no migration verdict is not permission either', () => {
        /* The shape this module replaced put source and presetKey at the top
           level. Such an object is not a classification this build wrote, so
           it is not evidence of one. */
        expect(mayGenerateOver({ source: 'preset', presetKey: 'eq', custom: false })).toBe(false);
        expect(mayGenerateOver({ custom: false, migration: null })).toBe(false);
        expect(mayGenerateOver({ custom: false, migration: { source: 'invented' } })).toBe(false);
        expect(mayGenerateOver({ custom: false, migration: {} })).toBe(false);
    });

    test('custom is what gates, not the source string', () => {
        /* A programme whose source says preset but which is flagged custom is
           contradictory, and the safe reading of a contradiction is no. */
        const p = { ...stored({ schedule: PRESETS.eq, primaryGoal: 'eq' }), custom: true };
        expect(p.migration.source).toBe('preset');
        expect(mayGenerateOver(p)).toBe(false);
    });

    test('adoptedAt has to look like a date, not merely be truthy', () => {
        /* A hand-edited backup must not be able to buy generation with a
           boolean, which is also why the model stores a date rather than the
           `adopted: true` this replaced. A malformed date is not proof of
           adoption. */
        const base = stored({ schedule: HANDMADE });
        const refused = [true, 1, {}, [], ' ', '', 'yes', '2026', '06-10-2026', null, undefined];
        refused.forEach(v => {
            expect(mayGenerateOver({ ...base, adoptedAt: v }), JSON.stringify(v)).toBe(false);
        });
    });

    test('either a date or a full timestamp is accepted', () => {
        /* A later phase chooses which it stores. This gate must not be the
           thing that decides, so it matches the date and ignores any time
           after it. */
        const base = stored({ schedule: HANDMADE });
        ['2026-10-06', '2026-10-06T12:00:00Z', '2026-10-06T12:00:00.000+01:00'].forEach(v => {
            expect(mayGenerateOver({ ...base, adoptedAt: v }), v).toBe(true);
        });
    });
});

describe('the current presets, and members still holding a version-1 week', () => {
    /* The goal-based weekly templates replaced every preset week. A member
       classified before that already has a programme and is regenerated by
       the content version; this block is about a member NOT yet classified,
       whose stored week is the one version-1 selectGoal wrote. The standard of
       proof is unchanged: the week must be THAT goal's previous preset AND
       the member must have stated that goal. */
    const CURRENT = Object.fromEntries(['size', 'stamina', 'eq', 'all'].map(k => [k, legacyScheduleFor(k)]));
    const classifyNow = (over = {}) => classifyLegacySchedule({
        schedule: DEFAULT_WEEK, scheduleRepaired: false, primaryGoal: '',
        presets: CURRENT, defaultSchedule: DEFAULT_WEEK, ...over,
    });
    const D = PROGRAMME_SOURCE.DEFAULT, P = PROGRAMME_SOURCE.PRESET, C = PROGRAMME_SOURCE.CUSTOM;
    const R = CLASSIFY_REASON;

    test('the version-1 table is frozen and is exactly what version 1 shipped', () => {
        expect(LEGACY_PRESET_WEEKS).toEqual(PRESETS);
        expect(Object.isFrozen(LEGACY_PRESET_WEEKS)).toBe(true);
        Object.values(LEGACY_PRESET_WEEKS).forEach(w => expect(Object.isFrozen(w)).toBe(true));
    });

    test('the current presets are the templates, and none is the default or a version-1 week', () => {
        expect(CURRENT).toEqual({
            size:    ['rest', 'length', 'girth', 'length', 'rest', 'girth', 'length'],
            stamina: ['rest', 'stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest'],
            eq:      ['rest', 'stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest'],
            all:     ['rest', 'length', 'girth', 'stamina', 'rest', 'length', 'girth'],
        });
        const old = Object.values(LEGACY_PRESET_WEEKS).map(w => JSON.stringify(w));
        for (const [k, w] of Object.entries(CURRENT)) {
            expect(w, k).not.toEqual(DEFAULT_WEEK);
            expect(old, k).not.toContain(JSON.stringify(w));
        }
    });

    test('a current preset week is never evidence for an unclassified member', () => {
        /* No build that could leave a member unclassified ever wrote the
           current weeks, so a match is coincidence: a hand-arranged
           Mon/Wed/Fri stamina week under goal stamina or eq stays custom
           (prefer a false negative). Stamina and eq share that week, so it
           could not single out a goal anyway. */
        expect(CURRENT.stamina).toEqual(CURRENT.eq);
        for (const goal of GOALS) {
            for (const k of Object.keys(CURRENT)) {
                expect(classifyNow({ schedule: CURRENT[k], primaryGoal: goal }), `${k}/${goal || 'none'}`)
                    .toEqual({ verdict: C, reason: R.PRESET_WITHOUT_GOAL, presetKey: null });
            }
        }
    });

    const SHAPES = {
        default: DEFAULT_WEEK,
        v1size: LEGACY_PRESET_WEEKS.size, v1stamina: LEGACY_PRESET_WEEKS.stamina,
        v1eq: LEGACY_PRESET_WEEKS.eq, v1all: LEGACY_PRESET_WEEKS.all,
        size: CURRENT.size, stamina: CURRENT.stamina, all: CURRENT.all,
        handmade: HANDMADE, oldHandmade: OLD_HANDMADE,
    };
    const GOALS = ['', 'size', 'stamina', 'eq', 'all'];
    const preset = (k) => [P, R.PRESET_MATCHES_GOAL, k];
    const none = [C, R.NO_RECOGNISED_SHAPE, null];
    const without = [C, R.PRESET_WITHOUT_GOAL, null];
    const contradicts = [C, R.DEFAULT_CONTRADICTS_GOAL, null];
    /* shape -> goal -> [verdict, reason, presetKey] */
    const EXPECT = {
        default:   { '': [D, R.DEFAULT_NO_GOAL, null], size: preset('size'), stamina: contradicts, eq: contradicts, all: contradicts },
        v1size:    { '': [D, R.DEFAULT_NO_GOAL, null], size: preset('size'), stamina: contradicts, eq: contradicts, all: contradicts },
        v1stamina: { '': without, size: without, stamina: preset('stamina'), eq: without, all: without },
        v1eq:      { '': without, size: without, stamina: without, eq: preset('eq'), all: without },
        v1all:     { '': without, size: without, stamina: without, eq: without, all: preset('all') },
        /* Current preset weeks: never evidence, whatever the goal (rule 4). */
        size:      { '': without, size: without, stamina: without, eq: without, all: without },
        stamina:   { '': without, size: without, stamina: without, eq: without, all: without },
        all:       { '': without, size: without, stamina: without, eq: without, all: without },
        handmade:  { '': none, size: none, stamina: none, eq: none, all: none },
        oldHandmade: { '': none, size: none, stamina: none, eq: none, all: none },
    };
    const cells = [];
    for (const shape of Object.keys(SHAPES)) for (const goal of GOALS) cells.push([shape, goal || '(never answered)', goal]);

    test.each(cells)('%s week, goal %s', (shape, _label, goal) => {
        expect(classifyNow({ schedule: SHAPES[shape], primaryGoal: goal })).toEqual(
            Object.fromEntries(['verdict', 'reason', 'presetKey'].map((k, i) => [k, EXPECT[shape][goal][i]])));
    });

    test('a version-1 week migrates only under its own stated goal', () => {
        for (const k of ['size', 'stamina', 'eq', 'all']) {
            for (const goal of GOALS) {
                const r = classifyNow({ schedule: LEGACY_PRESET_WEEKS[k], primaryGoal: goal });
                if (goal === k) expect(r.presetKey, `${k}/${goal}`).toBe(k);
                else expect(r.verdict === P, `${k}/${goal || 'none'}`).toBe(false);
            }
        }
    });

    test('custom stays custom: hand-made weeks, repaired weeks and unknown goals', () => {
        for (const goal of GOALS) {
            expect(classifyNow({ schedule: HANDMADE, primaryGoal: goal }).verdict).toBe(C);
            expect(classifyNow({ schedule: OLD_HANDMADE, primaryGoal: goal }).verdict).toBe(C);
        }
        for (const k of Object.keys(LEGACY_PRESET_WEEKS)) {
            const repaired = classifyNow({ schedule: LEGACY_PRESET_WEEKS[k], primaryGoal: k, scheduleRepaired: true });
            expect(repaired).toEqual({ verdict: C, reason: R.REPAIRED, presetKey: null });
            expect(classifyNow({ schedule: LEGACY_PRESET_WEEKS[k], primaryGoal: 'girth-focus' }).reason).toBe(R.UNKNOWN_GOAL);
        }
    });
});
