import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * THE BLUEPRINT'S REVIEWS, EXACTLY AS THE OWNER SUPPLIED THEM.
 *
 * Seven men's reports on /blueprint/, published with their permission from
 * the owner's original records (the owner's brief of 17 December 2026). The
 * words are theirs, so this file holds the approved text character for
 * character: a reworded sentence, a trimmed clause or a "fixed" apostrophe
 * fails here before it can reach the page. The same goes for what sits
 * around the quotes: both disclosures, the tags, and the one button after
 * them, which goes to the existing checkout and is not a second one.
 *
 * The layout is measured in a real browser in tests/e2e/storefront.test.js;
 * the few CSS rules below are here too so a change to them fails even where
 * no browser runs.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(ROOT, 'blueprint/index.html'), 'utf8');

const ENTITIES = { '&amp;': '&', '&rsquo;': '’', '&lsquo;': '‘', '&ldquo;': '“', '&rdquo;': '”', '&middot;': '·',
    '&hellip;': '…', '&nbsp;': ' ', '&#39;': "'", '&quot;': '"' };
/** What a reader sees of some markup: no tags, no comments, entities decoded, white space collapsed. */
const text = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '')
    .replace(/&[a-z0-9#]+;/gi, (e) => ENTITIES[e] ?? e).replace(/\s+/g, ' ').trim();

const start = html.indexOf('<section id="proof">');
const proof = html.slice(start, html.indexOf('</section>', start) + '</section>'.length).replace(/<!--[\s\S]*?-->/g, '');
const figures = [...proof.matchAll(/<figure class="([^"]*)">([\s\S]*?)<\/figure>/g)].map(([, cls, body]) => {
    const caption = (body.match(/<figcaption>([\s\S]*?)<\/figcaption>/) || [, ''])[1];
    const tag = caption.match(/<span class="tag"><span class="dot" aria-hidden="true">\s*·\s*<\/span>([^<]+)<\/span>/);
    return {
        cls, caption,
        quote: text((body.match(/<blockquote>([\s\S]*?)<\/blockquote>/) || [, ''])[1]),
        name: text((caption.match(/<span class="who">([\s\S]*?)<\/span>/) || [, ''])[1]),
        tag: tag ? text(tag[1]) : null,
    };
});

/* The owner's brief, as it reads on the page. Names and tags are set in capitals by the stylesheet; the source keeps
   them in ordinary case so a screen reader says "Terry", not T-E-R-R-Y. */
const REVIEWS = [
    { name: 'TERRY H.', tag: 'COACHING + THE BLUEPRINT',
        quote: '“Thank you for saving my marriage, man. Between your coaching, the pep talks, and putting in the work on The Blueprint, I went from lasting seconds to 10 to 15 minutes without even feeling the urge to finish. Last week I gave my wife multiple orgasms for the first time in years. I finally feel like myself in the bedroom again.”' },
    { name: 'JOHN D.', tag: '6 MONTHS ON THE BLUEPRINT',
        quote: "“Six months of staying consistent with The Blueprint changed the way I show up. My erections are noticeably stronger, and my wife actually stopped mid-session to tell me how much harder I felt and how long I stayed hard. I haven't felt that kind of pride in a long time.”" },
    { name: 'BRYCE P.', tag: '3 MONTHS OF PELVIC FLOOR WORK',
        quote: '“I went from lasting 2 minutes to 10 minutes EASILY after sticking with the pelvic floor work for the last 3 months. The best part isn’t even the clock. It’s staying completely in the moment instead of panicking in my own head.”' },
    { name: 'CARLOS M.', tag: null,
        quote: '“I’ve gained both length and thickness since I started using your app, man, and my lady noticed before I even said a word! Seeing that reaction from her is honestly better than any measurement on a tape.”' },
    { name: 'MATT S.', tag: '8 MONTHS ON GIRTH ROUTINE',
        quote: '“After 8 months on the girth routine, my wife told me I felt noticeably thicker. I have more veins showing now, and honestly I feel like I’m 22 again back in college. Walking into the bedroom with zero hesitation is the biggest win.”' },
    { name: 'RICK M.', tag: '2 MONTHS OF MANUAL ROUTINES',
        quote: '“I’ve been doing your manual routines and love how easy they fit into my day. In 2 months with occasional pumping, I’ve gained nearly 1cm in length. More than the number, it just feels good knowing the work is actually paying off and showing up when it counts.”' },
    { name: 'ANDREW S.', tag: null,
        quote: '“I gained my first .5 using the length manuals. I do them in the shower and right after while the tissue is pliable, so it takes zero effort to stay consistent. Stopping the guesswork and actually seeing real progress has completely changed my confidence.”' },
];

const INTRO = 'Shared with permission, in their own words. Some men were combining manuals with other methods. These experiences are personal, not results everyone can expect.';
const DISCLAIMER = 'These are individual results. They are not an average and they are not a promise. Bodies are different, some of these men were doing other things at the same time, and no honest version of this page can tell you what yours will be.';

describe('/blueprint/ reviews: the seven reports, word for word', () => {
    test('seven reports: Terry H. featured first, then the six in the approved reading order', () => {
        expect(figures.map((f) => f.name.toUpperCase())).toEqual(REVIEWS.map((r) => r.name));
        expect(figures.map((f) => f.cls)).toEqual(['quote featured', 'quote', 'quote', 'quote', 'quote', 'quote', 'quote']);
    });

    test('every quote is the approved text, character for character', () => {
        figures.forEach((f, i) => expect(f.quote, REVIEWS[i].name).toBe(REVIEWS[i].quote));
    });

    test('each tag is exactly what the man reported; a man who reported none has no tag and no separator', () => {
        expect(figures.map((f) => f.tag && f.tag.toUpperCase())).toEqual(REVIEWS.map((r) => r.tag));
        for (const f of figures) {
            const dots = (f.caption.match(/·/g) || []).length;
            expect(dots, `${f.name}: separators`).toBe(f.tag ? 1 : 0);
            if (!f.tag) expect(f.caption).not.toMatch(/class="(tag|dot)"/);
        }
    });

    test('the details the brief singles out survive: the names, Terry\'s coaching, Rick\'s pumping, Andrew\'s bare ".5"', () => {
        expect(figures[1].name).toBe('John D.');                       // the trailing period stays
        expect(figures[0].tag).toBe('Coaching + The Blueprint');      // the coaching is disclosed where his name is
        expect(figures[5].quote).toContain('with occasional pumping');
        expect(figures[6].quote).toContain('my first .5 using');
        expect(figures[6].quote).not.toMatch(/\.5\s*(cm|mm|in\b|inch|")/i);
        expect(text(proof)).not.toMatch(/[[\]]/);                      // no "[Name]" placeholder left anywhere
    });

    test('no older version of a quote is left on the page', () => {
        const page = text(html);
        for (const old of ['easy and convenient it is', 'I have nearly gained 1cm', 'been using your app man',
            'noticed before I did!', 'I like doing them in the shower', 'while the tissue is pliable…']) {
            expect(page, old).not.toContain(old);
        }
    });

    test('both disclosures stay word for word: one before the reports, one straight after them', () => {
        const flat = text(proof);
        expect(flat).toContain(INTRO);
        expect(flat).toContain(DISCLAIMER);
        expect(flat.indexOf(INTRO)).toBeLessThan(flat.indexOf(REVIEWS[0].quote));
        expect(flat.indexOf(DISCLAIMER)).toBeGreaterThan(flat.indexOf(REVIEWS[6].quote));
        expect(proof).toContain('<span class="label go">Before you decide</span>');
        expect(proof).toContain('<h2 class="display" style="margin-top:14px">What men have shared with Coach Tee.</h2>');
    });

    test('nothing vouches for the men beyond their own words: no stars, ratings, "verified" badges or photos', () => {
        const quotes = proof.slice(proof.indexOf('<div class="quotes">'), proof.indexOf('class="proof-cta"'));
        expect(quotes).not.toMatch(/<(img|svg|picture)\b/i);
        expect(text(quotes)).not.toMatch(/[★☆]|\bverified\b|\brating\b|\b[1-5](\.\d)?\s*(\/\s*5|stars?)\b/i);
    });
});

describe('/blueprint/ reviews: the step after them', () => {
    test('straight after the disclaimer, one button to the existing offer: no second checkout', () => {
        const after = proof.slice(proof.indexOf('what yours will be.</p>') + 'what yours will be.</p>'.length);
        const block = after.match(/^\s*<div class="proof-cta">([\s\S]*?)<\/div>/);
        expect(block, 'the button block is not the next thing after the disclaimer').not.toBeNull();
        expect(text(block[1].match(/<h3>([\s\S]*?)<\/h3>/)[1])).toBe('Ready to put in the work?');
        expect(block[1]).toContain('<p>Give your training structure, build consistent habits and take a more intentional approach to your sexual performance.</p>');
        expect(block[1]).toContain('<a class="btn" href="#get">Get The Blueprint <span aria-hidden="true">·</span> $99</a>');
        expect(block[1]).toContain('<p class="purchase-assurance">One-time payment. No subscription.</p>');
        /* The route it takes is the hero's: one offer section, one checkout mount, one buy button on the page. */
        for (const id of ['get', 'checkout-mount', 'buy-onsite']) expect(html.split(`id="${id}"`).length - 1, id).toBe(1);
    });

    test('the layout rules are the brief\'s, for where no browser runs', () => {
        const css = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\s+/g, ' ');
        expect(css).toContain('.quotes{display:grid;gap:16px;');
        expect(css).toContain('@media (min-width:768px){.quotes{gap:24px;grid-template-columns:repeat(2,minmax(0,1fr))}}');
        expect(css).toContain('@media (min-width:1024px){.quotes{grid-template-columns:repeat(3,minmax(0,1fr))}}');
        expect(css).toContain('.quote.featured{grid-column:1/-1;');
        expect(css).toMatch(/\.quote figcaption\{[^}]*overflow:hidden;margin-top:auto;/);
    });
});
