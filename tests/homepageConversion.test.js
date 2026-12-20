import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';

const home = readFileSync('blueprint/index.html','utf8');
const section = id => {
  const start=home.indexOf(id==='top'?'<section class="hero" id="top">':`<section id="${id}">`);
  if (start<0) throw new Error(`No #${id} section`);
  return home.slice(start,home.indexOf('</section>',start)+10);
};

describe('Homepage: clear value, fewer decisions, truthful offer',()=>{
  test('hero identifies the buyer problem, the app payoff and two paths: buy, or see what is inside',()=>{
    const hero=section('top');
    expect(hero).toContain('Stop guessing how to get harder and last longer.');
    expect(hero).toContain('premature ejaculation, weak erections, losing your erection during sex');
    expect(hero).toContain('The Blueprint gives you a structured training system.');
    expect(hero).toContain('follow guided routines');
    expect(hero).toContain('length and girth');
    expect(hero).toContain('track what changes');
    expect(hero).toContain('<a class="btn" href="#get">Get The Blueprint, $99</a>');
    expect(hero).toContain('<a class="btn ghost" href="/whats-inside/">Show me the system</a>');
    expect(hero).toContain('$99 once &middot; No subscription &middot; Future app updates included');
    expect((hero.match(/class="btn(?: ghost)?"/g)||[])).toHaveLength(2);
    expect(hero).not.toContain('/assessment/');
    expect(hero).toContain('href="/whats-inside/"');
  });
  test('there is no goal picker: the page is a product page, not a menu of free paths',()=>{
    expect(home).not.toContain('<section id="why">');
    expect(home).not.toContain('class="card goal"');
    expect(home).not.toContain('<ul class="thoughts">');
  });
  test('method is expressed as three visible steps, with deeper info optional',()=>{
    const how=section('how');
    expect((how.match(/class="card plan-step"/g)||[])).toHaveLength(3);
    expect(how).toContain('Start with your goal.');
    expect(how).toContain('Know your next move.');
    expect(how).toContain('See what changes.');
    expect(how).toContain('aria-label="Your Blueprint in three steps"');
    expect(how).toContain('<details class="more">');
    expect(how).toContain('Length training');
    expect(how).toContain('Pelvic floor control');
    expect(how).toMatch(/Progress and responses vary/i);
  });
  test('the training areas say what each one is for, and the six areas are all there',()=>{
    const how=section('how');
    for(const line of [
      'Daily habits aimed at harder, more reliable erections: sleep, movement, hydration.',
      'For lasting longer and staying hard: when to contract, and how to release.',
      'Structured edging, so control over when you finish is something you practice.',
      'Length training (optional).','Girth training (optional).',
      "See what's changing over months: erection quality, sessions, measurements.",
      'Daily habits for erection quality',
      'Stop letting ejaculation happen to you. Start practicing control over when it happens.',
    ]) expect(how,line).toContain(line);
  });
  test('the questions buyers arrive with are answered after the proof and before the price, closed by default, with no button',()=>{
    const q=section('questions');
    expect(home.indexOf('<section id="proof">')).toBeLessThan(home.indexOf('<section id="questions">'));
    expect(home.indexOf('<section id="questions">')).toBeLessThan(home.indexOf('<section id="get">'));
    const asked=[...q.matchAll(/<summary>([^<]+)<\/summary>/g)].map(m=>m[1].replace(/&#39;/g,"'"));
    expect(asked).toEqual([
      "What if I've already tried pelvic floor exercises?",
      "What if I've struggled with premature ejaculation for years?",
      'What if I have weak or inconsistent erections, or erectile dysfunction?',
      'How do I know what to train?',
      'Is this just another collection of exercises?',
      'What makes this different from free information online?',
      'Do I need Bedroom Athlete first?',
      'What exactly am I getting for $99?',
    ]);
    expect(q).not.toMatch(/<details[^>]* open/);
    expect(q).not.toMatch(/class="btn/);
    /* The screener steers; it never diagnoses. A doctor is named only where a symptom is. */
    expect(q).toContain("It flags tension; it doesn't diagnose anything.");
    expect(q.split('see a doctor').length-1+q.split('start with a doctor').length-1).toBe(2);
  });
  test('the title, description and link preview use the buyer\'s words',()=>{
    expect(home).toContain('<title>The Blueprint: Training App to Last Longer and Get Harder</title>');
    expect(home).toContain('<meta name="description" content="Stop piecing together random routines. A structured training app for lasting longer, harder erections and optional length and girth goals. $99 once.">');
    expect(home).toContain('<meta property="og:title" content="Stop guessing how to get harder and last longer | The Blueprint">');
  });
  test('proof is related to this offer, not a different app',()=>{
    const proof=section('proof');
    expect(proof).toContain('What men have shared with Coach Tee.');
    expect(proof).not.toContain('Lazy GymRat');
    // Seven reports, one featured; their exact words are held in tests/blueprintReviews.test.js.
    expect((proof.match(/<figure class="quote(?: featured)?">/g)||[])).toHaveLength(7);
    expect((proof.match(/<figure class="quote featured">/g)||[])).toHaveLength(1);
    expect(proof).toContain('These are individual');
  });
  test('genuine owner images and the real checkout still have the same route',()=>{
    const look=section('look');
    const offer=section('get');
    expect(look).toContain('img/app-today-2026.jpg');
    expect(look).toContain('img/app-guided-practice-2026.jpg');
    expect(offer).toContain('id="buy-onsite"');
    expect(offer).toContain('$99');
    expect(home).toContain('id="get"');
  });
});
