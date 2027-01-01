import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const html = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'index.html'), 'utf8');

/**
 * PAYOFF AND SIGNS OF PROGRESS.
 *
 * Every exercise and every habit in the library answers two questions in
 * plain words: what is this for, and how will I know it is working. They are
 * two fields, `payoff` and `signsOfProgress`, written next to `feel` and
 * `dontFeel` on each exercise record in ROUTINES and on each record in
 * HABIT_PROTOCOLS for the habits and day types that have no timer.
 *
 * This file is the floor under that copy, the same shape as
 * exerciseCopy.test.js: it reads the page the member is served, so an
 * exercise added without the two fields fails here and not in front of a
 * member. It checks shape, not quality. Whether the copy is good is a human
 * and clinical review, listed per record in the PR.
 *
 * WHICH RECORDS MAY BE EMPTY. Only a record tagged `gatedReviewOnly`, and
 * only the two routines that sit behind EQ_SESSIONS_ENABLED and
 * EXTRA_SESSIONS_ENABLED. Everything else is active and must be complete.
 */

/* A string literal exactly as the page writes it, quotes and escapes honoured. */
const literal = (s) => new Function('return ' + s)();

function field(block, name) {
    const m = block.match(new RegExp(`\\b${name}:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')`));
    return m ? literal(m[1]) : undefined;
}

function region(from, to) {
    const a = html.indexOf(from);
    const b = html.indexOf(to, a);
    expect(a, `could not find ${from}`).toBeGreaterThan(-1);
    expect(b, `could not find ${to}`).toBeGreaterThan(a);
    return html.slice(a, b);
}

/* Every exercise record: the fourteen in the ROUTINES literal, the daily
   breathing record above it, and Cat-Cow, which is appended below it. The
   EQ routine is a view over three of these, so it adds no record. */
function exerciseRecords() {
    const text = [
        region('const DAILY_PELVIC_RESET={', 'const ROUTINES={'),
        region('const ROUTINES={', '// SUPABASE + PERSISTED STATE'),
        region("ROUTINES.recovery.push({\n    title:'Cat-Cow'", '/* ── The EQ session'),
    ].join('\n');
    return text.split(/(?=title:\s*')/).slice(1).map(block => ({
        id: (block.match(/^title:\s*'([^']+)'/) || [])[1],
        payoff: field(block, 'payoff'),
        signsOfProgress: field(block, 'signsOfProgress'),
    }));
}

function habitRecords() {
    const head = 'const HABIT_PROTOCOLS=';
    const a = html.indexOf(head + '[');
    const b = html.indexOf('\n];', a);
    expect(a, 'HABIT_PROTOCOLS not found').toBeGreaterThan(-1);
    return new Function('return ' + html.slice(a + head.length, b + 2))();
}

/* ── The rules ─────────────────────────────────────────────────────────── */

const PAYOFF_MAX = 160;               // "aim for about 160 characters or fewer"
const PAYOFF_MAX_WITH_FLOOR = 185;    // a record that must also say "3L is the minimum"
const SIGNS_MAX = 200;                // "about 200 characters or fewer in total"

/* Figures a record may quote. Every other number has to be added here on
   purpose, which is the point: nothing is published as a figure without
   somebody deciding it should be. 3L is the hydration floor; 30 seconds and
   50% are the length-day dose and force the exercise itself already states. */
const ALLOWED_FIGURES = new Set(['3L', '30 seconds', '50%']);

const BANNED = [
    [/\b(guarantee[sd]?|cures?|cured|diagnos\w*|clinically|proven|permanent(ly)?)\b/i,
        'a promise or a clinical claim'],
    [/\b(inches|centimet\w*|enlarg\w*|bigger|growth)\b/i,
        'a size outcome. The copy describes the work and what a member can track, never a result'],
    [/\b(treats?|treatment|therapy|therapeutic|disease|disorder)\b/i,
        'medical language the app does not use with members'],
    [/\b(leverage|utili[sz]e|optimi[sz]e|synerg\w+|holistic|robust|seamless)\b/i,
        'corporate wording, not Coach Tee'],
];

/** Everything wrong with one record's two fields. Empty means the record is fine. */
function problems(rec, { floor = false } = {}) {
    const out = [];
    for (const name of ['payoff', 'signsOfProgress']) {
        const v = rec[name];
        if (typeof v !== 'string' || !v.trim()) { out.push(`${name} is missing or blank`); continue; }
        if (/[\u2013\u2014]/.test(v)) out.push(`${name} has a dash. Use a full stop or a comma`);
        for (const [re, why] of BANNED) if (re.test(v)) out.push(`${name} contains ${why}: "${v.match(re)[0]}"`);
        for (const f of v.match(/\d+(?:\.\d+)?\s*(?:L\b|%|seconds?\b)?/g) || []) {
            if (!ALLOWED_FIGURES.has(f.trim())) out.push(`${name} quotes the figure "${f.trim()}" with nothing behind it`);
        }
    }
    if (typeof rec.payoff === 'string' && rec.payoff.trim()) {
        const max = floor ? PAYOFF_MAX_WITH_FLOOR : PAYOFF_MAX;
        if (rec.payoff.length > max) out.push(`payoff is ${rec.payoff.length} characters, over ${max}`);
        const sentences = rec.payoff.split(/(?<=[.!?])\s+/).filter(Boolean).length;
        if (sentences < 1 || sentences > 2) out.push(`payoff is ${sentences} sentences, wanted 1 or 2`);
    }
    if (typeof rec.signsOfProgress === 'string' && rec.signsOfProgress.trim()) {
        if (rec.signsOfProgress.length > SIGNS_MAX) out.push(`signsOfProgress is ${rec.signsOfProgress.length} characters, over ${SIGNS_MAX}`);
        const cues = rec.signsOfProgress.split(/,\s*(?:and\s+)?|\.\s+|;\s*/).filter(s => s.trim()).length;
        if (cues < 2 || cues > 3) out.push(`signsOfProgress has ${cues} cues, wanted 2 or 3`);
    }
    return out;
}

const GOOD = {
    payoff: 'Practise catching your arousal early and stopping before the point of no return. Progress varies from man to man.',
    signsOfProgress: 'You notice the urge building earlier each time, and it settles fully when you stop.',
};

describe('the schema check can actually fail', () => {
    /* A guard that cannot fail is the same as no guard, so the checker is
       shown bad records before it is trusted with the real ones. */
    test('a complete record passes', () => {
        expect(problems(GOOD)).toEqual([]);
    });

    test.each([
        ['no payoff',             { ...GOOD, payoff: undefined }],
        ['no signsOfProgress',    { ...GOOD, signsOfProgress: undefined }],
        ['a blank payoff',        { ...GOOD, payoff: '' }],
        ['a whitespace payoff',   { ...GOOD, payoff: '   ' }],
        ['a non-string field',    { ...GOOD, signsOfProgress: 7 }],
        ['an em dash',            { ...GOOD, payoff: 'Helps you stay in control \u2014 every time.' }],
        ['an en dash',            { ...GOOD, signsOfProgress: 'Slower climb, calmer spikes \u2013 and a quick settle.' }],
        ['a promise',             { ...GOOD, payoff: 'Guaranteed to help you last longer.' }],
        ['a size outcome',        { ...GOOD, payoff: 'Adds inches over a few weeks.' }],
        ['a figure with no source', { ...GOOD, signsOfProgress: 'You last 12 minutes longer, settle faster, and recover quicker.' }],
        ['a payoff that is too long', { ...GOOD, payoff: 'Helps you last longer. '.repeat(8).trim() }],
        ['a signs line that is too long', { ...GOOD, signsOfProgress: 'Slower climb, calmer spikes, quick settle. '.repeat(6) }],
        ['three sentences in the payoff', { ...GOOD, payoff: 'One. Two. Three.' }],
        ['a single cue',          { ...GOOD, signsOfProgress: 'Your arousal climbs slower.' }],
        ['four cues',             { ...GOOD, signsOfProgress: 'Slower climb, calmer spikes, quick settle, and steady rhythm.' }],
    ])('it rejects %s', (_label, rec) => {
        expect(problems(rec).length).toBeGreaterThan(0);
    });
});

describe('every exercise carries payoff and signsOfProgress', () => {
    const records = exerciseRecords();

    test('all sixteen exercises were found, so the scan is not vacuous', () => {
        /* 2 length, 2 girth, 2 stamina, 10 recovery. The EQ routine is three
           of the recovery records again, not new ones. */
        expect(records.map(r => r.id)).toEqual(expect.arrayContaining([
            'Directional Pulls', 'V-Stretch', 'Wet Jelq', 'Uli \u2014 Manual Clamp',
            'Edging \u2014 Controlled Hold', 'Lateral Compression',
            'Kegel Contractions', 'Reverse Kegel Stretch', 'Pelvic Floor Release',
            'Pelvic Floor Endurance Hold', 'Deep Squat \u2014 Malasana', 'Happy Baby',
            'Pigeon Pose', 'Butterfly Stretch', 'Diaphragmatic breathing', 'Cat-Cow',
        ]));
        expect(records).toHaveLength(16);
        expect(new Set(records.map(r => r.id)).size).toBe(16);
    });

    test('no exercise is missing either field', () => {
        const bad = records.filter(r => problems(r).length).map(r => `${r.id}: ${problems(r).join('; ')}`);
        expect(bad, bad.join('\n')).toEqual([]);
    });

    test('no two exercises share a payoff, so none was pasted twice', () => {
        const seen = new Map();
        const dupes = [];
        for (const r of records) {
            if (seen.has(r.payoff)) dupes.push(`${r.id} repeats ${seen.get(r.payoff)}`);
            seen.set(r.payoff, r.id);
        }
        expect(dupes).toEqual([]);
    });

    test('the paired drills say how they work together', () => {
        const by = Object.fromEntries(records.map(r => [r.id, r]));
        /* The reverse kegel and the breathing reset are one cycle: the floor
           drops on the inhale and comes back on its own, so tension drops before
           the member clenches. Each half has to say so, and name the
           between-drill reset they both feed, or the pair reads as two unrelated
           drills. tests/breathResetCopy.test.js holds the inhale-only rule. */
        expect(by['Reverse Kegel Stretch'].payoff).toMatch(/on the inhale/i);
        expect(by['Reverse Kegel Stretch'].payoff).toMatch(/instead of clenching/i);
        expect(by['Reverse Kegel Stretch'].payoff).toMatch(/between-drill reset/i);
        expect(by['Diaphragmatic breathing'].payoff).toMatch(/breathe in/i);
        expect(by['Diaphragmatic breathing'].payoff).toMatch(/before you clench/i);
        expect(by['Diaphragmatic breathing'].payoff).toMatch(/between-drill reset/i);
        /* Edging and Lateral Compression are the two steps of the stamina
           session, in that order. */
        expect(by['Lateral Compression'].payoff).toMatch(/stamina session/i);
        /* Wet Jelq opens a girth round and the Uli clamp closes it. */
        expect(by['Wet Jelq'].payoff).toMatch(/Uli/);
        expect(by['Uli \u2014 Manual Clamp'].payoff).toMatch(/jelq/i);
    });
});

describe('habit and protocol records', () => {
    const habits = habitRecords();
    const active = habits.filter(h => !h.gatedReviewOnly);

    test('the library lists the habits and the two gated routines', () => {
        expect(habits.map(h => h.id)).toEqual(
            ['hydration', 'sleep', 'warmup', 'restDay', 'supportDay', 'eqSession', 'saturdayStaminaExtra']);
    });

    test('every active record is complete and says where it sits in the rotation', () => {
        const bad = active.map(h => ({ h, p: problems(h, { floor: h.id === 'hydration' }) }))
            .filter(x => x.p.length).map(x => `${x.h.id}: ${x.p.join('; ')}`);
        expect(bad, bad.join('\n')).toEqual([]);
        for (const h of active) {
            expect(typeof h.slot === 'string' && h.slot.trim().length > 20, `${h.id} needs a slot`).toBe(true);
            expect(typeof h.name === 'string' && h.name.trim().length > 2, `${h.id} needs a name`).toBe(true);
        }
    });

    test('hydration names 3L as the tracker\'s goal, not as a minimum or a requirement for everyone', () => {
        const h = habits.find(x => x.id === 'hydration');
        expect(h.payoff).toMatch(/\b3L\b/);
        expect(h.payoff).toMatch(/tracker uses 3L a day as its goal/i);
        expect(h.payoff).toMatch(/needs vary/i);
        expect(h.payoff).not.toMatch(/minimum|baseline|must|need to|at least|required/i);
    });

    test('every surface a record names is an element in the page', () => {
        for (const h of habits.filter(x => x.surface)) {
            expect(html, `${h.id} points at #${h.surface}`).toContain(`id="${h.surface}"`);
        }
    });
});

describe('gated routines do not slip into the active rotation', () => {
    const habits = habitRecords();
    const gated = habits.filter(h => h.gatedReviewOnly);

    test('exactly the EQ session and the Saturday extra are tagged, each with its own flag', () => {
        expect(gated.map(h => [h.id, h.gate])).toEqual([
            ['eqSession', 'EQ_SESSIONS_ENABLED'],
            ['saturdayStaminaExtra', 'EXTRA_SESSIONS_ENABLED'],
        ]);
    });

    test('both flags are false in the page this file reads', () => {
        expect(html).toMatch(/^let EQ_SESSIONS_ENABLED=false;/m);
        expect(html).toMatch(/^let EXTRA_SESSIONS_ENABLED=false;/m);
    });

    test('the EQ session carries approved copy that passes the same rules, and still has no place to render', () => {
        /* The copy was written in the Erection Quality launch brief and the owner approved it. The record stays
           tagged until the flag is switched on, so renderCoaching() still refuses it, and it has no surface. */
        const eq = gated.find(h => h.id === 'eqSession');
        expect(problems(eq), problems(eq).join('; ')).toEqual([]);
        expect(eq.surface).toBeNull();
        expect(eq.gatedReviewOnly).toBe(true);
        expect(eq.payoff).toMatch(/breathing/i);
        expect(eq.payoff).toMatch(/pelvic floor release/i);
        /* Practice and what a member notices, never an erection outcome. */
        for (const field of [eq.payoff, eq.signsOfProgress]) {
            expect(field).not.toMatch(/\berections?\b/i);
            expect(field).not.toMatch(/will (improve|boost|restore|strengthen|fix|increase)/i);
        }
    });

    test('the Saturday extra has no copy yet and no place to render', () => {
        const extra = gated.find(h => h.id === 'saturdayStaminaExtra');
        expect(extra.payoff).toBeUndefined();
        expect(extra.signsOfProgress).toBeUndefined();
        expect(extra.surface).toBeNull();
    });

    test('nothing is exempt from the schema unless it is tagged', () => {
        const exempt = habits.filter(h => problems(h).length && !h.gatedReviewOnly);
        expect(exempt.map(h => h.id)).toEqual([]);
    });
});

describe('where the copy renders', () => {
    test('the block sits inside Setup and technique, below feel and stop, above How to do it', () => {
        const technique = html.indexOf('<details id="guide-technique"');
        const end = html.indexOf('</details>', technique);
        const block = html.indexOf('<dl id="ex-coaching"');
        const feel = html.indexOf('id="feel-msg"');
        const stop = html.indexOf('id="dont-feel-msg"');
        const howto = html.indexOf('<div id="howto-panel"');
        expect(technique).toBeGreaterThan(-1);
        expect(block).toBeGreaterThan(technique);
        expect(block).toBeLessThan(end);
        expect(block).toBeGreaterThan(Math.max(feel, stop));
        expect(block).toBeLessThan(howto);
    });

    test('the block starts hidden, so a record with no copy shows no empty labels', () => {
        expect(html).toMatch(/<dl id="ex-coaching" class="coaching-block hidden/);
        expect(html).toMatch(/<dl id="hydration-coaching" class="coaching-block hidden/);
        expect(html).toMatch(/<dl id="sleep-coaching" class="coaching-block hidden/);
    });

    test('the exercise screen hides the block for the two gated routines', () => {
        expect(html).toContain(
            "renderCoaching(document.getElementById('ex-coaching'),(session.routineType==='eq'||session.isExtra===true)?null:ex,isRecovSession);");
    });

    test('the renderer refuses a gated record and needs both fields', () => {
        const fn = region('function coachingFields(rec){', 'function renderHabitCoaching()');
        expect(fn).toContain('rec.gatedReviewOnly');
        expect(fn).toMatch(/payoff&&signs\?/);
    });
});

describe('the Manual and the tips agree with the cards', () => {
    /* The Manual and the daily tips are older copy that sits beside the new
       payoff lines. Two of them contradicted the cards: the Manual's Edging
       card said "then hold" while the exercise says stop completely, and the
       hydration copy called 3L a "target", "not a line you cross into danger"
       and "upkeep and not a lever" while the hydration card says 3L is the
       minimum baseline and supports stronger erections. These pins keep them
       saying the same thing. */
    test("the Manual's Edging card says stop completely and let the urge settle, not hold", () => {
        const m = html.match(/Edging \u2014 Controlled Hold<\/strong> \u2014 ([^<]*)</);
        expect(m, 'the Manual Edging card was not found').not.toBeNull();
        expect(m[1]).toMatch(/stop completely/);
        expect(m[1]).toMatch(/fully settle/);
        expect(m[1]).not.toMatch(/then hold|plateau/i);
    });

    test('the Manual, both tips and the card all call 3L the tracker\'s goal, and none calls it a minimum', () => {
        /* Phase 3 reversed the earlier wording. 3L is the figure the HQ tracker is set to, which is a fact about the
           app, and it is a simple benchmark, not a requirement: needs vary with size, weather and effort. The tracker,
           its bar and its logging are unchanged; only what the words claim changed. */
        expect(html).not.toMatch(/minimum baseline|The minimum target is 3L/i);
        expect(html.split('3L a day as a simple goal').length - 1).toBe(2);        // the two daily tips
        expect(html.split('3L a day as its goal, a simple benchmark, and your own needs vary').length - 1).toBe(2);   // the two Manual paragraphs
        const card = habitRecords().find(h => h.id === 'hydration');
        expect(card.payoff).toMatch(/3L a day as its goal/);
    });

    test.each([
        'The minimum target is 3L daily',
        'daily target this app tracks',
        'is the target this app tracks',
        'not a line you cross into danger',
        'not because something goes wrong the moment you fall short',
        'mechanistic rather than demonstrated, so treat it as upkeep',
        'not as a lever',
    ])('the old hydration wording "%s" is gone', (phrase) => {
        expect(html).not.toContain(phrase);
    });
});
