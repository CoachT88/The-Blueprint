import {describe, test, expect} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

/* THE BREATH AND REVERSE KEGEL MECHANICS, AND THE BETWEEN-DRILL RESET.

   The mechanics, in one line: the pelvic floor drops on the INHALE and returns
   on its own on the way out. Nothing on the exhale is a release, so no line a
   member reads may say that it is. Three places carry the idea and all three
   have to agree: the standalone Diaphragmatic breathing card, the Reverse
   Kegel Stretch card, and the mini breath + reverse kegel reset that runs
   between drills.

   This file reads the page text. tests/e2e/between-drill-reset.test.js drives
   the real screen for the RE-LUBE gating. */

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, '..', 'app', 'index.html'), 'utf8');

function between(from, to) {
    const a = html.indexOf(from);
    const b = html.indexOf(to, a + from.length);
    expect(a, `could not find ${from}`).toBeGreaterThan(-1);
    expect(b, `could not find ${to}`).toBeGreaterThan(a);
    return html.slice(a, b);
}

/** The daily breathing record, evaluated from its literal. */
function breathingRecord() {
    const head = 'const DAILY_PELVIC_RESET=';
    const a = html.indexOf(head);
    const b = html.indexOf('\n};', a);
    expect(a).toBeGreaterThan(-1);
    return new Function('return ' + html.slice(a + head.length, b + 3))();
}

/** The Reverse Kegel Stretch record, evaluated from its literal. */
function reverseKegelRecord() {
    const s = html.indexOf("title:'Reverse Kegel Stretch'");
    const e = html.indexOf("title:'Pelvic Floor Release'", s);
    expect(s).toBeGreaterThan(-1);
    let chunk = html.slice(s, e);
    chunk = chunk.slice(0, chunk.lastIndexOf('},'));
    return new Function('return ({' + chunk + '})')();
}

const text = rec => [rec.detail, rec.feel, rec.dontFeel, rec.payoff, rec.signsOfProgress,
    ...(rec.howto || []), ...(rec.cues || []).map(c => c.text)].filter(Boolean);

/* ── The rule ──────────────────────────────────────────────────────────── */

/* A sentence that puts a drop, softening or release of the floor on the
   exhale. It needs all three: the out-breath, a pelvic word, and a release
   word. "Breathe out comfortably and let the muscles return naturally" passes,
   because return is not a release. "On each inhale, let the floor drop. On
   each exhale, let it return" passes, because the two halves are separate
   sentences. */
const OUT = /\b(exhal\w*|breathe out|breath out|breathing out|out-?breath|on the way out)\b/i;
const PELVIC = /(floor|pelvi|underneath|tension|muscles?)/i;
const RELEASE = /\b(soften\w*|releas\w*|eas(e|es|ing)|drop\w*|let go|letting go|open\w*|relax\w*)\b/i;

const sentences = s => String(s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')
    .split(/(?<=[.!?])\s+|\n|\u00b7/).map(x => x.trim()).filter(Boolean);
const releaseOnExhale = s => OUT.test(s) && PELVIC.test(s) && RELEASE.test(s);
const offenders = blob => sentences(blob).filter(releaseOnExhale);

describe('the rule can actually fail', () => {
    test.each([
        'As you breathe out, let any tension underneath your pelvis ease.',
        'The exhale lets your pelvic floor soften, so you release tension on command.',
        'A long, slow exhale cues your pelvic floor to soften.',
        'EXHALE 4s full release of the pelvic floor',
        'Perform Box Breathing (Inhale 4s, Hold 4s, Exhale 4s, Hold 4s) while allowing the pelvic floor to soften naturally.',
    ])('it flags "%s"', line => {
        expect(releaseOnExhale(line)).toBe(true);
    });

    test.each([
        'Breathe in through your nose. Let the floor underneath your pelvis settle and drop gently as you breathe in.',
        'Breathe out comfortably and let the muscles return naturally.',
        'On each inhale, let the pelvic floor drop gently.',
        'The floor comes back up on its own, so do not squeeze to help it.',
        'Breathe out for about six seconds and let your shoulders drop as it goes.',
    ])('it lets "%s" through', line => {
        expect(releaseOnExhale(line)).toBe(false);
    });
});

/* ── The two cards ─────────────────────────────────────────────────────── */

describe('no copy puts a drop or release on the exhale', () => {
    const breathing = breathingRecord();
    const kegel = reverseKegelRecord();
    const release = (() => {
        const s = html.indexOf("title:'Pelvic Floor Release'");
        const e = html.indexOf("title:'Pelvic Floor Endurance Hold'", s);
        return html.slice(s, e);
    })();

    test('Diaphragmatic breathing', () => {
        expect(offenders(text(breathing).join('\n'))).toEqual([]);
    });

    test('Reverse Kegel Stretch', () => {
        expect(offenders(text(kegel).join('\n'))).toEqual([]);
    });

    test('Pelvic Floor Release, which follows the breathing step', () => {
        expect(offenders(release)).toEqual([]);
    });

    test('the standalone pelvic line the Erection Quality routine filters on', () => {
        const line = (html.match(/const STANDALONE_PELVIC_LINE='([^']*)';/) || [])[1];
        expect(line, 'STANDALONE_PELVIC_LINE not found').toBeTruthy();
        expect(offenders(line)).toEqual([]);
        expect(line).toMatch(/as you breathe in/i);
        /* The EQ routine drops this line by exact match. If the record's own
           copy and the constant drift apart the line stops being dropped. */
        expect(breathing.howto).toContain(line);
    });

    test('the between-drill reset: its phases, its reminder and its cross-link', () => {
        const overlay = between('<div id="rest-overlay"', '<!-- Hidden elements needed by box breathing JS -->');
        const phases = between('const BOX_PHASES=[', 'let _boxPhaseIdx');
        expect(offenders(overlay)).toEqual([]);
        expect(offenders(phases)).toEqual([]);
    });

    test("the Manual's girth card, which describes the same reset", () => {
        const para = between('perform Box Breathing (Inhale 4s', 'Re-lubricate before the next round');
        expect(offenders(para)).toEqual([]);
        expect(para).toMatch(/On each inhale, give the pelvic floor a very light outward push, just enough to feel it open\./);
        expect(para).toMatch(/On each exhale, let it return on its own\./);
    });

    test('the wording that said otherwise is gone from the page', () => {
        for (const stale of [
            'As you breathe out, let any tension underneath your pelvis ease',
            'the exhale lets your pelvic floor soften',
            'A long, slow exhale cues your pelvic floor to soften',
            'Smoother release on the exhale',
            'Your exhale gets longer and smoother',
            'release breath \u2014 relax',
            'while allowing the pelvic floor to soften naturally',
            'Breathe &amp; Reverse Kegel. Re-lube.',
            /* the passive cue this follow-up replaced with an explicit one */
            'drop gently',
            'settle and drop',
            'soften and drop',
            'let the floor open and drop',
            'Let your pelvic floor drop as you breathe in',
            'let any tension underneath your pelvis ease, like letting gas pass without effort',
            'Let go; do not push anything out',
            'do not push anything out',
            'Use that letting-go feeling to',
        ]) expect(html.toLowerCase(), stale).not.toContain(stale.toLowerCase());
        expect(html).not.toMatch(/EXHALE 4s<\/strong> \u2014 full release/);
    });
});

describe('the inhale carries an explicit motor cue, floor only, with its guardrails', () => {
    const breathing = breathingRecord();
    const kegel = reverseKegelRecord();
    const guide = fs.readFileSync(path.join(here, '..', 'src', 'sessionGuide.js'), 'utf8');
    const spoken = title => (guide.match(new RegExp("'" + title + "':'([^']*)'")) || [])[1];

    /* The cue: on the inhale, a very light outward push with the same muscle
       you use to pass pee or gas, just enough to feel it open. It is the pelvic
       floor only. "Bearing down" is on the banned list in exerciseCopy.test.js
       (a Valsalva cue), so the guardrail is written as no straining, no
       forcing, no pushing down. */
    const CUE = /very light outward push/i;
    const GUARD = /no straining/i;

    test('Reverse Kegel Stretch gives the cue in its detail, its step and its timed cue, each with a guardrail', () => {
        const step = kegel.howto.find(h => /^On the same inhale/.test(h));
        const cue = kegel.cues.find(x => /very light outward push/.test(x.text));
        expect(step, 'the inhale step was not found').toBeTruthy();
        expect(cue, 'the timed cue was not found').toBeTruthy();
        for (const line of [kegel.detail, step, cue.text]) {
            expect(line).toMatch(CUE);
            expect(line).toMatch(/same muscle you use to pass pee or gas|muscle you use to pass pee or gas/i);
            expect(line).toMatch(/just enough to feel it open|Just enough to feel it open/);
            expect(line).toMatch(GUARD);
        }
        expect(step).toMatch(/pelvic floor only/i);
        expect(step).toMatch(/belly soft/i);
        expect(step).toMatch(/no straining, forcing or pushing down/i);
        expect(step).toMatch(/do not squeeze your abs/i);
        expect(cue.text).toMatch(/^As you breathe in/);
        expect(kegel.feel).toMatch(/as you breathe in/i);
        expect(kegel.payoff).toMatch(/on the inhale/i);
        expect(kegel.payoff).toMatch(CUE);
        expect(kegel.signsOfProgress).toMatch(/inhale/i);
        expect(kegel.howto.find(h => /^Breathe out/.test(h))).toMatch(/return naturally/i);
    });

    test('Diaphragmatic breathing gives the same cue in its detail, its pelvic line and one timed cue', () => {
        const line = breathing.howto.find(h => /^As you breathe in, give your pelvic floor/.test(h));
        const cue = breathing.cues.find(x => /very light outward push/.test(x.text));
        expect(line, 'the pelvic line was not found').toBeTruthy();
        expect(cue, 'the timed cue was not found').toBeTruthy();
        for (const l of [breathing.detail, line, cue.text]) {
            expect(l).toMatch(CUE);
            expect(l).toMatch(GUARD);
        }
        expect(line).toMatch(/just enough to feel it open/);
        expect(line).toMatch(/no straining, forcing or pushing down/i);
        expect(line).toMatch(/belly soft/i);
        expect(breathing.feel).toMatch(/as you breathe in/i);
        const outStep = breathing.howto.find(h => /^Breathe out for about six seconds/.test(h));
        expect(outStep).toMatch(/comes back up on its own/i);
        expect(outStep).toMatch(/do not squeeze/i);
    });

    test('the between-drill reset says it on the screen: the phase label, the reminder and the Manual', () => {
        const overlay = between('<div id="rest-overlay"', '<!-- Hidden elements needed by box breathing JS -->');
        expect(overlay).toMatch(/INHALE 4s<\/strong> belly widens, light push out with the muscle you use to pass pee or gas, no straining/);
        expect(overlay).toMatch(/>light pelvic floor push out</);
        expect(between('const BOX_PHASES=[', 'let _boxPhaseIdx')).toMatch(/\{label:'INHALE', sub:'light pelvic floor push out'/);
        /* the owner's three labels: INHALE + light pelvic floor push out, HOLD, EXHALE + relax */
        const labels = [...between('const BOX_PHASES=[', 'let _boxPhaseIdx').matchAll(/\{label:'([A-Z]+)',\s+sub:'([^']*)'/g)].map(m => [m[1], m[2]]);
        expect(labels).toEqual([
            ['INHALE', 'light pelvic floor push out'],
            ['HOLD', '\\u00a0'],
            ['EXHALE', 'relax'],
            ['HOLD', '\\u00a0'],
        ]);
        /* the muscle is named once on the screen, in the reminder box, not again in a label */
        expect(overlay.match(/pee or gas/gi) || []).toHaveLength(1);
        expect(between('const BOX_PHASES=[', 'let _boxPhaseIdx')).not.toMatch(/pee or gas/i);
        expect(between('perform Box Breathing (Inhale 4s', 'Re-lubricate before the next round')).toMatch(CUE);
        /* On the rest screen the member is counting breaths, so the label and the reminder name the muscle
           and say what to do. "Feel it open" and "open the floor" were too vague to act on mid-breath. */
        expect(overlay).not.toMatch(/feel it open|to open the floor/i);
        expect(overlay).toMatch(/EXHALE 4s<\/strong> slow breath out, the floor returns on its own/);
    });

    test('the spoken guide says the same cue aloud, and no longer says not to push', () => {
        for (const title of ['Diaphragmatic breathing', 'Reverse Kegel Stretch']) {
            const line = spoken(title);
            expect(line, title).toBeTruthy();
            expect(line, title).toMatch(CUE);
            expect(line, title).toMatch(/as you breathe in/i);
            expect(line, title).toMatch(GUARD);
            expect(line, title).not.toMatch(/do not push anything out/i);
            expect(line, title).not.toMatch(/[\u2013\u2014]/);
        }
        expect(spoken('Reverse Kegel Stretch')).toMatch(/belly soft/i);
    });

    test("the Manual's Reverse Kegel card gives the same cue and no longer says no pushing", () => {
        const card = (html.match(/Reverse Kegel Stretch<\/strong> \u2014 The opposite of the kegel\.([^<]*)</) || [])[1];
        expect(card, 'the Manual card was not found').toBeTruthy();
        expect(card).toMatch(/As you breathe in, give a very light outward push/);
        expect(card).toMatch(/just enough to feel them open/);
        expect(card).toMatch(/No straining or forcing\./);
        expect(card).not.toMatch(/No pushing/i);
        expect(card).not.toMatch(/[\u2013\u2014]/);
    });

    test('no cue says to bear down or to push the abs or the breath, and the passive wording is gone', () => {
        const cueText = [
            ...text(kegel), ...text(breathing),
            spoken('Diaphragmatic breathing'), spoken('Reverse Kegel Stretch'),
        ].join('\n');
        expect(cueText).not.toMatch(/bear(ing)? down/i);
        expect(cueText).not.toMatch(/drop gently|settle and drop|soften and drop|letting-go feeling to/i);
        /* every sentence that tells the member to push says outward and light */
        for (const s of sentences(cueText).filter(x => /\bpush(es|ed)?\b/i.test(x) && !/\b(no|not|never)\b[^.]*\bpush/i.test(x))) {
            expect(s, s).toMatch(/very light outward push/i);
        }
    });

    test('neither payoff nor signs of progress says anything about the exhale', () => {
        for (const rec of [breathing, kegel]) {
            expect(rec.payoff).not.toMatch(/exhal|breath out|breathe out/i);
            expect(rec.signsOfProgress).not.toMatch(/exhal|breath out|breathe out/i);
        }
    });
});

describe('both cards are complete: payoff, signs, how it should feel, what you should not feel, how to do it', () => {
    test.each([
        ['Diaphragmatic breathing', breathingRecord()],
        ['Reverse Kegel Stretch', reverseKegelRecord()],
    ])('%s', (_name, rec) => {
        for (const k of ['payoff', 'signsOfProgress', 'feel', 'dontFeel']) {
            expect(typeof rec[k], k).toBe('string');
            expect(rec[k].trim().length, k).toBeGreaterThan(20);
        }
        expect(Array.isArray(rec.howto)).toBe(true);
        expect(rec.howto.length).toBeGreaterThanOrEqual(5);
        expect(rec.howto.every(h => typeof h === 'string' && h.trim().length > 20)).toBe(true);
    });

    test('Diaphragmatic breathing describes the gentle gas or pressure release, and says no straining', () => {
        const { feel } = breathingRecord();
        expect(feel).toMatch(/gas/i);
        expect(feel).toMatch(/pressure/i);
        expect(feel).toMatch(/no straining/i);
    });

    test('the stop signals were not touched by this change', () => {
        /* dontFeel is the stop signal at the point of action. These are the
           lines as they stood before the breath copy was corrected. */
        expect(breathingRecord().dontFeel).toBe('Pain, pressure, pushing down or a forced contraction.');
        expect(reverseKegelRecord().dontFeel)
            .toBe('Pushing or straining, a hard belly, breath-holding, pain or pressure. Stop rather than trying harder.');
    });
});

/* ── Standalone card and between-drill reset: separate, and cross-linked ─ */

describe('the between-drill reset is labelled as a reset, and the cards name it back', () => {
    const overlay = between('<div id="rest-overlay"', '<!-- Hidden elements needed by box breathing JS -->');
    const plain = overlay.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

    test('it is labelled Between-drill reset, not just Active Rest', () => {
        expect(plain).toMatch(/Between-drill reset/);
        expect(overlay).toMatch(/whitespace-nowrap">Between-drill reset/);
        expect(plain).not.toMatch(/Active Rest/);
    });

    test('its heading names the mini breath and the reverse kegel, and RE-LUBE sits in its own hidden span', () => {
        expect(overlay).toMatch(/<p id="rest-instruction"[^>]*>Mini breath \+ reverse kegel\.<span id="rest-relube" class="hidden"[^>]*> Re-lube\.<\/span><\/p>/);
    });

    test('it carries no "Full versions" footer: the screen is for keeping up with the breath', () => {
        expect(overlay).not.toMatch(/rest-crosslink|Full versions/i);
    });

    test('the cards point back at the reset by the same name', () => {
        expect(breathingRecord().payoff).toMatch(/between-drill reset/);
        expect(reverseKegelRecord().payoff).toMatch(/between-drill reset/);
        expect(reverseKegelRecord().signsOfProgress).toMatch(/between-drill resets/);
    });

    test('the reset is one screen: there is no second half-finished card for it', () => {
        expect(html.split('id="rest-instruction"').length - 1).toBe(1);
        expect(html.split("title:'Mini breath").length - 1).toBe(0);
        expect(html.split("title:'Diaphragmatic breathing'").length - 1).toBe(1);
        expect(html.split("title:'Reverse Kegel Stretch'").length - 1).toBe(1);
    });
});

/* ── Which records use lube ────────────────────────────────────────────── */

describe('RE-LUBE is driven by a flag on the records that use lube', () => {
    test('exactly Wet Jelq, Uli and Edging carry usesLube', () => {
        const routines = between('const ROUTINES={', '// SUPABASE + PERSISTED STATE');
        const blocks = routines.split(/(?=title:\s*')/).slice(1);
        const flagged = blocks.filter(b => /\n\s+usesLube:true,/.test(b.split(/\n\s+howto:\[/)[0] || ''))
            .map(b => (b.match(/^title:\s*'([^']+)'/) || [])[1]);
        expect(flagged).toEqual(['Wet Jelq', 'Uli \u2014 Manual Clamp', 'Edging \u2014 Controlled Hold']);
        /* Counted as a record line, so the comment that explains the flag is not mistaken for a fourth. */
        expect((html.match(/\n\s+usesLube:true,/g) || []).length).toBe(3);
    });

    test('the rest screen asks the routine, not the step, so a saved step still answers', () => {
        const fn = between('function restShowsRelube(ex){', 'function startRest(){');
        expect(fn).toMatch(/ROUTINES\[session\.routineType\]/);
        expect(fn).toMatch(/ex\.isRecovery/);
        expect(fn).toMatch(/s\.usesLube===true/);
    });

    test('both rests paint it: between sets and between girth rounds', () => {
        expect(between('function startRest(){', 'function skipRest(){')).toContain('paintRestRelube(getCurEx());');
        expect(between('function startGirthRoundRest(){', '// DASHBOARD')).toContain('paintRestRelube(getCurEx());');
    });
});

/* ── The edited lines carry no dash ────────────────────────────────────── */

describe('the lines this change wrote or edited have no em or en dash', () => {
    const breathing = breathingRecord();
    const kegel = reverseKegelRecord();
    const warm = between('const WARMUP_TIPS=[', '/* PAYOFF AND SIGNS OF PROGRESS FOR THE HABITS');
    const lines = {
        'breathing detail': breathing.detail,
        'breathing feel': breathing.feel,
        'breathing payoff': breathing.payoff,
        'breathing signs': breathing.signsOfProgress,
        'breathing howto (in)': breathing.howto[2],
        'breathing howto (out)': breathing.howto[3],
        'breathing howto (pelvic line)': breathing.howto[5],
        'breathing cue (in)': breathing.cues[1].text,
        'reverse kegel detail': kegel.detail,
        'reverse kegel howto': kegel.howto[3],
        'reverse kegel feel': kegel.feel,
        'reverse kegel payoff': kegel.payoff,
        'reverse kegel signs': kegel.signsOfProgress,
        'reverse kegel cue (in)': kegel.cues[1].text,
        'overlay heading': (html.match(/<p id="rest-instruction"[^>]*>([\s\S]*?)<\/p>/) || [])[1],
        'overlay reminder': between('<!-- Protocol reminder -->', '<!-- Hidden elements'),
        'box inhale phase': (html.match(/\{label:'INHALE', sub:'([^']*)'/) || [])[1],
        'box exhale phase': (html.match(/\{label:'EXHALE', sub:'([^']*)'/) || [])[1],
        'spoken breathing': (fs.readFileSync(path.join(here, '..', 'src', 'sessionGuide.js'), 'utf8').match(/'Diaphragmatic breathing':'([^']*)'/) || [])[1],
        'spoken reverse kegel': (fs.readFileSync(path.join(here, '..', 'src', 'sessionGuide.js'), 'utf8').match(/'Reverse Kegel Stretch':'([^']*)'/) || [])[1],
        'manual box breathing': between('perform Box Breathing (Inhale 4s', 'Re-lubricate before the next round'),
        'warm-up slides': warm.replace(/^[^\n]*\n/, ''),
    };

    test.each(Object.entries(lines))('%s', (_name, line) => {
        expect(line, 'line not found').toBeTruthy();
        expect(line).not.toMatch(/[\u2013\u2014]/);
    });
});

/* ── C12 and C11 ───────────────────────────────────────────────────────── */

describe('C12: the warm-up slides make no claim they cannot back', () => {
    const warm = between('const WARMUP_TIPS=[', '/* PAYOFF AND SIGNS OF PROGRESS FOR THE HABITS');

    test.each([
        'most effective warmup available',
        'than any hot towel or wrap ever can',
        'The Gold Standard',
        'Cold Tissue Tears',
        'Steam Penetrates',
        'Why Steam Wins',
        'Timing Science',
        'Long-Term Returns',
        'Working cold is where avoidable strains come from',
        'superficial vessels',
        'warming deep tissue',
    ])('"%s" is gone', phrase => {
        expect(warm).not.toContain(phrase);
    });

    test('there are still seven slides, and the first one says what the protocol uses', () => {
        expect(warm.split("{icon:'").length - 1).toBe(7);
        expect(warm).toMatch(/Ten minutes under warm water is the warm-up this protocol uses\./);
        expect(warm).toMatch(/title:'Warm Up Before You Load'/);
    });

    test('no slide uses a superlative or a comparison it has no source for', () => {
        expect(warm).not.toMatch(/\b(most effective|the best|ever can|gold standard|nothing else)\b/i);
    });
});

describe('C11: the sleep cues are practical markers a member can simply notice', () => {
    test('rested, then steady soreness and energy, then ready for the next session; no erection outcome is offered as a sign', () => {
        const signs = (html.match(/\{id:'sleep'[\s\S]*?signsOfProgress:"([^"]*)"/) || [])[1];
        expect(signs, 'sleep record not found').toBeTruthy();
        expect(signs.indexOf('rested')).toBeGreaterThan(-1);
        expect(signs.indexOf('soreness and energy')).toBeGreaterThan(signs.indexOf('rested'));
        expect(signs.indexOf('ready for the next one')).toBeGreaterThan(signs.indexOf('soreness and energy'));
        expect(signs).not.toMatch(/morning wood|erection/i);
        expect(signs.length).toBeLessThanOrEqual(200);
    });
});

/* ── The flags ─────────────────────────────────────────────────────────── */

describe('the two session flags stay off', () => {
    test('both are false in the page', () => {
        expect(html).toMatch(/^let EQ_SESSIONS_ENABLED=false;/m);
        expect(html).toMatch(/^let EXTRA_SESSIONS_ENABLED=false;/m);
    });
});
