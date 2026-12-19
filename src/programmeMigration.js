/**
 * May we generate over this member's week, or is it theirs?
 *
 * That is the only question this module answers. Not what their programme
 * should be, not what any day should contain, not whether they progress, not
 * what to do about the answer. Generation belongs to a later phase and none
 * of it is here.
 *
 * WHY A CLASSIFIER EXISTS AT ALL
 *
 * The programme is currently seven strings indexed by Date#getDay(). Three
 * different things can have put them there and the stored value does not say
 * which: the factory default, a goal preset applied in one go, or the member
 * tapping days one at a time. Day-plan generation has to project back onto
 * that column, and a projection over a week somebody arranged themselves is
 * not a migration, it is data loss with a progress bar.
 *
 * So before anything generates, every account gets classified once, and the
 * classification decides whether generation may touch them.
 *
 * THE STANDARD OF PROOF
 *
 * Prefer a false negative over overwriting member intent. A schedule is
 * attributable to a preset only when the stored state positively supports
 * that conclusion; the absence of evidence to the contrary is not support.
 * The same bar programmeStartBackfill holds itself to in src/progression.js,
 * for the same reason: the cost of a wrong confident answer falls entirely on
 * the member.
 *
 * Six of the eight exits below are CUSTOM. That is the design working, not a
 * classifier that failed to decide.
 *
 * WHAT IS DELIBERATELY NOT AN INPUT
 *
 * Session count, session log, first-session date, ledger, difficulty, start
 * date. None of them says anything about whether a week was edited.
 * assignDay() has existed since the first commit in this repository, before
 * sessions could be logged and before goals existed, so a member with zero
 * sessions has had every opportunity to arrange their own week.
 * `allTimeSessionCount === 0` is not proof of an untouched schedule and is
 * not consulted.
 *
 * WHAT THIS MODULE REFUSES TO RECONSTRUCT
 *
 * If this build had to repair the stored schedule before reading it, the
 * verdict is CUSTOM and no attempt is made to work out what the broken value
 * meant. A truncated week repaired into something that happens to equal a
 * preset must never become auto-migratable.
 *
 * THE INVARIANT THIS HANDS TO GENERATION
 *
 * While programme.custom === true and programme.adoptedAt is null, the legacy
 * schedule remains authoritative and projection must not overwrite it.
 * Explicit adoption is what permits the authority transition, and replacing
 * the legacy week is then an intended consequence of that adoption rather
 * than a migration side effect.
 *
 * WHERE THE VERDICT LIVES, AND WHY NOT AT THE TOP LEVEL
 *
 * `programme` is long-lived programme state: which programme the member is
 * on, at what version, from when, where in its cycle. A migration verdict is
 * not any of those things, so it lives under `programme.migration` and is
 * provenance rather than programme truth. Writing the verdict AS the
 * programme would mean generation had to replace the object rather than fill
 * it in.
 *
 * `custom` is the exception and is deliberately duplicated at the top level,
 * because it is live state that gates generation rather than a historical
 * fact. mayGenerateOver() reads it, not migration.source, so a later phase
 * can clear it on adoption without rewriting history.
 *
 * TWO VOCABULARIES, AND THEY OVERLAP ON ONE WORD
 *
 *   migration.presetKey   size | stamina | eq | all
 *   key                   size | lastLonger | erectionQuality | everything
 *
 * The first is the legacy goal vocabulary, which is what the stored schedule
 * can be attributed to. The second is the programme vocabulary generation
 * will use. BOTH CONTAIN `size` AND IT MEANS DIFFERENT THINGS IN EACH, which
 * is exactly how an edit assigns one from the other and nobody notices.
 * Mapping between them is the authority transition and is not done here:
 * this module always writes `key: null` and a named test holds it to that.
 *
 * Pure: no DOM, no clock, no globals, no mutation of inputs. The presets and
 * the default are injected rather than imported, because they live in the
 * page and a second copy here is exactly how two definitions drift apart.
 */

import { classifySlot, SLOT_CLASS } from './scheduleSlot.js';

/** What a stored legacy schedule turned out to be. */
export const PROGRAMME_SOURCE = Object.freeze({
    DEFAULT: 'default',
    PRESET:  'preset',
    CUSTOM:  'custom',
});

/**
 * Why the classifier reached its verdict.
 *
 * Carried into the stored programme so a support question has an answer
 * years later, and so a test can assert the route taken rather than only the
 * destination. Two inputs can both be CUSTOM for quite different reasons and
 * the product consequence differs.
 */
export const CLASSIFY_REASON = Object.freeze({
    /** Not seven slots, or a slot outside the closed legacy vocabulary. */
    UNREADABLE_SHAPE: 'unreadable_shape',
    /** This build had to repair it before reading, so provenance is unknowable. */
    REPAIRED: 'repaired_before_classification',
    /** A stored goal from a vocabulary this build does not know. */
    UNKNOWN_GOAL: 'unrecognised_goal_vocabulary',
    /** The week matches the preset for the goal the member stated. */
    PRESET_MATCHES_GOAL: 'preset_shape_matches_stated_goal',
    /** The factory default, on an account that has never stated a goal. */
    DEFAULT_NO_GOAL: 'default_shape_no_goal_ever_answered',
    /** The factory default, on an account whose stated goal wants another week. */
    DEFAULT_CONTRADICTS_GOAL: 'default_shape_contradicts_stated_goal',
    /** A preset week, but not the one the stated goal would have applied. */
    PRESET_WITHOUT_GOAL: 'preset_shape_without_matching_goal',
    /** A week this member arranged themselves. */
    NO_RECOGNISED_SHAPE: 'no_recognised_shape',
});

/** The programme model version this module writes. */
export const PROGRAMME_VERSION = 1;

/**
 * THE evidence table: the preset weeks an app version actually wrote for an
 * account that is still unclassified, Sunday-first, frozen. Today that is the
 * weeks that shipped before the goal-based weekly templates (programme
 * content version 1).
 *
 * Classification only ever runs for a member with no programme yet, and no
 * build that could leave a member unclassified ever wrote the CURRENT preset
 * weeks. So for that member a current-preset match is coincidence, and only
 * a week from this table, together with the stated goal it was written
 * with, is the positive evidence rule 4 requires.
 *
 * Historical data, deliberately not injected: the page no longer holds these
 * weeks anywhere. When the presets change again, the retiring weeks are
 * APPENDED here (per goal, alongside the ones already present); nothing is
 * removed, because a member may still be holding any of them.
 */
export const LEGACY_PRESET_WEEKS = Object.freeze({
    size:    Object.freeze(['length', 'girth', 'rest', 'length', 'girth', 'rest', 'rest']),
    stamina: Object.freeze(['stamina', 'rest', 'stamina', 'rest', 'stamina', 'rest', 'rest']),
    eq:      Object.freeze(['stamina', 'rest', 'length', 'rest', 'stamina', 'rest', 'rest']),
    all:     Object.freeze(['length', 'girth', 'rest', 'stamina', 'length', 'rest', 'rest']),
});

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/* A calendar date, optionally followed by a time. See mayGenerateOver. */
const ADOPTED_AT = /^\d{4}-\d{2}-\d{2}/;
const sameWeek = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length
        && a.every((v, i) => v === b[i]);

/**
 * Is this seven slots this build can read?
 *
 * Length and vocabulary, nothing else. classifySlot() owns what a slot may
 * be, with no options passed, so the closed legacy vocabulary is the only
 * one accepted and a caller cannot widen it to make a custom week look
 * recognised.
 */
function readableWeek(schedule) {
    if (!Array.isArray(schedule) || schedule.length !== 7) return false;
    return schedule.every(s => classifySlot(s) !== SLOT_CLASS.UNRESOLVED);
}

/**
 * Classify a stored legacy schedule.
 *
 * Returns { verdict, reason, presetKey }. presetKey is non-null only for a
 * PRESET verdict, and it names which preset the EXISTING week is attributable
 * to. It is not a decision about what to generate.
 *
 * `schedule` is the value as loaded, which in the application means after
 * normaliseSchedule() has run, hence `scheduleRepaired`. The function does
 * not assume its caller repaired anything: a readable week is a precondition
 * it checks rather than inherits.
 */
export function classifyLegacySchedule(input) {
    const {
        schedule,
        scheduleRepaired,
        primaryGoal,
        presets,
        defaultSchedule,
    } = isPlainObject(input) ? input : {};

    const table = isPlainObject(presets) ? presets : {};
    const keys = Object.keys(table);
    const custom = (reason) => ({
        verdict: PROGRAMME_SOURCE.CUSTOM, reason, presetKey: null,
    });

    /* 1. Seven readable slots, or nothing can be said about it. */
    if (!readableWeek(schedule)) return custom(CLASSIFY_REASON.UNREADABLE_SHAPE);

    /* 2. Repair happened, so the stored value was not something this build
          could read, and nothing about it is attributable. Deliberately
          ahead of every shape comparison: a repaired week may now equal a
          preset exactly, and that coincidence is not evidence. */
    if (scheduleRepaired === true) return custom(CLASSIFY_REASON.REPAIRED);

    /* 3. A goal we cannot interpret is a goal we cannot attribute a shape
          with. The vocabulary has never changed in production, so this is
          reached through an imported backup or a future vocabulary change. */
    if (typeof primaryGoal === 'string' && primaryGoal !== ''
        && !Object.prototype.hasOwnProperty.call(table, primaryGoal)) {
        return custom(CLASSIFY_REASON.UNKNOWN_GOAL);
    }

    const goal = (typeof primaryGoal === 'string'
        && Object.prototype.hasOwnProperty.call(table, primaryGoal)) ? primaryGoal : '';
    const matched = keys.filter(k => sameWeek(schedule, table[k]));
    const isDefault = sameWeek(schedule, defaultSchedule);

    /* 4. The only positive attribution in the table. The stored week is the
          week an earlier selectGoal wrote for the stated goal
          (LEGACY_PRESET_WEEKS), and that code path wrote the goal with it, so
          the two agreeing is evidence rather than coincidence. A match with
          the CURRENT preset is not: no build that could leave this member
          unclassified ever wrote it, so it goes to rule 7 (prefer a false
          negative). This is also the route for the previous Size week, which
          is byte-identical to the default. */
    const legacyMatched = Object.keys(LEGACY_PRESET_WEEKS)
        .filter(k => sameWeek(schedule, LEGACY_PRESET_WEEKS[k]));
    if (goal !== '' && legacyMatched.includes(goal)) {
        return {
            verdict: PROGRAMME_SOURCE.PRESET,
            reason: CLASSIFY_REASON.PRESET_MATCHES_GOAL,
            presetKey: goal,
        };
    }

    /* 5. The narrowest claim here, and the only non-custom verdict for an
          account with no stated goal. It does NOT prove no edit happened;
          assignDay predates everything and leaves no trace. It proves that no
          preset was ever applied, because the only code that applies one also
          records the goal, and that the stored week is byte-identical to the
          factory default. A member who edited away and back lands here and
          is treated exactly like one who never edited: the default is the
          version-1 Size week in LEGACY_PRESET_WEEKS, so the programme
          generated for them is Size, on its current week like every other
          Size member. */
    if (goal === '' && isDefault) {
        return {
            verdict: PROGRAMME_SOURCE.DEFAULT,
            reason: CLASSIFY_REASON.DEFAULT_NO_GOAL,
            presetKey: null,
        };
    }

    /* 6. The default week on an account whose stated goal would have applied
          a different one. They declined the prompt or edited their way back,
          and we cannot tell which. Its own reason code because the support
          answer and the product consequence differ from rule 7. */
    if (isDefault) return custom(CLASSIFY_REASON.DEFAULT_CONTRADICTS_GOAL);

    /* 7. A preset week that cannot be attributed: a version-1 week that is
          not the one their goal would have applied, or a week equal to a
          CURRENT preset, which no earlier build wrote and so is coincidence
          whatever the stated goal (rule 4). Custom either way, with the
          reason code version-1 weeks already had. */
    if (matched.length > 0 || legacyMatched.length > 0) return custom(CLASSIFY_REASON.PRESET_WITHOUT_GOAL);

    /* 8. A week they arranged themselves. */
    return custom(CLASSIFY_REASON.NO_RECOGNISED_SHAPE);
}

/**
 * The programme object a classification is stored as.
 *
 * Separate from the verdict so the decision stays testable without a clock,
 * and so the stored shape can change without touching a single rule.
 *
 * `adopted` is written for every class and is only consulted when `custom` is
 * true. One stored shape is worth more than a field that is sometimes absent.
 *
 * There is deliberately no frozen copy of the legacy schedule in here. The
 * schedule column is already that copy, this phase does not write it, and
 * projection may not overwrite it while a custom member is unadopted. A
 * second representation would be another lifecycle to keep correct for no
 * additional safety.
 */
export function migrationProgramme(classification, opts) {
    const c = isPlainObject(classification) ? classification : {};
    const verdict = Object.values(PROGRAMME_SOURCE).includes(c.verdict)
        ? c.verdict : PROGRAMME_SOURCE.CUSTOM;
    const reason = typeof c.reason === 'string' && c.reason !== ''
        ? c.reason : CLASSIFY_REASON.NO_RECOGNISED_SHAPE;
    const custom = verdict === PROGRAMME_SOURCE.CUSTOM;
    return {
        /* Which programme, in the FUTURE vocabulary. Always null here:
           translating a legacy preset into a programme is the authority
           transition, not a migration record. */
        key: null,
        version: PROGRAMME_VERSION,
        /* A date, not a boolean. A boolean adoption model would have to be
           replaced the moment anything needs to know WHEN, and "has the
           member adopted" is answerable from the date. */
        adoptedAt: null,
        custom,
        cyclePosition: null,
        migration: {
            source: verdict,
            presetKey: (verdict === PROGRAMME_SOURCE.PRESET && typeof c.presetKey === 'string')
                ? c.presetKey : null,
            reason,
            classifiedAt: dayKey(opts && opts.now),
        },
    };
}

/**
 * Local calendar day, as a date key.
 *
 * Local rather than UTC, matching localDayKey in src/liveness.js: the date
 * recorded is the one the member would have seen on their own calendar.
 */
function dayKey(now) {
    const d = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(d.getTime())) return null;
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * May generation touch this member's week?
 *
 * The invariant in one place, so no caller has to remember which fields to
 * check. A member with no classification yet is not generatable: absence of
 * a verdict is not permission.
 *
 * `custom` is what gates, not migration.source. A programme whose source says
 * preset but which is flagged custom is contradictory, and the safe reading
 * of a contradiction is no.
 *
 * adoptedAt has to look like a date rather than merely be truthy, so an
 * `adoptedAt: true` in a hand-edited backup cannot buy generation and neither
 * can a whitespace string. A prefix match rather than a full date-key check,
 * because a later phase may choose to store a full timestamp and this gate
 * must not be the thing that decides that. A malformed date is not proof of
 * adoption, which is the same rule the classifier works under.
 */
export function mayGenerateOver(programme) {
    if (!isPlainObject(programme)) return false;
    const m = programme.migration;
    if (!isPlainObject(m)) return false;
    if (!Object.values(PROGRAMME_SOURCE).includes(m.source)) return false;
    if (programme.custom === true) return ADOPTED_AT.test(programme.adoptedAt);
    return true;
}
