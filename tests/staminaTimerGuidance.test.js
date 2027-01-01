import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideSetup } from '../src/sessionGuide.js';

/* THE TIMER ON THE STAMINA EXERCISE, EXPLAINED BEFORE THE MEMBER BEGINS.
   A member asked whether to start the one-minute timer when the urge is close
   and stop it when he is ready to resume. The timer does neither: it counts the
   whole set down, and the member never touches it at the urge. Only the words
   the member sees before pressing START change. The timer, the sets, the
   durations and the progression are not touched, and this file proves the
   claims the words make against the code that makes them true. */
const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, '..', 'app', 'index.html'), 'utf8');
const guideSrc = fs.readFileSync(path.join(here, '..', 'src', 'sessionGuide.js'), 'utf8');
const TITLE = 'Edging \u2014 Controlled Hold';
const text = guideSetup({ title: TITLE });
const FALLBACK = guideSetup({ title: 'an exercise with no setup line' });

describe('the setup line the member reads before starting the edging set', () => {
    test('it is its own line, not the generic fallback', () => {
        expect(FALLBACK).toMatch(/^Review the technique below/);
        expect(text).not.toBe(FALLBACK);
    });
    test('it is keyed to the exercise the stamina routine opens with', () => {
        const routine = html.slice(html.indexOf('    stamina:['));
        expect(routine.match(/title:'([^']+)'/)[1]).toBe(TITLE);
    });
    test('it tells the member when to start the timer and that it keeps running', () => {
        expect(text).toContain('Start the timer when you begin the set');
        expect(text).toContain('leave it running until the set ends');
    });
    test('it says what to do at the urge: stop stroking, hand off, let it settle, start again', () => {
        expect(text).toContain('When you feel the urge to finish building, stop stroking');
        expect(text).toContain('take your hand off completely');
        expect(text).toContain('let the urge settle fully before you stroke again');
    });
    test('the stop is about the hand, never the timer: nothing tells the member to stop or pause the timer', () => {
        expect(text).not.toMatch(/(stop|pause|halt|freeze)\b[^.]{0,30}\btimer/i);
        expect(text).not.toMatch(/\btimer\b[^.]{0,30}\b(stop|pause|halt|freeze)/i);
        expect(text).not.toMatch(/\bpause\b/i);
        expect([...text.matchAll(/\bstop\w*/gi)].map(m => m[0].toLowerCase()).sort()).toEqual(['stop', 'stopping']);
    });
    test('it states the purpose in the member\u2019s terms, and the exercise is not a test of going without stopping', () => {
        expect(text).toContain('The goal is to practise recognising and managing your arousal');
        expect(text).toContain('not to go the whole set without stopping');
    });
    test('it is true for every set length: it names no number, minute or second', () => {
        expect(text).not.toMatch(/\d/);
        expect(text).not.toMatch(/\b(minute|minutes|second|seconds|min|sec)\b/i);
    });
    test('it follows the claim standards: no dash, no promised outcome, no figure, no unsupported mechanism', () => {
        expect(text).not.toMatch(/[\u2012\u2013\u2014\u2015]|--/);
        expect(text).not.toMatch(/\b(guarantee|proven|cure|fix|eliminate|permanent|will last|last longer|never|always)\b/i);
        expect(text).not.toMatch(/\b(train|trains|training|build|builds|strengthen|rewire|retrain)s?\b[^.]*\b(control|stamina|nerve|brain)\b/i);
    });
    test('it uses the same spelling as the exercise beside it', () => {
        expect(text).toMatch(/practise/);
        expect(text).toMatch(/recognising/);
        expect(text).not.toMatch(/practice recogniz|recognizing/);
    });
    test('it stays short enough to read before pressing start on a phone', () => {
        expect(text.length).toBeLessThanOrEqual(340);
        expect(text).not.toMatch(/\bstart again\b/);            // "start again" next to "start the timer" reads as restarting the timer; the hand is what starts again
        expect(text.split(/(?<=\.) /)).toHaveLength(3);
    });
    test('it agrees with the exercise\u2019s own steps, which are untouched', () => {
        const ex = html.slice(html.indexOf(`title:'${TITLE}'`), html.indexOf("title:'Lateral Compression'"));
        expect(ex).toContain("'As you feel the urge to finish building, STOP. Take your hand off completely. Do not slow down, and do not keep going gently.'");
        expect(ex).toContain("'Wait with no stimulation at all until the urge has fully gone. Not eased off. Gone.'");
        expect(ex).toContain("'Start again with slow strokes, and repeat the cycle for the full set.'");
        expect(ex).toContain('sets:3, duration:120');
        expect(ex).toContain('Take your hand off completely');          // the same words, the same instruction
        expect(text).toContain('take your hand off completely');
        expect(ex).toContain('fully gone');                              // "fully" is carried into the line above
        expect(text).toContain('settle fully');
    });
});

describe('the claims the words make are true of the code', () => {
    test('one timer counts the whole set down from the set\u2019s own duration, and ends the set at zero', () => {
        const start = html.slice(html.indexOf('function startSet(){'), html.indexOf('function pauseResumeSet(){'));
        expect((start.match(/session\.timer=createTimer\(/g) || [])).toHaveLength(1);
        expect(start).toContain('session.timer=createTimer(ex.duration,rem=>{');
        expect(start).toContain('},()=>onSetDone());');
        expect(start).toContain('session.timer.start()');
    });
    test('the only thing that can pause it is the member\u2019s own Pause button', () => {
        const pauses = [...html.matchAll(/session\.timer\.pause\(\)/g)];
        expect(pauses).toHaveLength(1);
        expect(html.indexOf('function pauseResumeSet(){')).toBeLessThan(pauses[0].index);
        expect(html).toContain("document.getElementById('ex-pause-btn').addEventListener('click',pauseResumeSet)");
    });
    test('nothing listens for the urge: the tick that runs every second only updates the display and the cue', () => {
        const tick = html.slice(html.indexOf('session.timer=createTimer(ex.duration,rem=>{'), html.indexOf('},()=>onSetDone());'));
        expect(tick.length).toBeGreaterThan(200);
        expect(tick).not.toMatch(/\.pause\(|\.resume\(|\.cancel\(|\.start\(/);
        expect(tick).toContain('timerEl.innerText=fmtDuration(rem)');
    });
    test('the set length really does vary by tier, so the words must not name one', () => {
        const d = Object.fromEntries([...html.matchAll(/\{id:'(\w+)',\s+label:'\w+',\s+durationMult:([\d.]+),\s+setsOffset:\s*([+-]?\d+)/g)].map(m => [m[1], [Number(m[2]), Number(m[3])]]));
        expect(d).toEqual({ beginner: [0.5, -1], intermediate: [1, 0], advanced: [1.5, 1], elite: [2, 2] });
        expect(Object.values(d).map(([mult]) => 120 * mult)).toEqual([60, 120, 180, 240]);
    });
});

describe('what the set shows once it is running, for every set length', () => {
    /* The same selection the screen makes: startSet() shows the first cue, then every one-second tick shows the cue with the
       smallest time that is still >= the seconds remaining (and keeps the last one when none qualifies). Cue times are seconds
       REMAINING, so a 60 second set begins at the 60 second cue and never reaches the two before it. */
    const routine = html.slice(html.indexOf('    stamina:['));
    const block = routine.slice(routine.indexOf('cues:['), routine.indexOf(']', routine.indexOf('cues:[')));
    const cues = [...block.matchAll(/\{time:(\d+),\s*text:'([^']*)'\}/g)].map(m => ({ time: Number(m[1]), text: m[2] }));
    const shown = (dur) => {
        const asc = [...cues].sort((a, b) => a.time - b.time), desc = [...cues].sort((a, b) => b.time - a.time);
        let now = (desc.find(c => c.time >= dur) || desc[0]).text, out = [];
        for (let rem = dur; rem >= 0; rem--) { const c = asc.find(x => x.time >= rem); if (c) now = c.text; out.push(now); }
        return out;
    };
    test('the five cues are all still there, at the times they always were', () => {
        expect(cues.map(c => c.time)).toEqual([120, 90, 60, 30, 5]);
        expect(cues[0].text).toBe('Slow strokes, 2 to 3 seconds per pass.');
        expect(cues[1].text).toBe('Urge building? Hand off completely. Not slower. Off.');
        expect(cues[3].text).toBe('Notice how early you can catch it. That is the skill.');
        expect(cues[4].text).toBe('Stop. Let it settle fully before the next set.');
    });
    test('the cue that a Beginner set opens on is a whole instruction: stroke, hand off at the urge, wait, stroke again', () => {
        const first = shown(60)[0];
        expect(first).toBe(cues[2].text);
        expect(first).toContain('Stroke slowly.');
        expect(first).toContain('hand off completely');
        expect(first).toContain('wait until it has gone');
        expect(first).toContain('then stroke again');
        expect(first).not.toMatch(/start again/i);
    });
    test('no set, at any moment, is told to restart something without being told what to stroke or when', () => {
        for (const dur of [36, 60, 72, 120, 180, 240]) for (const line of new Set(shown(dur))) expect(line, `${dur}s`).not.toMatch(/\bstart again\b/i);
    });
    test('longer sets still walk through the cues in order, as before', () => {
        const order = (d) => [...new Set(shown(d))];
        expect(order(120)).toEqual(cues.map(c => c.text));
        expect(order(60)).toEqual([cues[2].text, cues[3].text, cues[4].text]);
        expect(order(240)[0]).toBe(cues[0].text);
    });
    test('the new cue follows the same copy rules as its neighbours: no dash, short, no figure', () => {
        expect(cues[2].text).not.toMatch(/[\u2012\u2013\u2014\u2015]|--|\d/);
        expect(cues[2].text.length).toBeLessThanOrEqual(110);
    });
});

describe('the guidance module stays presentation only', () => {
    test('it still promises not to start, advance or change a timer, and nothing in it touches one', () => {
        expect(guideSrc).toContain('Guidance never starts, advances, or changes a timer.');
        const fnSrc = guideSrc.slice(guideSrc.indexOf('export function guideSetup')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:[^'\\]|\\.)*'/g, "''");   // code only: comments and the words themselves removed
        expect(fnSrc).not.toMatch(/createTimer|session\.|timer|\.pause\(|\.resume\(|\.cancel\(|setInterval|setTimeout|requestAnimationFrame|document\./);
        expect(fnSrc.trim().endsWith('}')).toBe(true);
    });
    test('every other exercise keeps the line it had', () => {
        expect(guideSetup({ title: 'Lateral Compression' })).toBe(FALLBACK);
        expect(guideSetup({ title: 'Wet Jelq' })).toBe(FALLBACK);
        expect(guideSetup({ title: 'Diaphragmatic breathing' })).toMatch(/^Settle into a comfortable position\. Breathe gently into your lower ribs/);
    });
});
