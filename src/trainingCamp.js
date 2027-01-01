/**
 * Training Camp: the member's 90-day roadmap, and what comes after it.
 *
 * Pure: no DOM, no globals, no network, no clock. Every function that needs
 * "today" is handed it, so every boundary below can be tested on any date.
 *
 * WHAT THE MARKER IS. Calendar days elapsed since the member first opened
 * Training Camp, and nothing else. It is not fed by sessions completed, XP,
 * progression, goals or readiness, and it never changes a prescription, a
 * volume, an intensity or an unlock. A member who trains every day and a
 * member who has been away for a fortnight are on the same day. The copy says
 * so where the marker is shown, and the tests assert that nothing here can
 * see training data at all (this file imports none).
 *
 * WHAT HAPPENS AFTER DAY 90. The route continues. Day 91 is "Stay Game
 * Ready", the count keeps going (Day 104, Day 200), there is no "complete"
 * state, no reset, and no next checkpoint to chase.
 *
 * WHERE THE START DATE LIVES. Supabase auth user_metadata.training_camp_start,
 * exactly like the preferred name: it arrives with the session, follows the
 * member across devices and needed no migration. trainingCampSync.js decides
 * how it is created, cached and reconciled. It is deliberately NOT in
 * user_data and deliberately NOT the existing programme_start_date column,
 * which means something else (when progression accounting began) and is
 * null on purpose for established members.
 *
 * WORDS. The phase names, checkpoints, leads and signs are the storefront's
 * (tools/storefront/products.json, brand.trainingCamp), kept verbatim so the
 * promise a member bought into is the one they read here. Only the physical
 * and shared signs appear in The Blueprint; the mindset signs belong to
 * Bedroom Athlete. tests/trainingCamp.test.js compares every string here with
 * the storefront's so the two cannot drift apart.
 */
import { localDateKey } from './weekUtils.js';

/** The auth user_metadata key. One key, one value, nothing else is ever written. */
export const CAMP_START_KEY = 'training_camp_start';

/** The three checkpoints, in days since the member began. */
export const CAMP_CHECKPOINTS = Object.freeze([30, 60, 90]);

/**
 * A stored date earlier than this is not a date this feature could have
 * written, so it reads as absent rather than putting a member on "Day 9000".
 * It is 31 December 2026, not 1 January: on the first day this could go live it
 * was already 1 January in UTC and still 31 December for every member west of
 * it, and their "today" is a date this feature really did write.
 */
export const CAMP_FLOOR = '2026-12-31';

/** How far ahead of the member's own today a stored start may be: a device in a timezone up to a day and a bit ahead wrote "tomorrow". */
export const CAMP_FUTURE_SLACK_DAYS = 2;

/* ── Dates ───────────────────────────────────────────────────────────────── */

const DAY_MS = 86400000;

/** 'YYYY-MM-DD' to epoch-ms at UTC midnight, or null when it is not a real calendar date. */
function utcMs(key) {
    if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
    const y = +key.slice(0, 4), m = +key.slice(5, 7), d = +key.slice(8, 10);
    const t = Date.UTC(y, m - 1, d);
    const back = new Date(t);
    // Date.UTC rolls 2027-02-30 over into March. A round trip catches that.
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
    return t;
}

/** Today as the member's own calendar writes it. */
export function todayKey(now) {
    return localDateKey(now instanceof Date ? now : new Date());
}

/**
 * Whole calendar days from one date key to another. Date arithmetic on UTC
 * midnights, never on local timestamps, so a daylight-saving change (a 23 or
 * 25 hour day) cannot move a day boundary by one.
 */
export function daysBetween(fromKey, toKey) {
    const a = utcMs(fromKey), b = utcMs(toKey);
    if (a === null || b === null) return null;
    return Math.round((b - a) / DAY_MS);
}

/**
 * A start date this feature will believe.
 *
 * A real calendar date, not before the floor, and no more than two days ahead
 * of the member's today. The slack is a device in a timezone ahead of this one
 * having written "tomorrow" (the widest gap between two places on Earth is a
 * little over a day). Anything further ahead was not written by this feature,
 * and reads as absent so it can never put a member on a negative day.
 */
export function validStart(value, today) {
    if (utcMs(value) === null) return null;
    if (value < CAMP_FLOOR) return null;
    const ahead = daysBetween(today, value);
    if (ahead === null) return null;
    return ahead <= CAMP_FUTURE_SLACK_DAYS ? value : null;
}

/** The stored value, from the auth user and only from the auth user. */
export function readCampStart(user, today) {
    const raw = user && user.user_metadata ? user.user_metadata[CAMP_START_KEY] : null;
    return validStart(raw, today);
}

/** The earlier of two date keys, ignoring a missing one. */
export function earlierOf(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    return a <= b ? a : b;
}

/* ── Where a member is on the route ──────────────────────────────────────── */

/**
 * Day N. The start date is Day 1, so it is the whole calendar days since the
 * start, plus one. A start that is a day ahead of today (another timezone, see
 * validStart) is Day 1, never Day 0.
 */
export function campDay(start, today) {
    const n = daysBetween(start, today);
    if (n === null) return null;
    return Math.max(1, n + 1);
}

/** Which of the four phases a day is in: 0, 1, 2, or 3 for Stay Game Ready. */
export function phaseIndex(day) {
    if (day <= 30) return 0;
    if (day <= 60) return 1;
    if (day <= 90) return 2;
    return 3;
}

/**
 * Everything the screens say about one day. Nothing here reads training.
 *
 *   day          Day N, 1 or more, and it keeps counting past 90
 *   phase        0..3 (3 is Stay Game Ready)
 *   inCamp       true through Day 90
 *   checkpoint   30, 60 or 90: the next one, counting today; null from Day 91
 *   daysToGo     days until that checkpoint; 0 on the day itself; null from Day 91
 *   checkpointToday / checkpointTomorrow   for the words
 */
export function campStatus(start, today) {
    const day = campDay(start, today);
    if (day === null) return null;
    const phase = phaseIndex(day);
    const inCamp = phase < 3;
    const checkpoint = inCamp ? CAMP_CHECKPOINTS[phase] : null;
    const daysToGo = inCamp ? checkpoint - day : null;
    return {
        day, phase, inCamp, checkpoint, daysToGo,
        checkpointToday: inCamp && daysToGo === 0,
        checkpointTomorrow: inCamp && daysToGo === 1,
    };
}

/**
 * Where the marker sits on the route, in units of "nodes" along it: 0 is
 * Day 1, 1 is Day 30, 2 is Day 60, 3 is Day 90. It moves smoothly between
 * them by days elapsed. From Day 91 it rests on the run-on past Day 90
 * (3.5), so the route is seen to continue, and it never reaches an end.
 */
export function routePosition(day) {
    if (day >= 91) return 3.5;
    if (day <= 1) return 0;
    if (day <= 30) return (day - 1) / 29;
    if (day <= 60) return 1 + (day - 30) / 30;
    return 2 + (day - 60) / 30;
}

/** How far through its own phase a day is, from 0 up to but excluding 1. Stay Game Ready is 0. */
export function phaseProgress(day) {
    const p = phaseIndex(day);
    if (p === 3) return 0;
    const lo = [1, 31, 61][p], hi = [30, 60, 90][p];
    return (day - lo) / (hi - lo + 1);
}

/* ── The words ───────────────────────────────────────────────────────────── */

/**
 * The three phases and Stay Game Ready. `signs` is the physical and shared
 * subset of the storefront's list, in the storefront's order, without the
 * tags. `teaser` is the one-line version used on the route.
 */
export const CAMP_PHASES = Object.freeze([
    {
        days: 'Days 1–30',
        title: 'Establish Your Foundation',
        checkpoint: 'Day 30',
        teaser: "Build the discipline to stay consistent, even on days you don't feel motivated.",
        lead: "The first 30 days may be the toughest. You're learning to manage your time, make training a priority and stay consistent, even on days when you don't feel motivated. You're not just developing your sexual abilities. You're developing the discipline to maintain them.",
        signs: Object.freeze([
            'Better hip mobility, and possibly more comfortable movement during sex.',
            'Noticing less unnecessary pelvic tension.',
            'Greater awareness of your breathing and arousal.',
            'An easier time relaxing your body and calming your mind.',
        ]),
        close: 'The goal of your first 30 days is progress, not perfection.',
    },
    {
        days: 'Days 31–60',
        title: 'Find Your Rhythm',
        checkpoint: 'Day 60',
        teaser: 'Learn how your body responds to different habits.',
        lead: "Your preparation is becoming more familiar. You're learning how your body responds to different habits, how to manage physical tension and how to recognize rising arousal before it becomes difficult to control.",
        signs: Object.freeze([
            'Firmer or more consistent erections, for some men.',
            'Better breathing and more physical ease during sex.',
            "Greater awareness of when you're approaching the point of no return.",
            'An improved ability to slow down, relax and regain control.',
        ]),
        close: null,
    },
    {
        days: 'Days 61–90',
        title: 'Build Your Game',
        checkpoint: 'Day 90',
        teaser: 'See how your preparation is carrying over into the bedroom.',
        lead: "Now it's time to evaluate how your mental and physical preparation is carrying over into the bedroom. You're developing a better understanding of your body, what works for you and how to prepare yourself with intention.",
        signs: Object.freeze([
            'Improved stamina and freedom of movement.',
            'Greater ejaculatory control, which may help some men last longer.',
            'A better understanding of when your body needs training, relaxation or recovery.',
        ]),
        close: null,
    },
    {
        days: 'Beyond Day 90',
        title: 'Stay Game Ready',
        checkpoint: null,
        teaser: 'Training Camp is the beginning, not the finish line.',
        lead: 'Training Camp is the beginning, not the finish line. Continue practicing the principles, developing your sexual abilities and maintaining the habits that support your performance.',
        signs: Object.freeze([]),
        close: 'The Bedroom Athlete mentality is a lifestyle.',
    },
]);

export const CAMP_COPY = Object.freeze({
    heading: 'Training Camp',
    /* The storefront's own sentence, so the note a member read before buying is the one they read here. */
    note: {
        label: 'A note on progress',
        text: 'Individual progress varies. These are possible signs to look for, not promises or deadlines, and they can show up sooner, later or not at all. Persistent sexual-health concerns, such as ongoing erection or ejaculation difficulty, pain or pelvic symptoms, deserve evaluation by a healthcare professional.',
    },
    signsLabel: 'Possible signs of progress to look for',
    /* The clarifier. Short on the card, in full in the roadmap. */
    elapsedShort: 'Days since you began, not sessions completed.',
    elapsedFull: "The marker counts the days since you began Training Camp. It isn't a measure of sessions completed or a promise of results.",
    hereTag: 'YOU ARE HERE',
    fullRoadmap: 'Full roadmap',
    continues: 'Your route continues.',
    keepGoing: 'Keep going.',
    routeDay: (n) => `Day ${n}`,
});

/** 'Day 30 · 12 days to go', 'Day 30 is tomorrow', 'Day 30 is today'. Null from Day 91. */
export function nextCheckpointText(status) {
    if (!status || !status.inCamp) return null;
    if (status.checkpointToday) return `Day ${status.checkpoint} is today`;
    if (status.checkpointTomorrow) return `Day ${status.checkpoint} is tomorrow`;
    return `Day ${status.checkpoint} · ${status.daysToGo} days to go`;
}

/** 'Phase 2 of 3', or null for Stay Game Ready. */
export function phaseCountText(status) {
    return status && status.inCamp ? `Phase ${status.phase + 1} of 3` : null;
}

/**
 * What the member is welcomed with the first time Training Camp appears on a
 * device that is creating their start date.
 *
 * Existing members are welcomed onto a roadmap, not back to a beginning: their
 * history, goals and progress are named as still here, and nothing says they
 * are starting over. New members have no history to point at, so they are
 * told what Training Camp is for instead. Both are told it does not change
 * their sessions.
 */
export function welcomeCopy({ hasHistory }) {
    return {
        eyebrow: 'Day 1',
        heading: 'Welcome to Day 1 of Training Camp.',
        lead: 'Give yourself 90 intentional days of preparing with purpose.',
        sub: hasHistory
            ? "Your training history, goals and progress are all still here. Training Camp adds a roadmap to the journey you're already on, and your sessions stay exactly as they are."
            : "Every session you complete builds your history, and Training Camp gives you a roadmap for the journey. Your sessions stay exactly as they are.",
        button: "Let's go",
    };
}

/** 'Began Tue 5 Jan', in the member's own language and calendar. */
export function startLabel(start, locale) {
    const t = utcMs(start);
    if (t === null) return '';
    try {
        return 'Began ' + new Intl.DateTimeFormat(locale || undefined, {
            weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
        }).format(new Date(t));
    } catch (e) {
        return 'Began ' + start;
    }
}
