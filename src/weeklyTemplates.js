/**
 * The weekly template for each goal: which primary session a weekday carries,
 * which daily-practice items it lists, and whether it is a Support day.
 *
 * WHAT THIS IS
 *
 * The owner's weekly tables, as data. Nothing here prescribes a dose, decides
 * a mode or gates anything: the practice engine in src/pelvicPractice.js
 * turns a day's items into a dated practice plan, and the contraction gate in
 * the page (isExerciseBlocked) stays the single authority on contraction work.
 *
 * INDEXING, BECAUSE TWO ORDERS MEET HERE
 *
 * Every array in WEEK_TEMPLATES is MONDAY-FIRST: index 0 is Monday and index
 * 6 is Sunday, matching the tables as the owner wrote them. GOALS in
 * app/index.html, the legacy `schedule` column and the generator are all
 * SUNDAY-FIRST (Date#getDay() order). legacyScheduleFor() is the one place
 * the two meet, so nothing else does index arithmetic.
 *
 * `items` EXCLUDES breathing. Breathing is always step 0 of every practice
 * plan that has steps, so writing it into seven rows would only create a way
 * for one row to forget it.
 *
 * Support days are `rest` plans with presentation metadata. They carry no
 * primary and no supporting work, so the legacy projection and the
 * notification function keep reading them as `rest`.
 *
 * Pure: no DOM, no clock, no globals.
 */

/** Practice ids a template may list. Breathing is implied, Cat-Cow is excluded. */
export const TEMPLATE_ITEM_IDS = Object.freeze([
    'kegel', 'reverseRelease', 'floorRelease', 'enduranceHold',
    'squat', 'happyBaby', 'pigeon', 'butterfly',
]);
/** The contraction items. The page's gate decides whether a member may do them. */
export const CONTRACTION_ITEM_IDS = Object.freeze(['kegel', 'enduranceHold']);
/** The release items that balance a contraction item. */
export const RELEASE_ITEM_IDS = Object.freeze(['reverseRelease', 'floorRelease']);
export const PRIMARY_TYPES = Object.freeze(['length', 'girth', 'stamina']);
export const MAX_TEMPLATE_ITEMS = 3;
/** Monday-first weekday names, for messages and tests. */
export const WEEKDAYS = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

const day = (primary, items, support = false) =>
    Object.freeze({ primary, items: Object.freeze(items), support });

/** MONDAY-FIRST. See the header. */
export const WEEK_TEMPLATES = Object.freeze({
    size: Object.freeze([
        day('length', []),
        day('girth', ['floorRelease']),
        day('length', ['squat']),
        day(null, ['reverseRelease', 'happyBaby']),
        day('girth', ['floorRelease']),
        day('length', ['butterfly']),
        day(null, ['floorRelease', 'squat']),
    ]),
    /* Last Longer. */
    stamina: Object.freeze([
        day('stamina', ['reverseRelease']),
        day(null, ['enduranceHold', 'squat', 'happyBaby'], true),
        day('stamina', ['floorRelease', 'butterfly']),
        day(null, ['reverseRelease', 'happyBaby']),
        day('stamina', ['kegel', 'reverseRelease']),
        day(null, ['enduranceHold', 'pigeon', 'floorRelease'], true),
        day(null, ['happyBaby', 'floorRelease']),
    ]),
    /* Erection quality, the production preset while EQ_SESSIONS_ENABLED is
       false. The flag-gated EQ week (eqSchedule, fullRestDays) is separate
       and does not read this table. */
    eq: Object.freeze([
        day('stamina', ['kegel', 'reverseRelease']),
        day(null, ['enduranceHold', 'squat', 'butterfly'], true),
        day('stamina', ['reverseRelease', 'floorRelease']),
        day(null, ['floorRelease', 'squat']),
        day('stamina', ['kegel', 'floorRelease', 'pigeon']),
        day(null, ['enduranceHold', 'happyBaby', 'butterfly'], true),
        day(null, ['reverseRelease', 'squat']),
    ]),
    all: Object.freeze([
        day('length', ['squat']),
        day('girth', ['floorRelease', 'reverseRelease']),
        day('stamina', ['kegel', 'butterfly']),
        day(null, ['floorRelease', 'happyBaby']),
        day('length', ['enduranceHold', 'floorRelease', 'pigeon']),
        day('girth', ['happyBaby']),
        day(null, ['reverseRelease', 'squat']),
    ]),
});

const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

/** Date#getDay() (Sunday = 0) to a Monday-first index. */
export const mondayIndex = (sundayFirst) => (sundayFirst + 6) % 7;

/**
 * The legacy seven-slot week for a goal, SUNDAY-FIRST, as GOALS stores it.
 * Returns a fresh array, or null for an unknown goal.
 */
export function legacyScheduleFor(goal) {
    if (typeof goal !== 'string' || !has(WEEK_TEMPLATES, goal)) return null;
    const week = WEEK_TEMPLATES[goal];
    const out = [];
    for (let d = 0; d < 7; d++) out.push(week[mondayIndex(d)].primary || 'rest');
    return out;
}

/** Sunday-first weekday indices that are Support days, as GOALS.supportDays stores them. */
export function supportDaysFor(goal) {
    if (typeof goal !== 'string' || !has(WEEK_TEMPLATES, goal)) return null;
    const week = WEEK_TEMPLATES[goal];
    const out = [];
    for (let d = 0; d < 7; d++) if (week[mondayIndex(d)].support) out.push(d);
    return out;
}

/**
 * The template entry for a date, or null.
 *
 * `slot` is the legacy slot the plan for that date carries. The entry is
 * returned only when it agrees with it ('rest' for a day with no primary), so
 * a template can never dress up a day whose primary came from somewhere else.
 * The weekday comes from the date key at local noon, the same rule the
 * generator uses, so the answer never depends on when it was asked.
 */
export function templateEntryFor(goal, dateKey, slot) {
    if (typeof goal !== 'string' || !has(WEEK_TEMPLATES, goal)) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof dateKey === 'string' ? dateKey : '');
    if (!m) return null;
    const when = new Date(+m[1], +m[2] - 1, +m[3], 12);
    if (when.getFullYear() !== +m[1] || when.getMonth() !== +m[2] - 1 || when.getDate() !== +m[3]) return null;
    const entry = WEEK_TEMPLATES[goal][mondayIndex(when.getDay())];
    if ((entry.primary || 'rest') !== slot) return null;
    return entry;
}

/** The practice items a date lists (breathing excluded), or null. A fresh array. */
export function templateItemsFor(goal, dateKey, slot) {
    const e = templateEntryFor(goal, dateKey, slot);
    return e ? e.items.slice() : null;
}

/* ── Validators ────────────────────────────────────────────────────────────
   Each returns a list of violations, empty when the week is sound. Pure, and
   run over all four tables by tests/weeklyTemplates.test.js. */

/** Shape, vocabulary and caps. */
export function shapeViolations(week) {
    const out = [];
    if (!Array.isArray(week) || week.length !== 7) return ['not seven days'];
    week.forEach((d, i) => {
        const at = WEEKDAYS[i];
        if (!d || typeof d !== 'object') { out.push(`${at}: not an entry`); return; }
        if (d.primary !== null && !PRIMARY_TYPES.includes(d.primary)) out.push(`${at}: primary ${d.primary}`);
        if (!Array.isArray(d.items)) { out.push(`${at}: items not a list`); return; }
        if (d.items.length > MAX_TEMPLATE_ITEMS) out.push(`${at}: more than ${MAX_TEMPLATE_ITEMS} items`);
        if (new Set(d.items).size !== d.items.length) out.push(`${at}: duplicate item`);
        for (const id of d.items) if (!TEMPLATE_ITEM_IDS.includes(id)) out.push(`${at}: unknown item ${id}`);
        if (typeof d.support !== 'boolean') out.push(`${at}: support not boolean`);
    });
    return out;
}

/**
 * At most one primary per day, and never Length with Girth. The entry holds
 * a single `primary`, so both hold by construction; checked anyway so a
 * future shape change (an array of primaries) cannot quietly break them.
 */
export function primaryViolations(week) {
    const out = [];
    (Array.isArray(week) ? week : []).forEach((d, i) => {
        const p = Array.isArray(d && d.primary) ? d.primary : (d && d.primary ? [d.primary] : []);
        if (p.length > 1) out.push(`${WEEKDAYS[i]}: more than one primary`);
        if (p.includes('length') && p.includes('girth')) out.push(`${WEEKDAYS[i]}: length and girth together`);
    });
    return out;
}

/** Thursday and Sunday carry no primary. */
export function restDayViolations(week) {
    const out = [];
    for (const i of [3, 6]) if (week && week[i] && week[i].primary) out.push(`${WEEKDAYS[i]}: has a primary`);
    return out;
}

/** A Support day has no primary and lists at least one item. */
export function supportViolations(week) {
    const out = [];
    (Array.isArray(week) ? week : []).forEach((d, i) => {
        if (!d || !d.support) return;
        if (d.primary) out.push(`${WEEKDAYS[i]}: support day with a primary`);
        if (!Array.isArray(d.items) || d.items.length === 0) out.push(`${WEEKDAYS[i]}: support day with no items`);
    });
    return out;
}

/**
 * Pelvic-floor balance: every day that lists a contraction item lists a
 * release item that day or the next. The week wraps, Sunday to Monday.
 */
export function pairingViolations(week) {
    const out = [];
    if (!Array.isArray(week) || week.length !== 7) return ['not seven days'];
    const hasRelease = (d) => !!d && Array.isArray(d.items) && d.items.some(id => RELEASE_ITEM_IDS.includes(id));
    week.forEach((d, i) => {
        if (!d || !Array.isArray(d.items)) return;
        if (!d.items.some(id => CONTRACTION_ITEM_IDS.includes(id))) return;
        if (!hasRelease(d) && !hasRelease(week[(i + 1) % 7])) out.push(`${WEEKDAYS[i]}: contraction without release that day or the next`);
    });
    return out;
}

/** No Cat-Cow anywhere, by id or by name. */
export function catCowViolations(week) {
    const out = [];
    (Array.isArray(week) ? week : []).forEach((d, i) => {
        for (const id of (d && Array.isArray(d.items) ? d.items : [])) {
            if (/cat.?cow/i.test(String(id))) out.push(`${WEEKDAYS[i]}: Cat-Cow`);
        }
    });
    return out;
}

/** Every validator, for one week. */
export function weekViolations(week) {
    return [
        ...shapeViolations(week), ...primaryViolations(week), ...restDayViolations(week),
        ...supportViolations(week), ...pairingViolations(week), ...catCowViolations(week),
    ];
}
