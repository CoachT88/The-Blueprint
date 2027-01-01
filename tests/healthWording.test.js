import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'index.html'), 'utf8');

/**
 * What the app says about health, measured against what has been measured.
 *
 * Phase 3 reviewed the in-app wording against the published research (read on
 * PubMed, kept in the PR notes and not in the app). The evidence is uneven:
 * aerobic exercise has the strongest support for erections; pelvic floor
 * training has promising but mixed results for erections and limited evidence
 * for ejaculation control; behavioural techniques for ejaculation control have
 * limited controlled evidence; nothing here has been trialled as a programme.
 *
 * So the app keeps the coach's voice and says what each technique is FOR,
 * without stating a mechanism as an outcome, a sensation as proof of
 * adaptation, or a figure as a requirement. Safety and stop signals are not
 * touched by this file's subject: they live in `dontFeel` and the screener, and
 * the last describe block holds them where they were.
 *
 * Every phrase below was in the app before Phase 3. This file fails against
 * that version, which is the point of it.
 */

describe('claims the app no longer makes', () => {
    test.each([
        ['an evidence grade the research does not support', /reasonable evidence behind it/i],
        ['a certainty about what a tight floor does', /hypertonic floor gets worse with kegels, not better/i],
        ['a causal claim about anxiety', /Fix the physical foundation|often rooted in poor vascular or pelvic floor health/i],
        ['a last-longer outcome stated as what an exercise does', /Trains you to last longer/i],
        ['an erection outcome stated as what an exercise does', /Helps you get harder erections/i],
        ['a lasts-longer-in-bed outcome', /control lasts longer in bed/i],
        ['a mechanism nobody has shown for this protocol', /vascular conditioning/i],
        ['more blood in, more adaptation', /More blood in = more pressure/i],
        ['an unsourced preventive claim', /helps prevent aching blue balls|Cuts a rising urge fast so you last longer/i],
        ['an erection outcome offered as a sign of progress', /morning wood shows up more often/i],
        ['a sensation offered as proof the control carries into sex', /control carries into sex/i],
        ['3L as a minimum or a requirement', /minimum baseline|Hit 3L before training|Aim for at least 2L/i],
        ['a universal hydration floor for a beginner', /Even Beginner sessions need good hydration/i],
    ])('%s is gone', (_why, re) => {
        expect(html).not.toMatch(re);
    });
});

describe('what replaced them says what a technique is for, at the strength the evidence allows', () => {
    const manualKegel = (html.match(/<strong class="text-slate-300">Kegel Contractions<\/strong>([\s\S]*?)<\/p>/) || [])[1];
    const benefit = (html.match(/benefit:'(Builds voluntary pelvic floor control\.[^']*)'/) || [])[1];

    test('the Manual names pelvic floor training as promising but mixed for erections and limited for ejaculation control', () => {
        expect(manualKegel, 'Manual Kegel card').toBeTruthy();
        expect(manualKegel).toMatch(/promising but mixed for erections/);
        expect(manualKegel).toMatch(/still limited for ejaculation control/);
        expect(manualKegel).toMatch(/one useful part of your training/);
    });

    test('the Kegel benefit says the same, in the same tier', () => {
        expect(benefit, 'Kegel benefit').toBeTruthy();
        expect(benefit).toMatch(/promising but still limited/);
    });

    test('and both keep the reason a tight floor should not be strengthened, without the certainty', () => {
        expect(manualKegel).toMatch(/strengthening a tight floor can leave it more tense/);
        expect(benefit).toMatch(/floor is not already holding too much tension/);
    });

    test('the screener instruction and the "only when appropriate" line stay where they were', () => {
        expect(manualKegel).toMatch(/Take the Pelvic Floor Check in this Manual first; if it flags you, the app removes these from your protocol automatically\./);
        expect(manualKegel).toMatch(/Use only when strengthening is appropriate for you\./);
    });

    test('Edging says it is a technique used to build control, and that progress varies', () => {
        const payoff = (html.match(/payoff:"(Practise catching your arousal early[^"]*)"/) || [])[1];
        expect(payoff, 'Edging payoff').toBeTruthy();
        expect(payoff).toMatch(/a technique used to build ejaculatory control/);
        expect(payoff).toMatch(/Progress varies/);
    });

    test('the coach tip on confidence runs both ways and ends at the doctor, once, in one sentence', () => {
        const tip = (html.match(/title: 'Mind and body work together\.', body: '([^']*)'/) || [])[1];
        expect(tip, 'confidence tip').toBeTruthy();
        expect(tip).toMatch(/feed each other/);
        expect(tip.match(/doctor/g)).toHaveLength(1);
        expect(tip).not.toMatch(/\b(cure|fix|resolves?|rooted)\b/i);
    });

    test('the circulation tip points at aerobic exercise, the best-supported habit, and promises no adaptation', () => {
        const tip = (html.match(/title: 'Look after your circulation\.', body: '([^']*)'/) || [])[1];
        expect(tip, 'circulation tip').toBeTruthy();
        expect(tip).toMatch(/aerobic exercise is among the best-supported/);
        expect(tip).not.toMatch(/adaptation|more blood|pressure|stretch/i);
    });

    test('the list of signs is labelled as possible', () => {
        expect(html).toContain("['Possible signs of progress',f.signs]");
        expect(html).not.toContain("['Signs of progress',f.signs]");
    });
});

describe('hydration: 3L is the tracker\'s goal, and a member is never told it is a rule', () => {
    const lines = html.split('\n');
    const mentioning3L = lines.filter((l) => /\b3L\b/.test(l) && /tracker|goal|benchmark/i.test(l));

    test('every place that states 3L in words calls it a goal or a benchmark', () => {
        expect(mentioning3L.length).toBeGreaterThanOrEqual(6);
        for (const l of lines.filter((x) => /3L a day/.test(x))) {
            expect(l, l.trim().slice(0, 80)).toMatch(/tracker uses 3L a day as (its|a simple) goal/);
        }
    });

    test('the daily tips and the Manual say needs vary, in the coach\'s voice', () => {
        expect(html).toMatch(/your own needs vary with your size, the weather and how hard you train/);
        expect(html.split('and your own needs vary').length - 1).toBeGreaterThanOrEqual(2);
    });

    test('the tracker itself is untouched: one goal constant, and the bar, logging and unit toggle still read from it', () => {
        expect(html).toContain('const HYDRATION_GOAL_ML=3000;');
        expect(html).toContain("const goalStr=isOz?Math.round(HYDRATION_GOAL_ML/ML_PER_OZ):(HYDRATION_GOAL_ML/1000);");
        expect(html).toContain('id="hydration-amount"');
        expect(html).toContain('function setHydrationToLiter(');
    });
});

describe('no new em dashes in what changed', () => {
    test.each([
        'Builds cleaner control of the pelvic floor muscles',
        'Builds endurance in the same muscles',
        'Practise catching your arousal early',
        'Practise settling a rising urge quickly',
        'Good hydration supports healthy circulation',
        'Healthy circulation supports training',
        'Physical health and confidence feed each other',
        'Research is promising but still limited',
        'promising but mixed for erections',
        'A good time to start sipping water',
    ])('"%s..."', (start) => {
        const i = html.indexOf(start);
        expect(i, start).toBeGreaterThan(-1);
        const sentence = html.slice(i, html.indexOf('\n', i));
        // up to the end of the record or paragraph the phrase sits in
        const end = sentence.search(/"\s*,\s*$|<\/p>|'\s*\}?,?\s*$/);
        expect(sentence.slice(0, end > 0 ? end : 400)).not.toMatch(/\u2014/);
    });
});

describe('the safety guidance beside this copy is where it was', () => {
    /* The stop signals live in dontFeel, one specific early line at the point of action. Phase 3 rewrote the words
       around them and none of them. These are the four exercises whose payoff and signs changed. */
    test.each([
        ['Kegel Contractions', 'Pain, pressure, growing tightness, holding your breath or squeezing your buttocks and thighs. Stop if these occur.'],
        ['Pelvic Floor Endurance Hold', 'Pain, pressure, growing tightness, holding your breath or squeezing your buttocks and thighs. Stop if these occur.'],
        ['Edging \u2014 Controlled Hold', 'Carrying on at the edge. Slowing down instead of stopping. Restarting while you can still feel the urge. Going past the point where you could stop.'],
        ['Lateral Compression', 'Any sharp pain, throbbing, numbness, coldness at the tip, or a tingling/electric sensation. Release your grip immediately and do not resume the exercise.'],
    ])('%s keeps its stop signal', (title, stop) => {
        const at = html.indexOf(`title:'${title}'`);
        expect(at, title).toBeGreaterThan(-1);
        const record = html.slice(at, at + 3500);
        expect(record).toContain(`dontFeel:'${stop}'`);
    });

    test('both session flags are still false', () => {
        expect(html).toMatch(/^let EQ_SESSIONS_ENABLED=false;/m);
        expect(html).toMatch(/^let EXTRA_SESSIONS_ENABLED=false;/m);
    });
});
