import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    WEEK_TEMPLATES, legacyScheduleFor, supportDaysFor, templateEntryFor, templateItemsFor,
    shapeViolations, primaryViolations, restDayViolations, supportViolations,
    pairingViolations, weekViolations, TEMPLATE_ITEM_IDS,
} from '../src/weeklyTemplates.js';
import { PRACTICE_EXERCISES } from '../src/pelvicPractice.js';

/**
 * The owner's weekly tables, pinned.
 *
 * THE MATRIX BELOW IS A LITERAL ON PURPOSE. It is the owner's decision as
 * written (Mon..Sun, `S` = Support day), so any edit to any weekday of any
 * goal fails here rather than shipping as a quiet change to what members are
 * asked to do. Change it only together with the decision it records.
 */
const OWNER = {
    size: [
        ['Mon', 'length', []],
        ['Tue', 'girth', ['floorRelease']],
        ['Wed', 'length', ['squat']],
        ['Thu', null, ['reverseRelease', 'happyBaby']],
        ['Fri', 'girth', ['floorRelease']],
        ['Sat', 'length', ['butterfly']],
        ['Sun', null, ['floorRelease', 'squat']],
    ],
    stamina: [
        ['Mon', 'stamina', ['reverseRelease']],
        ['Tue', null, ['enduranceHold', 'squat', 'happyBaby'], 'S'],
        ['Wed', 'stamina', ['floorRelease', 'butterfly']],
        ['Thu', null, ['reverseRelease', 'happyBaby']],
        ['Fri', 'stamina', ['kegel', 'reverseRelease']],
        ['Sat', null, ['enduranceHold', 'pigeon', 'floorRelease'], 'S'],
        ['Sun', null, ['happyBaby', 'floorRelease']],
    ],
    eq: [
        ['Mon', 'stamina', ['kegel', 'reverseRelease']],
        ['Tue', null, ['enduranceHold', 'squat', 'butterfly'], 'S'],
        ['Wed', 'stamina', ['reverseRelease', 'floorRelease']],
        ['Thu', null, ['floorRelease', 'squat']],
        ['Fri', 'stamina', ['kegel', 'floorRelease', 'pigeon']],
        ['Sat', null, ['enduranceHold', 'happyBaby', 'butterfly'], 'S'],
        ['Sun', null, ['reverseRelease', 'squat']],
    ],
    all: [
        ['Mon', 'length', ['squat']],
        ['Tue', 'girth', ['floorRelease', 'reverseRelease']],
        ['Wed', 'stamina', ['kegel', 'butterfly']],
        ['Thu', null, ['floorRelease', 'happyBaby']],
        ['Fri', 'length', ['enduranceHold', 'floorRelease', 'pigeon']],
        ['Sat', 'girth', ['happyBaby']],
        ['Sun', null, ['reverseRelease', 'squat']],
    ],
};
/* The legacy projection the owner's brief states, Sunday-first. */
const LEGACY = {
    size:    ['rest', 'length', 'girth', 'length', 'rest', 'girth', 'length'],
    stamina: ['rest', 'stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest'],
    eq:      ['rest', 'stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest'],
    all:     ['rest', 'length', 'girth', 'stamina', 'rest', 'length', 'girth'],
};
const GOAL_KEYS = ['size', 'stamina', 'eq', 'all'];

describe('the four tables are exactly the owner\'s', () => {
    test('the goals are the legacy goal keys, nothing more', () => {
        expect(Object.keys(WEEK_TEMPLATES)).toEqual(GOAL_KEYS);
    });

    test.each(GOAL_KEYS)('%s: every weekday matches the owner\'s matrix', (goal) => {
        const actual = WEEK_TEMPLATES[goal].map((d, i) => {
            const row = [OWNER[goal][i][0], d.primary, [...d.items]];
            if (d.support) row.push('S');
            return row;
        });
        expect(actual).toEqual(OWNER[goal]);
    });

    test.each(GOAL_KEYS)('%s: the legacy projection is the stated week', (goal) => {
        expect(legacyScheduleFor(goal)).toEqual(LEGACY[goal]);
    });

    test('the tables cannot be edited at runtime', () => {
        expect(Object.isFrozen(WEEK_TEMPLATES)).toBe(true);
        for (const g of GOAL_KEYS) {
            expect(Object.isFrozen(WEEK_TEMPLATES[g])).toBe(true);
            WEEK_TEMPLATES[g].forEach(d => { expect(Object.isFrozen(d)).toBe(true); expect(Object.isFrozen(d.items)).toBe(true); });
        }
    });

    test('Support days are Tuesday and Saturday for Last Longer and EQ, and nowhere else', () => {
        expect(supportDaysFor('stamina')).toEqual([2, 6]);
        expect(supportDaysFor('eq')).toEqual([2, 6]);
        expect(supportDaysFor('size')).toEqual([]);
        expect(supportDaysFor('all')).toEqual([]);
    });
});

describe('the validators hold over all four tables', () => {
    test.each(GOAL_KEYS)('%s passes every validator', (goal) => {
        expect(weekViolations(WEEK_TEMPLATES[goal])).toEqual([]);
    });

    test('every id is a practice id the engine can run, and breathing is never listed', () => {
        for (const id of TEMPLATE_ITEM_IDS) expect(PRACTICE_EXERCISES, id).toHaveProperty(id);
        for (const g of GOAL_KEYS) for (const d of WEEK_TEMPLATES[g]) {
            expect(d.items).not.toContain('breathing');
            for (const id of d.items) expect(TEMPLATE_ITEM_IDS, `${g} ${id}`).toContain(id);
        }
    });

    /* Each validator is shown to catch the fault it names, so a validator
       that silently passes everything cannot hide behind the green above. */
    const week = (goal) => WEEK_TEMPLATES[goal].map(d => ({ ...d, items: [...d.items] }));

    test('Length and Girth on one day, or two primaries, is caught', () => {
        const w = week('size'); w[0] = { ...w[0], primary: ['length', 'girth'] };
        expect(primaryViolations(w)).toEqual(['Mon: more than one primary', 'Mon: length and girth together']);
    });

    test('a primary on Thursday or Sunday is caught', () => {
        const w = week('all'); w[3] = { ...w[3], primary: 'length' }; w[6] = { ...w[6], primary: 'stamina' };
        expect(restDayViolations(w)).toEqual(['Thu: has a primary', 'Sun: has a primary']);
    });

    test('a contraction with no release that day or the next is caught, and the week wraps', () => {
        const w = week('eq');
        w[4] = { ...w[4], items: ['kegel', 'pigeon'] };          // Fri: no release; Sat has none either
        expect(pairingViolations(w)).toEqual(['Fri: contraction without release that day or the next']);
        const s = week('stamina');
        s[6] = { ...s[6], items: ['kegel', 'happyBaby'] };       // Sun pairs with Monday's reverseRelease
        expect(pairingViolations(s)).toEqual([]);
        s[0] = { ...s[0], items: [] };
        expect(pairingViolations(s)).toEqual(['Sun: contraction without release that day or the next']);
    });

    test('unknown ids, duplicates and a fourth item are caught', () => {
        const w = week('size');
        w[1] = { ...w[1], items: ['floorRelease', 'floorRelease'] };
        w[2] = { ...w[2], items: ['plank'] };
        w[3] = { ...w[3], items: ['reverseRelease', 'happyBaby', 'squat', 'pigeon'] };
        expect(shapeViolations(w)).toEqual(['Tue: duplicate item', 'Wed: unknown item plank', 'Thu: more than 3 items']);
    });

    test('Cat-Cow is a valid item for a table to list, and no table lists it', () => {
        /* Available, pinned to no weekday: the owner will choose days later.
           Listing it is then a deliberate edit to this test, not a side effect. */
        expect(TEMPLATE_ITEM_IDS).toContain('catCow');
        const w = week('stamina');
        w[1] = { ...w[1], items: ['enduranceHold', 'squat', 'catCow'] };          // a Support day, three items
        expect(weekViolations(w)).toEqual([]);
        for (const g of GOAL_KEYS) WEEK_TEMPLATES[g].forEach((d, i) =>
            expect(d.items, `${g} day ${i}`).not.toContain('catCow'));
    });

    test('a Support day with a primary or with nothing in it is caught', () => {
        const w = week('stamina');
        w[1] = { ...w[1], primary: 'stamina' };
        w[5] = { ...w[5], items: [] };
        expect(supportViolations(w)).toEqual(['Tue: support day with a primary', 'Sat: support day with no items']);
    });
});

describe('looking a date up', () => {
    test('a date key maps to its weekday, Monday-first table, Sunday-first dates', () => {
        /* 2026-12-14 is a Monday, 2026-12-20 a Sunday. */
        expect(templateItemsFor('stamina', '2026-12-14', 'stamina')).toEqual(['reverseRelease']);
        expect(templateItemsFor('stamina', '2026-12-15', 'rest')).toEqual(['enduranceHold', 'squat', 'happyBaby']);
        expect(templateEntryFor('stamina', '2026-12-15', 'rest').support).toBe(true);
        expect(templateItemsFor('size', '2026-12-20', 'rest')).toEqual(['floorRelease', 'squat']);
    });

    test('a slot that disagrees with the template gets nothing', () => {
        /* So a plan whose primary came from somewhere else is never dressed
           up in this week's practice. */
        expect(templateItemsFor('stamina', '2026-12-14', 'rest')).toBeNull();
        expect(templateItemsFor('size', '2026-12-14', 'girth')).toBeNull();
    });

    test('unknown goals, malformed and impossible dates get nothing', () => {
        expect(templateItemsFor('lastLonger', '2026-12-14', 'stamina')).toBeNull();
        expect(templateItemsFor('stamina', '2026-02-31', 'rest')).toBeNull();
        expect(templateItemsFor('stamina', '14/12/2026', 'stamina')).toBeNull();
        expect(legacyScheduleFor('toString')).toBeNull();
    });

    test('the returned list is a copy', () => {
        const items = templateItemsFor('eq', '2026-12-14', 'stamina');
        items.push('pigeon');
        expect(templateItemsFor('eq', '2026-12-14', 'stamina')).toEqual(['kegel', 'reverseRelease']);
    });
});

describe('GOALS in app/index.html carries the derived weeks', () => {
    /* GOALS is Sunday-first and written as literals in the page. These read
       the literals out of the source and hold them to the templates, so the
       page and the module cannot drift apart. */
    const app = readFileSync('app/index.html', 'utf8');
    const block = (key) => {
        const start = app.indexOf(`\n    ${key}:`, app.indexOf('const GOALS={'));
        const end = app.indexOf("mission:'", start);      // every array sits before mission
        expect(start, key).toBeGreaterThan(0);
        expect(end, key).toBeGreaterThan(start);
        return app.slice(start, end);
    };
    const arrayIn = (src, name) => {
        const m = src.match(new RegExp(`(?:^|[\\s,{])${name}:\\s*\\[([^\\]]*)\\]`));
        return m ? m[1].split(',').map(x => x.trim().replace(/^'|'$/g, '')).filter(Boolean) : null;
    };

    test.each(GOAL_KEYS)('GOALS.%s.schedule equals legacyScheduleFor()', (goal) => {
        expect(arrayIn(block(goal), 'schedule')).toEqual(legacyScheduleFor(goal));
    });

    test.each(GOAL_KEYS)('GOALS.%s.supportDays equals the template', (goal) => {
        const declared = arrayIn(block(goal), 'supportDays');
        const derived = supportDaysFor(goal);
        if (derived.length) expect(declared.map(Number)).toEqual(derived);
        else expect(declared).toBeNull();
    });

    test('the EQ week the flag-on code reads is the week a member is on with the flag off', () => {
        /* Switching the flag changes what a session day serves, never which days a member trains. So there is no
           schedule to rewrite when it is switched on, and switching it off moves nothing. */
        const week = ['rest', 'stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest'];
        expect(arrayIn(block('eq'), 'schedule')).toEqual(week);
        expect(arrayIn(block('eq'), 'eqSchedule')).toEqual(week);
        expect(arrayIn(block('eq'), 'supportDays')).toEqual(['2', '6']);
        /* No day asks for nothing: Thursday and Sunday keep the short daily practice every goal's rest days carry. */
        expect(arrayIn(block('eq'), 'fullRestDays')).toEqual([]);
    });
});
