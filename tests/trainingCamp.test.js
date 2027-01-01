import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    CAMP_START_KEY, CAMP_CHECKPOINTS, CAMP_FLOOR, CAMP_PHASES, CAMP_COPY,
    todayKey, daysBetween, validStart, readCampStart, earlierOf,
    campDay, phaseIndex, campStatus, routePosition, phaseProgress,
    nextCheckpointText, phaseCountText, welcomeCopy, startLabel,
} from '../src/trainingCamp.js';

/**
 * Training Camp's marker is calendar days elapsed and nothing else. Every test
 * here is about a date boundary, the words said at it, or the guarantee that
 * the marker cannot see training.
 */

const START = '2027-01-05';
/** The date key n days after another, by UTC arithmetic so the test itself is timezone proof. */
const plus = (key, n) => {
    const d = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10) + n));
    return d.toISOString().slice(0, 10);
};
const dayOn = (n) => campDay(START, plus(START, n - 1));   // "the member's Nth day"

describe('validating a stored start date', () => {
    test('a real date, today or earlier, is believed', () => {
        expect(validStart('2027-01-05', '2027-01-05')).toBe('2027-01-05');
        expect(validStart('2027-01-01', '2027-06-30')).toBe('2027-01-01');
    });

    test('anything that is not a YYYY-MM-DD string reads as no date', () => {
        for (const v of [null, undefined, 20270105, {}, [], true, '', 'today', '2027-1-5', '2027/01/05', '05-01-2027', '2027-01-05T00:00:00Z', ' 2027-01-05']) {
            expect(validStart(v, '2027-01-05'), String(v)).toBeNull();
        }
    });

    test('an impossible calendar date is refused, not rolled into the next month', () => {
        for (const v of ['2027-02-30', '2027-02-29', '2027-13-01', '2027-00-10', '2027-04-31', '2027-01-32', '2027-01-00']) {
            expect(validStart(v, '2027-06-01'), v).toBeNull();
        }
        expect(validStart('2028-02-29', '2028-03-01')).toBe('2028-02-29');   // a real leap day
    });

    test('a date before Training Camp could have existed is refused', () => {
        expect(CAMP_FLOOR).toBe('2026-12-31');
        expect(validStart('2026-12-30', '2027-03-01')).toBeNull();
        // Launch day, for a member west of UTC: it is still 31 December where they are, and that is a real start date.
        expect(validStart('2026-12-31', '2026-12-31')).toBe('2026-12-31');
        expect(validStart('2026-12-31', '2027-01-01')).toBe('2026-12-31');
        expect(validStart('1999-01-01', '2027-03-01')).toBeNull();
        expect(validStart('2027-01-01', '2027-03-01')).toBe('2027-01-01');
    });

    test('a date a day or two ahead is believed (another timezone), further ahead is not', () => {
        expect(validStart('2027-03-11', '2027-03-10')).toBe('2027-03-11');
        expect(validStart('2027-03-12', '2027-03-10')).toBe('2027-03-12');
        expect(validStart('2027-03-13', '2027-03-10')).toBeNull();
        expect(validStart('2030-01-01', '2027-03-10')).toBeNull();
    });

    test('it reads only training_camp_start from the auth user, and only that', () => {
        expect(CAMP_START_KEY).toBe('training_camp_start');
        const user = { user_metadata: { training_camp_start: '2027-01-05', preferred_name: 'Marcus', programme_start_date: '2027-01-02' } };
        expect(readCampStart(user, '2027-01-09')).toBe('2027-01-05');
        expect(readCampStart({ user_metadata: { programme_start_date: '2027-01-02' } }, '2027-01-09')).toBeNull();
        expect(readCampStart({ user_metadata: {} }, '2027-01-09')).toBeNull();
        expect(readCampStart({}, '2027-01-09')).toBeNull();
        expect(readCampStart(null, '2027-01-09')).toBeNull();
    });

    test('earlierOf ignores a missing date', () => {
        expect(earlierOf('2027-01-05', '2027-01-09')).toBe('2027-01-05');
        expect(earlierOf('2027-01-09', '2027-01-05')).toBe('2027-01-05');
        expect(earlierOf(null, '2027-01-05')).toBe('2027-01-05');
        expect(earlierOf('2027-01-05', null)).toBe('2027-01-05');
        expect(earlierOf(null, null)).toBeNull();
    });
});

describe('Day N, at every boundary', () => {
    test('the day a member begins is Day 1', () => {
        expect(campDay(START, START)).toBe(1);
        expect(campStatus(START, START).phase).toBe(0);
    });

    test('Day N is whole calendar days since the start, plus one', () => {
        expect(dayOn(2)).toBe(2);
        expect(dayOn(29)).toBe(29);
        expect(dayOn(30)).toBe(30);
        expect(dayOn(31)).toBe(31);
        expect(dayOn(60)).toBe(60);
        expect(dayOn(61)).toBe(61);
        expect(dayOn(90)).toBe(90);
        expect(dayOn(91)).toBe(91);
    });

    test('Day 30 is the last day of Phase 1 and Day 31 is the first of Phase 2', () => {
        expect(phaseIndex(29)).toBe(0); expect(phaseIndex(30)).toBe(0); expect(phaseIndex(31)).toBe(1);
        expect(phaseIndex(60)).toBe(1); expect(phaseIndex(61)).toBe(2);
        expect(phaseIndex(90)).toBe(2); expect(phaseIndex(91)).toBe(3);
    });

    test('the checkpoint is the next one, counting today, and it is 0 days away on the day itself', () => {
        const at = (n) => campStatus(START, plus(START, n - 1));
        expect(at(1)).toMatchObject({ day: 1, phase: 0, checkpoint: 30, daysToGo: 29, checkpointToday: false });
        expect(at(29)).toMatchObject({ checkpoint: 30, daysToGo: 1, checkpointTomorrow: true });
        expect(at(30)).toMatchObject({ phase: 0, checkpoint: 30, daysToGo: 0, checkpointToday: true });
        expect(at(31)).toMatchObject({ phase: 1, checkpoint: 60, daysToGo: 29 });
        expect(at(60)).toMatchObject({ phase: 1, checkpoint: 60, daysToGo: 0, checkpointToday: true });
        expect(at(61)).toMatchObject({ phase: 2, checkpoint: 90, daysToGo: 29 });
        expect(at(90)).toMatchObject({ phase: 2, checkpoint: 90, daysToGo: 0, checkpointToday: true, inCamp: true });
    });

    test('DAY 91 ONWARD IS STAY GAME READY: the count continues, nothing resets, nothing is "complete"', () => {
        const at = (n) => campStatus(START, plus(START, n - 1));
        for (const n of [91, 92, 104, 150, 365, 400, 1000]) {
            const s = at(n);
            expect(s.day, n).toBe(n);
            expect(s.phase, n).toBe(3);
            expect(s.inCamp, n).toBe(false);
            expect(s.checkpoint, n).toBeNull();
            expect(s.daysToGo, n).toBeNull();
            expect(s.checkpointToday, n).toBe(false);
            expect(nextCheckpointText(s), n).toBeNull();
            expect(phaseCountText(s), n).toBeNull();
            expect(Object.keys(s).join()).not.toMatch(/complete|finish|done|graduat/i);
        }
    });

    test('a start a day ahead of today (another timezone) is Day 1, never Day 0 or negative', () => {
        expect(campDay('2027-03-11', '2027-03-10')).toBe(1);
        expect(campDay('2027-03-12', '2027-03-10')).toBe(1);
    });

    test('an unreadable date gives no day rather than a wrong one', () => {
        expect(campDay('nope', '2027-01-05')).toBeNull();
        expect(campStatus(null, '2027-01-05')).toBeNull();
        expect(daysBetween('2027-02-30', '2027-03-01')).toBeNull();
    });
});

describe('calendar days, not hours: daylight saving and timezones cannot move a boundary', () => {
    test('a span that crosses a 23 hour day still counts whole days', () => {
        // US spring forward is 14 March 2027, autumn back is 7 November 2027; EU is 28 March and 31 October.
        expect(daysBetween('2027-03-13', '2027-03-15')).toBe(2);
        expect(daysBetween('2027-10-30', '2027-11-01')).toBe(2);
        expect(daysBetween('2027-11-06', '2027-11-08')).toBe(2);
        expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
        expect(daysBetween('2027-10-30', '2027-10-31')).toBe(1);
    });

    test('Day 30 lands on the same calendar date whatever the clocks did in between', () => {
        // Start 20 Feb, crossing the US and EU spring changes before Day 30 on 21 March is not a crossing; use a start that does cross.
        expect(campDay('2027-03-01', '2027-03-30')).toBe(30);   // crosses 14 Mar (US) and is before 28 Mar (EU)
        expect(campDay('2027-03-01', '2027-03-31')).toBe(31);   // crosses both
        expect(campDay('2027-10-15', '2027-11-13')).toBe(30);   // crosses 31 Oct (EU) and 7 Nov (US) back
        expect(campDay('2027-10-15', '2027-11-14')).toBe(31);
    });

    test('todayKey is the member\'s local calendar date, in any timezone', () => {
        const prev = process.env.TZ;
        try {
            const instant = new Date('2027-03-14T06:30:00Z');
            process.env.TZ = 'America/Los_Angeles'; expect(todayKey(instant)).toBe('2027-03-13');   // still the evening before
            process.env.TZ = 'UTC';                 expect(todayKey(instant)).toBe('2027-03-14');
            process.env.TZ = 'Pacific/Auckland';    expect(todayKey(instant)).toBe('2027-03-14');
            process.env.TZ = 'Pacific/Kiritimati';  expect(todayKey(instant)).toBe('2027-03-14');
        } finally {
            if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
        }
    });

    test('the same instant is a different Day N only where the calendar date is different', () => {
        const prev = process.env.TZ;
        try {
            const instant = new Date('2027-01-05T23:30:00Z');
            process.env.TZ = 'America/New_York';  const ny = todayKey(instant);    // 6:30 pm, 5 Jan
            process.env.TZ = 'Asia/Tokyo';        const tk = todayKey(instant);    // 8:30 am, 6 Jan
            expect(ny).toBe('2027-01-05'); expect(tk).toBe('2027-01-06');
            expect(campDay('2027-01-05', ny)).toBe(1);
            expect(campDay('2027-01-05', tk)).toBe(2);
        } finally {
            if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
        }
    });
});

describe('the marker on the route', () => {
    test('it starts at Day 1, passes each checkpoint exactly, and rests past Day 90', () => {
        expect(routePosition(1)).toBe(0);
        expect(routePosition(30)).toBe(1);
        expect(routePosition(60)).toBe(2);
        expect(routePosition(90)).toBe(3);
        expect(routePosition(91)).toBe(3.5);
        expect(routePosition(104)).toBe(3.5);
        expect(routePosition(10000)).toBe(3.5);
    });

    test('it only ever moves forward as days pass, and never past the run-on', () => {
        let prev = -1;
        for (let d = 1; d <= 400; d++) {
            const p = routePosition(d);
            expect(p, d).toBeGreaterThanOrEqual(prev);
            expect(p, d).toBeLessThanOrEqual(3.5);
            prev = p;
        }
    });

    test('progress through a phase is a fraction below 1, and Stay Game Ready has none to make', () => {
        expect(phaseProgress(1)).toBe(0);
        expect(phaseProgress(30)).toBeCloseTo(29 / 30);
        expect(phaseProgress(31)).toBe(0);
        expect(phaseProgress(90)).toBeCloseTo(29 / 30);
        expect(phaseProgress(91)).toBe(0);
        expect(phaseProgress(500)).toBe(0);
        for (let d = 1; d <= 400; d++) expect(phaseProgress(d)).toBeLessThan(1);
    });
});

describe('the words', () => {
    const at = (n) => campStatus(START, plus(START, n - 1));

    test('the next checkpoint reads the way a coach would say it', () => {
        expect(nextCheckpointText(at(18))).toBe('Day 30 · 12 days to go');
        expect(nextCheckpointText(at(29))).toBe('Day 30 is tomorrow');
        expect(nextCheckpointText(at(30))).toBe('Day 30 is today');
        expect(nextCheckpointText(at(47))).toBe('Day 60 · 13 days to go');
        expect(nextCheckpointText(at(90))).toBe('Day 90 is today');
        expect(phaseCountText(at(18))).toBe('Phase 1 of 3');
        expect(phaseCountText(at(61))).toBe('Phase 3 of 3');
    });

    test('the marker is described as time elapsed, in both the short and the full form', () => {
        expect(CAMP_COPY.elapsedShort).toBe('Days since you began, not sessions completed.');
        expect(CAMP_COPY.elapsedFull).toMatch(/days since you began Training Camp/i);
        expect(CAMP_COPY.elapsedFull).toMatch(/isn't a measure of sessions completed or a promise of results/i);
    });

    test('an existing member is welcomed onto a roadmap: history named as still here, nothing erased, nothing restarted', () => {
        const w = welcomeCopy({ hasHistory: true });
        expect(w.heading).toBe('Welcome to Day 1 of Training Camp.');
        expect(w.sub).toMatch(/history, goals and progress are all still here/i);
        expect(w.sub).toMatch(/sessions stay exactly as they are/i);
        expect(w.sub + w.lead).not.toMatch(/start over|starting over|begin again|from scratch|reset|erase|wipe|new journey|clean slate|fresh start/i);
    });

    test('a new member is told what Training Camp is for, and is not told about a history they do not have', () => {
        const w = welcomeCopy({ hasHistory: false });
        expect(w.sub).not.toMatch(/still here/i);
        expect(w.sub).toMatch(/builds your history/i);
        expect(w.sub).toMatch(/sessions stay exactly as they are/i);
    });

    test('the start label is a plain date in the member\'s own format', () => {
        expect(startLabel('2027-01-05', 'en-GB')).toBe('Began Tue 5 Jan');
        expect(startLabel('2027-01-05', 'en-US')).toMatch(/^Began Tue,? Jan 5$/);
        expect(startLabel('garbage', 'en-GB')).toBe('');
    });

    test('NO EM DASHES anywhere a member can read', () => {
        const all = JSON.stringify([CAMP_PHASES, CAMP_COPY, welcomeCopy({ hasHistory: true }), welcomeCopy({ hasHistory: false })]);
        expect(all).not.toMatch(/\u2014/);
    });
});

describe('the storefront promise is the one a member reads here', () => {
    const store = JSON.parse(readFileSync(new URL('../tools/storefront/products.json', import.meta.url), 'utf8')).brand.trainingCamp;

    test('same phases, in the same order, with the same names, checkpoints and leads', () => {
        expect(CAMP_PHASES.length).toBe(store.phases.length);
        store.phases.forEach((sp, i) => {
            const ap = CAMP_PHASES[i];
            expect(ap.days, i).toBe(sp.days);
            expect(ap.title, i).toBe(sp.title);
            expect(ap.teaser, i).toBe(sp.text);
            expect(ap.lead, i).toBe(sp.lead);
            expect(ap.close ?? null, i).toBe(sp.close ?? null);
            expect(ap.checkpoint ?? null, i).toBe(sp.checkpoint ?? null);
        });
        expect(CAMP_CHECKPOINTS).toEqual([30, 60, 90]);
    });

    test('the signs are the storefront\'s Physical and Both signs, verbatim and in order; Mindset signs stay with Bedroom Athlete', () => {
        store.phases.forEach((sp, i) => {
            const expected = (sp.signs || []).filter((s) => s.tag !== 'mind').map((s) => s.text);
            expect([...CAMP_PHASES[i].signs], i).toEqual(expected);
        });
        const mind = store.phases.flatMap((p) => (p.signs || []).filter((s) => s.tag === 'mind').map((s) => s.text));
        expect(mind.length).toBeGreaterThan(0);
        for (const m of mind) expect(JSON.stringify(CAMP_PHASES)).not.toContain(m);
    });

    test('signs carry no tags in the app', () => {
        for (const p of CAMP_PHASES) for (const s of p.signs) expect(typeof s).toBe('string');
    });

    test('the note on progress is the storefront\'s sentence', () => {
        expect(CAMP_COPY.note.label).toBe(store.note.label);
        expect(CAMP_COPY.note.text).toBe(store.note.text);
        expect(CAMP_COPY.signsLabel).toBe(store.signsLabel);
    });
});

describe('the marker cannot see training', () => {
    const sources = ['../src/trainingCamp.js', '../src/trainingCampSync.js'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8'));

    test('the only modules it imports are the calendar helper and itself', () => {
        for (const src of sources) {
            const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
            for (const i of imports) expect(['./weekUtils.js', './trainingCamp.js'], i).toContain(i);
        }
    });

    test('and it never touches progression, XP, sessions or the programme', () => {
        for (const src of sources) {
            const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
            expect(code).not.toMatch(/progressionLedger|programme_start_date|sessionLog|\bxp\b|persisted|user_data|track\(/i);
        }
    });

    test('a status is a function of two dates alone', () => {
        expect(campStatus.length).toBe(2);
        expect(campDay.length).toBe(2);
        expect(JSON.stringify(campStatus(START, '2027-02-01'))).toBe(JSON.stringify(campStatus(START, '2027-02-01')));
    });
});
