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
        expect(para).toMatch(/On each inhale, let the pelvic floor drop gently\./);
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
        ]) expect(html, stale).not.toContain(stale);
        expect(html).not.toMatch(/EXHALE 4s<\/strong> \u2014 full release/);
    });
});

describe('the inhale is where the drop is said to happen', () => {
    const breathing = breathingRecord();
    const kegel = reverseKegelRecord();

    test('Diaphragmatic breathing says the floor settles and drops as you breathe in', () => {
        expect(breathing.detail).toMatch(/drop gently as you breathe in/i);
        expect(breathing.feel).toMatch(/as you breathe in/i);
        const inhaleStep = breathing.howto.find(h => /^Breathe in through your nose/.test(h));
        expect(inhaleStep).toMatch(/settle and drop gently as you breathe in/i);
        const outStep = breathing.howto.find(h => /^Breathe out for about six seconds/.test(h));
        expect(outStep).toMatch(/comes back up on its own/i);
        expect(outStep).toMatch(/do not squeeze/i);
    });

    test('Reverse Kegel Stretch ties the letting-go to the inhale and the exhale to the return', () => {
        expect(kegel.detail).toMatch(/inhale/i);
        expect(kegel.feel).toMatch(/as you breathe in/i);
        expect(kegel.howto.find(h => /letting-go feeling/.test(h))).toMatch(/^On the same inhale/);
        expect(kegel.howto.find(h => /^Breathe out/.test(h))).toMatch(/return naturally/i);
        expect(kegel.cues.find(c => /pee start/.test(c.text)).text).toMatch(/^As you breathe in/);
        expect(kegel.payoff).toMatch(/as you breathe in/i);
        expect(kegel.signsOfProgress).toMatch(/inhale/i);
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

describe('the between-drill reset is labelled as a reset and linked to the two cards', () => {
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

    test('it points at the full versions, by their card names', () => {
        const link = (overlay.match(/<p id="rest-crosslink"[^>]*>([^<]*)<\/p>/) || [])[1];
        expect(link, 'rest-crosslink not found').toBeTruthy();
        expect(link).toMatch(/Diaphragmatic breathing/);
        expect(link).toMatch(/Reverse Kegel Stretch/);
        expect(link).toMatch(/^Full versions:/);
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
        'box exhale phase': (html.match(/\{label:'EXHALE', sub:'([^']*)'/) || [])[1],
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

describe('C11: the sleep cues lead with practical markers', () => {
    test('rested and steady soreness and energy come before morning wood, and morning wood is not alone', () => {
        const signs = (html.match(/\{id:'sleep'[\s\S]*?signsOfProgress:"([^"]*)"/) || [])[1];
        expect(signs, 'sleep record not found').toBeTruthy();
        expect(signs.indexOf('rested')).toBeGreaterThan(-1);
        expect(signs.indexOf('soreness and energy')).toBeGreaterThan(signs.indexOf('rested'));
        expect(signs.indexOf('morning wood')).toBeGreaterThan(signs.indexOf('soreness and energy'));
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
