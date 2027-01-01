import { describe, test, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { sitemap, storePages } from '../tools/sync-site-nav.mjs';
import {
    buildAll, bundleOf, renderStorefront, teamCheckoutScript, headerHtml, reviewsHtml, reviewMailto, validateReviews, forwarderBlock, trainingCampHtml, trainingCampDetailHtml, ACCESS_NOTE, AGGREGATE_MIN, TOKENS,
} from '../tools/build-storefront.mjs';

/**
 * THE STOREFRONT.
 *
 * / is Coach Tee's storefront and, while the Complete Coaching Team is off, sells exactly two products: Bedroom Athlete, the mindset (an interactive book on its own
 * site, free to start reading, $29 for full access) and The Blueprint, the training (an app sold on /blueprint/, $99 once).
 * Both pages share one design system: one dark palette, a red accent for Bedroom Athlete, a blue one for The Blueprint,
 * Barlow and Barlow Condensed served from this site.
 *
 * The assessment, goal cards, Daily Blueprint, Research Lab and guides are out of the shopping experience but their pages
 * are NOT deleted: existing links, emails and search results keep working. The Long Game was never launched; Bedroom Athlete
 * replaced it, and its page, card, artwork and sitemap entry are gone, with no redirect.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const data = JSON.parse(read('tools/storefront/products.json'));
const reviewsFile = JSON.parse(read('tools/storefront/reviews.json'));
const style = (src) => [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
const SHOP_PAGES = ['index.html', 'blueprint/index.html'];
/* The committed switch. Everything below that pins the storefront reads it, so the suite describes the site as it is: with the
   Complete Coaching Team on, /team/ exists and the home page sells it; off, none of that is anywhere. */
const TEAM_ON = data.completeTeam.enabled === true;
const OFF = { ...data, completeTeam: { ...data.completeTeam, enabled: false } };
const BA_URL = 'https://bedroomathlete.theblueprint.site/';
const ba = data.products.find((p) => p.slug === 'bedroom-athlete');
const bp = data.products.find((p) => p.slug === 'blueprint');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decode = (s) => s.replace(/&middot;/g, '·').replace(/&copy;/g, '©').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** What a reader sees: the body's text, without scripts and markup. */
const visible = (src) => decode(src.match(/<body>[\s\S]*<\/body>/)[0].replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
/** Each product's column, <article class="prod <accent>" id="<slug>">: its compact card, then its body (narrative,
    screenshots, closing price and button). */
const columns = (src) => [...src.matchAll(/<article class="prod ([a-z]+)" id="([a-z-]+)" aria-labelledby="p-\2">([\s\S]*?)<\/article>/g)]
    .map((m) => {
        const at = m[3].indexOf('<div class="prod-body">');
        return { accent: m[1], slug: m[2], html: m[3], card: m[3].slice(0, at), body: m[3].slice(at) };
    });
const cards = (src) => columns(src).map((c) => ({ ...c, html: c.card }));
const column = (src, slug) => columns(src).find((c) => c.slug === slug);
/* The two coaches in Coach Tee's story, by surname only. They may appear only in ordinary paragraphs: the story's prose
   and a product's narrative, as plain text. */
const NAMES = /\b(mumford|grover)\b/i;
/* The athletes are never named, and nothing else identifies anyone in the story: no first name, nickname, team, jersey
   number or championship count. */
const IDENTIFIERS = /\b(michael|jordan|kobe|bryant|george|tim|mj|airness|mamba|goat|bulls|lakers|chicago|los angeles|phil jackson|zen master|nba|mvp|hall of fame|olympics?|champions?|championships?|jersey numbers?|(number|no\.) ?(8|23|24))\b|#(8|23|24)\b|\b(six|five)[- ]time\b/i;
/** Every identifying detail in some text, with some context. */
const identifiers = (s) => [...s.matchAll(new RegExp(IDENTIFIERS.source, 'gi'))].map((m) => s.slice(Math.max(0, m.index - 40), m.index + 20).replace(/\s+/g, ' '));
/** Every place a name appears outside a plain paragraph of the story prose or a narrative, with some context. */
const misplacedNames = (html) => {
    let rest = html;
    const blocks = [...html.matchAll(/<section class="sec" id="story"[^>]*>[\s\S]*?<div class="prose">([\s\S]*?)<\/div>/g),
        ...html.matchAll(/<div class="prod-text prose">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    for (const b of blocks) rest = rest.replace(b, b.replace(/<p>([^<]*)<\/p>/g, (all, t) => (NAMES.test(t) ? '<p></p>' : all)));
    return [...rest.matchAll(new RegExp(NAMES.source, 'gi'))].map((m) => rest.slice(Math.max(0, m.index - 50), m.index + 20).replace(/\s+/g, ' '));
};
/** The plain paragraphs that name someone, as text. */
const namedParagraphs = (html) => [...html.matchAll(/<p>([^<]*)<\/p>/g)].map((m) => decode(m[1])).filter((t) => NAMES.test(t));
/** Every purchase button on the storefront, in page order. */
const purchaseHrefs = (src) => [...src.matchAll(/<a class="pbtn" href="([^"]+)"/g)].map((m) => m[1]);
/** The custom properties a :root block declares, comments ignored. */
const rootVars = (css) => Object.fromEntries([...css.replace(/\/\*[\s\S]*?\*\//g, '').match(/:root\{([^}]*)\}/)[1]
    .matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)].map((m) => [m[1], m[2].trim()]));
/* Coach Tee's own account, as he approved it, word for word. Its last line, the identity statement, is the pull quote
   that follows it, signed Coach Tee. Edit these only with his approval. */
const FOUNDER_STORY = [
    "I remember how defeated I felt after a sexual encounter I'd been looking forward to didn't go as planned.",
    "What made it even more frustrating was that I could remember a time when I didn't struggle with my erections or controlling when I finished.",
    'I kept asking myself, what happened to me?',
    'I genuinely felt like something was broken.',
    "But eventually, I began to recognize something I'd never considered before.",
    "I'd been training without realizing it.",
    "The habits I'd developed, the things I'd repeatedly done and the way I'd approached sex were all influencing my performance. I just hadn't been intentional about any of it.",
    'That realization changed how I saw myself and how I approached my sexual health.',
    'I stopped seeing myself as broken and started seeing myself as untrained.',
    "That's where the Bedroom Athlete philosophy was born.",
];
/* The approved narrative that leads into that account, word for word: an opening that says why athletes come up at all,
   then the story under its heading, the reflective questions, and the line that hands over to Coach Tee. */
const OPENING = [
    'When was the last time you intentionally prepared to become better in the bedroom?',
    "I'm not talking about what you do moments before sex. I'm talking about what you do throughout your day, how you train, the habits you've developed and even the way you think about sex.",
    'I want to introduce you to a different way of approaching your sexual health and performance.',
    "To understand it, let's look outside the bedroom for a moment.",
];
const STORY = [
    'Two of the greatest basketball players to ever step onto a court dominated the game across different generations.',
    'Interestingly enough, they both worked with a mindfulness coach by the name of Mumford and a performance trainer by the name of Grover.',
    'What fascinates me about that is that neither of these men needed to be taught how to play basketball.',
    'They understood that there was more to becoming a better player than simply playing the game.',
    'They invested in how they thought, how they trained, how they recovered and how they prepared.',
    'Now think about your own sexual performance.',
    'Outside of having sex, what are you intentionally doing to become better at it?',
];
const QUESTIONS = [
    'Are you developing habits that support your performance?',
    'Are you learning from your experiences, both good and bad?',
    'Are you training with a purpose?',
    'Or are you simply showing up on game day and hoping for the best?',
];
const BRIDGE = "I'm asking because I've struggled in the bedroom too.";
/* How each product's narrative opens, word for word; the rest of each narrative follows unchanged. */
const BA_OPENING = [
    'The two basketball legends I mentioned earlier were already exceptional players when they worked with Mumford.',
    'Think about that.',
    'Even at their level, there was value in having someone help them develop a different perspective on their game.',
    'Now imagine what a different perspective could mean for you.',
    "You may have spent years searching for ways to last longer, get harder erections or overcome premature ejaculation. You've probably come across countless exercises, supplements and techniques.",
    'But when was the last time you questioned the way you were approaching the problem itself?',
    "What if you've been asking the wrong questions?",
];
const BP_OPENING = [
    "What's particularly interesting about those same two athletes is that they both worked with Grover.",
    'Neither man lacked access to exercises. Neither lacked the ability to work hard.',
    'They understood the value of having structure and direction behind their preparation.',
    "There's a difference between working hard and training with intention.",
    'Now think about your own training.',
    "Maybe you've been doing Kegels because someone told you they'd help you last longer. Maybe you've been experimenting with supplements because you want harder erections. Maybe you've saved dozens of videos about premature ejaculation, erectile dysfunction or increasing your length and girth.",
    'But what does your actual training schedule look like?',
];
const goodReview = (over = {}) => ({ product: 'blueprint', stars: 5, text: 'A genuine review of reasonable length.', name: 'Anonymous', permission: true, ...over });

const jpegSize = (rel) => {
    const b = readFileSync(path.join(ROOT, rel));
    let i = 2;
    while (i < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
    }
    throw new Error(`${rel}: no JPEG size found`);
};
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const lum = (h) => { const [r, g, b] = hex(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

describe('the committed pages are exactly what the catalogue says', () => {
    test('index.html and the marked blocks of /blueprint/ match the generator', () => {
        const { files } = buildAll();
        expect([...files.keys()]).toEqual(TEAM_ON ? ['index.html', 'blueprint/index.html', 'team/index.html'] : ['index.html', 'blueprint/index.html']);
        for (const [rel, text] of files) expect(read(rel), `${rel} has drifted: run node tools/build-storefront.mjs`).toBe(text);
    });
    test('the catalogue is Bedroom Athlete then The Blueprint, at their prices, and the storefront lists nothing else', () => {
        expect(data.products.map((p) => [p.slug, p.title, p.kind, p.price])).toEqual([
            ['bedroom-athlete', 'Bedroom Athlete', 'offsite', '$29'],
            ['blueprint', 'The Blueprint', 'hand', '$99'],
        ]);
        expect(ba.url).toBe(BA_URL);
        expect(cards(read('index.html')).map((c) => [c.slug, c.accent])).toEqual([['bedroom-athlete', 'mindset'], ['blueprint', 'training']]);
        expect(existsSync(path.join(ROOT, 'blueprint', 'index.html'))).toBe(true);
        expect(read('sitemap.xml')).toContain('<loc>https://theblueprint.site/blueprint/</loc>');
    });
    test('a product on another site needs an https address, and an unknown kind of product is refused', () => {
        expect(() => renderStorefront({ ...data, products: [{ ...ba, url: 'http://bedroomathlete.theblueprint.site/' }, bp] })).toThrow(/https/);
        expect(() => renderStorefront({ ...data, products: [{ ...ba, kind: 'external' }, bp] })).toThrow(/kind/);
    });
});

describe('the storefront page', () => {
    const root = read('index.html');
    const text = visible(root);
    test('says the approved words, in the approved order: hero, story, pull quote, lead-in, each product complete in its column, decision help, closing', () => {
        const inOrder = [
            'Coach Tee · Sexual health & performance', 'Harder erections. Lasting longer. Better sex.',
            "Finishing too quickly, struggling to stay hard, or worried about premature ejaculation or erectile dysfunction? Before you try another quick fix, let's talk about how athletes prepare.",
            'Meet your coaching team', TEAM_ON ? 'Bedroom Athlete $29 · The Blueprint $99 · Both together $109 · One-time payments, no subscription' : 'Bedroom Athlete $29 · The Blueprint $99 · One-time payments, no subscription',
            ...OPENING, 'What separates an athlete from someone who just plays the game?', ...STORY, ...QUESTIONS, BRIDGE,
            ...FOUNDER_STORY,
            'Your identity shapes your habits. Your habits shape your preparation. Your preparation influences your performance.', 'Coach Tee',
            "That's what becoming a Bedroom Athlete is about.",
            "Whether you're struggling with premature ejaculation, erectile dysfunction, weak erections or you're already performing well and want to maintain it, I want to challenge how you see yourself.",
            "And just like the greats, you don't have to figure everything out on your own.", 'Meet your coaching team.',
            '01 · Your mindset coach', 'Bedroom Athlete', "You're not broken. You're untrained.",
            'An interactive book: 15 principles, 4 stages and a built-in tool in every chapter, to change how you approach lasting longer, erections and your sexual health.',
            'Start reading free',
            ...BA_OPENING,
            "It's organized in four stages, with a built-in tool in every chapter, from the Foundation Audit to the Proof Bank.",
            "The greats didn't wait until they started losing to work on their mindset.",
            '15 principles. 4 stages. A built-in tool in every chapter.', 'Start reading free',
            '02 · Your trainer', 'The Blueprint', 'Stop collecting exercises. Start following a training system.',
            'A training app that brings guided routines, pelvic floor work, blood-flow habits, recovery guidance, progress tracking and Coach Tee AI into one place.',
            'Explore your training program',
            ...BP_OPENING,
            "When a question comes up mid-week, ask Coach Tee AI, the app's AI coach.",
            "Your days of having to organize everything yourself don't have to continue.", 'Explore your training program',
            'Which coach do you need first?', 'Start with Bedroom Athlete if…', 'Start with The Blueprint if…', 'Choose both if…',
            'One coach. Two paths.',
            'Bedroom Athlete helps you find what you may have been overlooking for years. The Blueprint replaces random routines with a structured training system. Start with either, or use both.',
            'Think like an athlete. Prepare like an athlete.',
        ];
        let at = -1;
        for (const s of inOrder) {
            const i = text.indexOf(s, at + 1);
            expect(i, `missing or out of order: ${s}`).toBeGreaterThan(at);
            at = i;
        }
        expect(root).toContain('<h1 id="hero-h">Harder erections. Lasting longer. Better sex.</h1>');
    });
    test("Coach Tee's story is published word for word, in order, and ends in the pull quote", () => {
        expect(data.brand.letter.map((l) => l.replace(/\*\*/g, ''))).toEqual(FOUNDER_STORY);
        const letter = visible(`<body>${root.match(/<div class="letter"[^>]*>([\s\S]*?)<\/div>/)[1]}</body>`).trim();
        expect(letter).toBe(FOUNDER_STORY.join(' '));
        expect(root).toContain("<p><b>I'd been training without realizing it.</b></p>");
        expect(data.brand.pullQuote).toBe('Your identity shapes your habits. Your habits shape your preparation. Your preparation influences your performance.');
        expect(root.indexOf('class="letter"')).toBeLessThan(root.indexOf('id="identity"'));
    });
    test('the opening, the story, its questions and both narrative openings are the approved words, and no paragraph is said twice', () => {
        expect(data.brand.opening).toEqual(OPENING);
        expect(data.brand.story).toEqual(STORY);
        expect(data.brand.questions).toEqual(QUESTIONS);
        expect(data.brand.bridge).toBe(BRIDGE);
        /* Each new opening runs straight on into the rest of the narrative that was already approved. */
        const [ba, bp] = data.products.map((p) => p.narrative);
        expect(ba.slice(0, BA_OPENING.length)).toEqual(BA_OPENING);
        expect(ba[BA_OPENING.length]).toBe("What if the things you've been overlooking have more to do with your performance than you realize?");
        expect(ba).toHaveLength(13);
        expect(bp.slice(0, BP_OPENING.length)).toEqual(BP_OPENING);
        expect(bp[BP_OPENING.length]).toBe('Do you know what to work on today? When to increase your workload? When to recover? How to recognize when something needs adjusting?');
        expect(bp).toHaveLength(14);
        const prose = [root.slice(root.indexOf('id="story"'), root.indexOf('class="letter"')),
            ...columns(root).map((c) => c.body.slice(0, c.body.indexOf('class="prod-media"')))].join('');
        const said = [...prose.matchAll(/<p>([^<]*)<\/p>/g)].map((m) => decode(m[1]));
        expect(said.length).toBe(OPENING.length + STORY.length + QUESTIONS.length + 1 + 13 + 14);
        expect(said.filter((t, i) => said.indexOf(t) !== i)).toEqual([]);
    });
    test('the hero jumps straight to the team; the opening says why athletes come up before the story tells of them, and both come before the product columns', () => {
        expect(root).toContain('<a class="jump" href="#team">Meet your coaching team <span aria-hidden="true">↓</span></a>');
        const story = root.slice(root.indexOf('id="story"'), root.indexOf('class="letter"'));
        expect(story).toMatch(/^id="story"[^>]*>\s*<div class="wrap">\s*<div class="prose opening">\s*<p>When was the last time/);
        const parts = ['class="prose opening"', `<p>${OPENING[3]}</p>`, 'id="story-h"', `<p>${STORY[0]}</p>`, `<p>${STORY[6]}</p>`,
            'class="prose questions"', `<p>${QUESTIONS[3]}</p>`, `<p>${BRIDGE}</p>`].map((s) => story.indexOf(s));
        expect(parts.every((i) => i > 0), JSON.stringify(parts)).toBe(true);
        expect([...parts].sort((a, b) => a - b)).toEqual(parts);
        const order = ['class="hero', 'id="story"', 'id="identity"', 'id="team"', 'class="pnav"', 'class="cols"', 'id="bedroom-athlete"', 'id="blueprint"', 'id="which"', 'class="closing"'].map((s) => root.indexOf(s));
        expect(order.every((i) => i > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        /* Both columns sit together inside the team section, and nothing else about a product is anywhere else on the page. */
        const team = root.slice(root.indexOf('id="team"'), root.indexOf('id="which"'));
        expect(columns(team).map((c) => c.slug)).toEqual(['bedroom-athlete', 'blueprint']);
        expect(root).not.toMatch(/class="(sec narr|cards|card-more)/);
    });
    test('each product is one self-contained column: card, full narrative, screenshots, then its price and button again', () => {
        expect(columns(root).map((c) => [c.slug, c.accent])).toEqual([['bedroom-athlete', 'mindset'], ['blueprint', 'training']]);
        for (const c of columns(root)) {
            const at = ['<div class="card">', 'class="card-label"', '<h3 ', 'class="card-tag"', 'class="card-blurb"', 'class="price"', 'class="pbtn"',
                '<div class="prod-body">', '<div class="prod-text prose">', '<div class="prod-media">', '<div class="prod-close">', 'class="prod-price"', 'class="pbtn"']
                .reduce((acc, s) => [...acc, c.html.indexOf(s, acc.length ? acc[acc.length - 1] + 1 : 0)], []);
            expect(at.every((i) => i >= 0), c.slug).toBe(true);
            const p = data.products.find((x) => x.slug === c.slug);
            const text = visible(`<body>${c.body}</body>`);
            for (const line of [...p.narrative, ...p.closingLines]) expect(text, `${c.slug}: ${line}`).toContain(line.replace(/\*\*/g, ''));
        }
    });
    test('a phone reader can go straight to either product: a two-link switcher under the team heading, hidden once the columns sit side by side', () => {
        const nav = root.match(/<nav class="pnav" aria-label="Go to a product">([\s\S]*?)<\/nav>/);
        expect(nav).not.toBeNull();
        expect([...nav[1].matchAll(/<a class="([a-z]+)" href="([^"]+)"><span>([^<]+)<\/span><b>([^<]+)<\/b><\/a>/g)].map((m) => m.slice(1)))
            .toEqual([['mindset', '#bedroom-athlete', '01 · Your mindset coach', 'Bedroom Athlete'], ['training', '#blueprint', '02 · Your trainer', 'The Blueprint']]);
        const css = style(root).join('\n');
        const wide = css.slice(css.indexOf('@media (min-width:960px){'));
        expect(wide).toContain('.pnav{display:none}');
        expect(wide).toContain('.cols{grid-template-columns:repeat(2,minmax(0,1fr))');
        expect(wide).toContain('.prod{display:grid;grid-row:span 2;grid-template-rows:subgrid');
        /* The 1px rule between the two narratives exists only side by side, in the card-border colour, and takes no grid cell. */
        expect(wide).toContain(".cols::after{content:'';position:absolute;grid-column:1/-1;grid-row:2;");
        expect(wide).toMatch(/\.cols::after\{[^}]*width:1px;[^}]*background:var\(--line\)/);
        const at = css.indexOf('.cols::after');
        expect(css.split('.cols::after').length - 1, 'one rule, declared once').toBe(1);
        const block = css.slice(css.lastIndexOf('@media', at), at);
        expect(block, 'the rule must not exist when the columns stack').toMatch(/^@media \(min-width:960px\)\{/);
        expect(block, 'the rule sits inside that block, not after it').not.toMatch(/\n\}/);
    });
    test('every purchase button goes where the catalogue says: Bedroom Athlete on its own site, /blueprint/, and /team/ only while the offer is on', () => {
        /* The storefront exception to the site's two-button rule, and its limit. The cards, the narratives and the decision
           help may repeat a product's destination; none may add another. /team/ is the third and only while completeTeam.enabled is true. */
        const hrefs = purchaseHrefs(root);
        expect(hrefs).toEqual(TEAM_ON ? [BA_URL, BA_URL, '/blueprint/', '/blueprint/', '/team/'] : [BA_URL, BA_URL, '/blueprint/', '/blueprint/']);
        expect(new Set(hrefs).size).toBeLessThanOrEqual(TEAM_ON ? 3 : 2);
        const [first, second] = cards(root);
        expect(first.html).toContain(`<a class="pbtn" href="${BA_URL}" aria-label="Start reading free: Bedroom Athlete">Start reading free</a>`);
        expect(second.html).toContain('<a class="pbtn" href="/blueprint/" aria-label="Explore your training program: The Blueprint">Explore your training program</a>');
        expect(column(root, 'bedroom-athlete').body).toContain(`<a class="pbtn" href="${BA_URL}" aria-label="Start reading free: Bedroom Athlete">`);
        expect(column(root, 'blueprint').body).toContain('<a class="pbtn" href="/blueprint/" aria-label="Explore your training program: The Blueprint">');
        const which = root.slice(root.indexOf('id="which"'), root.indexOf('class="closing"'));
        expect([...which.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1])).toEqual(TEAM_ON ? [BA_URL, '/blueprint/', '#complete-team'] : [BA_URL, '/blueprint/']);
        expect(which).not.toContain('class="pbtn"');
    });
    test('both products: one-time payment, no subscription, future updates included; Bedroom Athlete adds its free preview', () => {
        const [first, second] = cards(root);
        /* One line each beside the price, stacked: a separator between them would be left hanging wherever the card is narrow. */
        expect(first.html).toContain('<p class="price"><b>$29</b><span class="price-lines"><span>One-time payment</span> <span>No subscription</span> <span>Future updates included</span> <span>Free preview</span></span></p>');
        expect(second.html).toContain('<p class="price"><b>$99</b><span class="price-lines"><span>One-time payment</span> <span>No subscription</span> <span>Future updates included</span></span></p>');
        for (const slug of ['bedroom-athlete', 'blueprint']) {
            expect(column(root, slug).body, slug).toMatch(/<p class="prod-price"><b>\$(29|99)<\/b>One-time payment · No subscription · Future updates included<\/p>/);
        }
        expect(style(root).join('\n')).toContain('.price-lines span{display:block}');
        expect(() => renderStorefront({ ...data, products: [{ ...ba, priceLines: 'One-time payment' }, bp] })).toThrow(/priceLines/);
    });
    test('every card reads label, name, promise, description, price, button, and stays compact: the screenshots belong to the narrative', () => {
        expect(cards(root)).toHaveLength(2);
        for (const c of cards(root)) {
            const at = ['class="card-label"', '<h3 ', 'class="card-tag"', 'class="card-blurb"', 'class="price"', 'class="pbtn"'].map((s) => c.html.indexOf(s));
            expect(at.every((i) => i >= 0), c.slug).toBe(true);
            expect([...at].sort((a, b) => a - b), c.slug).toEqual(at);
            expect(c.html, c.slug).not.toContain('<img');
        }
    });
    test('both cards share one structure, so their prices and buttons line up side by side', () => {
        const shape = (h) => h.replace(/ (href|aria-label|aria-labelledby|id|src|alt|width|height|loading|decoding)="[^"]*"/g, '').replace(/>[^<]+</g, '><');
        const [first, second] = cards(root);
        /* Bedroom Athlete has one more line beside its price (the free preview); that is the only difference allowed. */
        const lines = (h) => h.replace(/(<span><\/span>)+/g, '<span></span>');
        expect(lines(shape(first.html))).toBe(lines(shape(second.html)));
    });
    test('every screenshot is a file on this site whose real size is the size the page declares, with a description, inside its own narrative', () => {
        for (const p of data.products) {
            expect(p.media.length, p.slug).toBe(2);
            for (const m of p.media) expect(column(root, p.slug).body, `${m.src} belongs in the ${p.slug} narrative`).toContain(`<img src="${m.src}"`);
            for (const m of p.media) {
                expect(m.src, p.slug).toMatch(/^\/img\/[a-z0-9-]+\.jpg$/);
                expect(jpegSize(m.src.slice(1)), m.src).toEqual({ w: m.width, h: m.height });
                expect(m.alt.length, m.src).toBeGreaterThan(30);
                expect(root).toContain(`<img src="${m.src}" width="${m.width}" height="${m.height}" alt="${esc(m.alt)}"`);
            }
        }
    });
    test('has no dead links or inactive buttons, and no waitlist, coming-soon or sold-out cards', () => {
        expect(root).not.toMatch(/coming soon|waitlist|notify me|sold out|opens soon/i);
        expect(root).not.toMatch(/<a[^>]*href="#"/);
        expect(root).not.toMatch(/<button/i);
    });
    test('leaves out the assessment, goal navigation, Research Lab, Daily Blueprint and guides', () => {
        for (const f of SHOP_PAGES) {
            const src = read(f);
            const body = src.slice(src.indexOf('<body>'));
            for (const gone of ['/assessment/', '/research-lab/', '/daily/', '/learn/', '/last-longer/', '/stronger-erections/', '/better-sexual-performance/', '/size-enhancement/']) {
                if (f === 'blueprint/index.html' && gone === '/size-enhancement/') continue;   // an evidence link inside the Blueprint's own proof section, not navigation
                expect(body, `${f} offers ${gone}`).not.toContain(`href="${gone}"`);
            }
        }
    });
    test('is self-contained: one inline stylesheet, no third-party request of any kind, no tracking', () => {
        expect(style(root).length).toBe(1);
        expect(root).not.toMatch(/<link[^>]+rel=["']?stylesheet/i);
        expect(root).not.toMatch(/<iframe|<img[^>]+src="https?:|<script[^>]+src=|@import|url\(\s*["']?https?:|fonts\.googleapis|fonts\.gstatic/i);
        expect(root).not.toMatch(/google-analytics|googletagmanager|gtag\(|fbq\(|plausible|hotjar|segment\.com|mixpanel/i);
    });
    test('has exactly one h1, a canonical on the production domain, and every custom property it reads is defined and used', () => {
        expect((root.match(/<h1[\s>]/g) || []).length).toBe(1);
        expect(root).toContain('<link rel="canonical" href="https://theblueprint.site/">');
        const css = style(root).join('\n');
        const declared = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
        const used = new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*[,)]/gi)].map((m) => m[1]));
        expect([...used].filter((v) => !declared.has(v)), 'reads an undefined property').toEqual([]);
        expect([...declared].filter((v) => !used.has(v)), 'defines an unused property').toEqual([]);
    });
    test('adds no JavaScript of its own: the only scripts are the two link forwarders', () => {
        const scripts = [...root.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
        expect(scripts).toHaveLength(2);
        expect(scripts.join('\n')).toMatch(/type=recovery/);
        expect(scripts.join('\n')).toMatch(/#get/);
    });
    test('its title, description and link preview use the reader\'s words and name both products and prices, and claim no outcome', () => {
        expect(root).toContain('<title>Harder Erections, Lasting Longer, Better Sex | Coach Tee</title>');
        expect(root).toContain('<meta name="description" content="Premature ejaculation, weak erections or erectile dysfunction worries? Meet your coaching team: Bedroom Athlete ($29, free preview) and The Blueprint app ($99).">');
        expect(root).toContain('<meta property="og:title" content="Think like an athlete. Prepare like an athlete. | Coach Tee">');
        expect(root).toContain('<meta property="og:description" content="Bedroom Athlete is your mindset coach. The Blueprint is your trainer. One-time payments, no subscription, future updates included.">');
        expect(data.brand.meta.title.length).toBeLessThanOrEqual(60);
        expect(data.brand.meta.description.length).toBeLessThanOrEqual(160);
        for (const t of [text, read('tools/storefront/products.json')]) {
            expect(t).not.toMatch(/total control|real size|command on demand|knowing you deliver|peak sexual performance|for decades|guarantee|proven|permanent/i);
        }
    });
});

describe('what is not on sale, and what must never be promised', () => {
    /* While completeTeam.enabled is false the Complete Coaching Team's name and price stay off every served file: only its
       source, the catalogue and the generator, may name it. While it is true, only the home page, /team/ and the sitemap may,
       and /blueprint/, the return page and the card generator still must not.
       No "lifetime" promise, ever: access is one payment, no subscription, updates included. */
    const PUBLIC = ['index.html', 'blueprint/index.html', 'welcome/index.html', 'sitemap.xml', 'tools/og-card.mjs'];
    const MAY_NAME_THE_OFFER = ['index.html', 'sitemap.xml'];
    const all = (t) => [
        [/complete coaching team|complete bedroom athlete system|\bbundle\b/i, 'the bundle'],
        [/\$109\b|\$128\b|save \$19/i, 'the bundle price'],
        [/\blifetime\b/i, 'a lifetime promise'],
    ].filter(([re]) => re.test(t)).map(([, what]) => what);
    const lifetimeOnly = (t) => all(t).filter((w) => w === 'a lifetime promise');
    const leaks = (f, t) => (TEAM_ON && MAY_NAME_THE_OFFER.includes(f) ? lifetimeOnly(t) : all(t));
    test('no public file names the bundle or its price unless the offer is on and the file is one that sells it; none promises lifetime access', () => {
        for (const f of PUBLIC) expect(leaks(f, read(f)), f).toEqual([]);
        if (TEAM_ON) expect(lifetimeOnly(read('team/index.html')), 'team/index.html').toEqual([]);
        else expect(existsSync(path.join(ROOT, 'team')), 'a /team/ page exists while the offer is off').toBe(false);
    });
    test('and the source promises no lifetime access either', () => {
        for (const f of ['tools/storefront/products.json', 'tools/build-storefront.mjs']) expect(all(read(f)), f).not.toContain('a lifetime promise');
    });
    test('and the check would catch each of them', () => {
        for (const t of ['The Complete Coaching Team', 'only $109', 'Lifetime access']) expect(all(t), t).not.toEqual([]);
        expect(all('Meet your coaching team. Bedroom Athlete $29, The Blueprint $99.')).toEqual([]);
        expect(leaks('blueprint/index.html', 'The Complete Coaching Team, $109')).not.toEqual([]);
        expect(leaks('index.html', 'Lifetime access')).not.toEqual([]);
    });
});

describe('the Complete Coaching Team: the switch, and the way back', () => {
    test('THE SWITCH IS ON, and only exactly true turns it on', () => {
        expect(data.completeTeam.enabled).toBe(true);
        for (const enabled of [undefined, null, 'true', 1, 'yes']) {
            expect(bundleOf({ ...data, completeTeam: { ...data.completeTeam, enabled } }), String(enabled)).toBeNull();
        }
    });
    test('on, the committed site has the offer: /team/ exists, is a store page and is in the sitemap', () => {
        expect(existsSync(path.join(ROOT, 'team/index.html'))).toBe(true);
        expect(storePages()).toEqual(['index.html', 'blueprint/index.html', 'team/index.html']);
        expect(read('sitemap.xml')).toContain('<loc>https://theblueprint.site/team/</loc>');
        expect(read('sitemap.xml')).toBe(sitemap());
    });
    test('THE WAY BACK: switched off, the build is the build with no such offer: same files, same bytes, no /team/ page or sitemap entry', () => {
        const { completeTeam, ...without } = data;
        const off = buildAll(OFF).files, none = buildAll(without).files;
        expect([...off.keys()]).toEqual(['index.html', 'blueprint/index.html']);
        for (const [rel, text] of none) expect(off.get(rel), rel).toBe(text);
        expect(sitemap(OFF)).toBe(sitemap(without));
        expect(sitemap(OFF)).not.toContain('/team/');
    });
    test('THE WAY BACK RESTORES THE PRE-OFFER PAGES BYTE FOR BYTE: those of main at 16ccd66, with the Stripe retry fix', () => {
        /* The sha256 of each file on main before the offer was built. A later change that means to alter one of these
           files (the storefront itself, say) updates its hash here, in the same commit, on purpose. */
        const main = {
            'index.html': '117e55f3bdd9910621412f59a476abc59201152408a238be604842dd1241127b',   // moved on purpose again: the compact The First 90 Training Camp roadmap (#training-camp) in the team section before the offers, and its detailed phases with their signs of progress (#training-camp-detail) after them, on the page whether or not the $109 offer is on
            'blueprint/index.html': '633d1e06e0f2a6f65878ce1424b4282d21a09d6c777e4a73a8dc17a53d8d3538',   // moved on purpose twice: the checkout script forgets a failed Stripe load (retry fix); then the same ACCESS_NOTE beside the buy button
            'sitemap.xml': 'b1265fba0792a0fc564abbc04738dfb9da042327dfb695e9ec47f8811764c4af',
        };
        const built = new Map([...buildAll(OFF).files, ['sitemap.xml', sitemap(OFF)]]);
        for (const [rel, sha] of Object.entries(main)) {
            expect(createHash('sha256').update(built.get(rel)).digest('hex'), rel).toBe(sha);
        }
    });
});

describe('the Complete Coaching Team, as it will read once it is on', () => {
    const on = { ...data, completeTeam: { ...data.completeTeam, enabled: true } };
    const { files } = buildAll(on);
    const home = files.get('index.html'), teamPage = files.get('team/index.html');
    const offer = (src) => src.match(/<div class="bundle">[\s\S]*?<\/ol>[\s\S]*?<\/p>/)[0];
    test('the home page gains the price, the offer and one link to it, and /blueprint/ gains nothing', () => {
        expect([...files.keys()]).toEqual(['index.html', 'blueprint/index.html', 'team/index.html']);
        expect(files.get('blueprint/index.html')).toBe(read('blueprint/index.html'));
        expect(home).toContain('Bedroom Athlete $29 · The Blueprint $99 · Both together $109 · One-time payments, no subscription');
        expect(home).toContain('<a class="pbtn" href="/team/">Get the Complete Coaching Team, $109</a>');
        const which = home.slice(home.indexOf('id="which"'), home.indexOf('class="closing"'));
        expect([...which.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1])).toEqual([BA_URL, '/blueprint/', '#complete-team']);
        /* Both products keep their own cards and their own buttons. */
        expect(columns(home)).toEqual(columns(read('index.html')));
        expect(purchaseHrefs(home)).toEqual([BA_URL, BA_URL, '/blueprint/', '/blueprint/', '/team/']);
        expect(sitemap(on)).toContain('<loc>https://theblueprint.site/team/</loc>');
    });
    test('every figure is a price or the arithmetic of the prices: $29 + $99 = $128, less $109, saves $19', () => {
        expect(bundleOf(on)).toMatchObject({ price: '$109', separately: '$128', saving: '$19' });
        for (const src of [home, teamPage]) {
            const t = visible(`<body>${offer(src)}</body>`);
            expect([...new Set(t.match(/\$\d+/g))].sort()).toEqual(['$109', '$128', '$19', '$29', '$99']);
        }
        expect(teamPage.match(/<meta name="description" content="([^"]+)"/)[1]).toContain('$109 once');
        /* It cannot be priced at or above the two products, or at something that is not a price. */
        for (const price of ['$128', '$130', '109', '$109.50']) {
            expect(() => buildAll({ ...on, completeTeam: { ...on.completeTeam, price } }), price).toThrow();
        }
    });
    test('the copy leads with what he gets, promises no outcome and has no em dash', () => {
        for (const src of [home, teamPage]) {
            const t = visible(`<body>${offer(src)}</body>`);
            expect(t.indexOf('Bedroom Athlete for how you think')).toBeLessThan(t.indexOf('$109'));
            expect(t).not.toMatch(/\u2014|guarantee|proven|permanent|lifetime|most popular|%/i);
        }
    });
    test('/team/ is a public page of its own: canonical, one h1, one stylesheet, nothing loaded from elsewhere', () => {
        expect(teamPage).toContain('<link rel="canonical" href="https://theblueprint.site/team/">');
        expect(teamPage.match(/<h1[\s>]/g)).toHaveLength(1);
        expect(style(teamPage)).toHaveLength(1);
        expect(teamPage).not.toMatch(/<script[^>]+src=|<link[^>]+rel=["']?stylesheet|url\(\s*["']?https?:/i);
        for (const src of [home, teamPage]) {
            const css = style(src).join('\n');
            const declared = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
            expect([...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]).filter((v) => !declared.has(v))).toEqual([]);
        }
    });
    test('its checkout is the Blueprint page\'s own script, calling the bundle endpoint at the bundle price', () => {
        const script = teamPage.match(/<script>([\s\S]*?)<\/script>/)[1];
        expect(() => new Function(script)).not.toThrow();
        expect(script).toContain("fetch('/api/create-team-checkout-session', { method: 'POST', headers: headers })");
        expect(script).not.toMatch(/'\/api\/create-checkout-session'|\$99|Start The Blueprint/);
        expect(script).toContain("var PRICE_LABEL = '$109';");
        expect(script.slice(0, script.indexOf("onsite.addEventListener('click'")), 'Stripe is contacted before a click').not.toMatch(/loadStripe\(\);/);
        for (const [, id] of script.matchAll(/getElementById\('([^']+)'\)/g)) expect(teamPage, id).toContain(`id="${id}"`);
        /* If that script changes shape, the build stops rather than selling the wrong product. */
        const page = read('blueprint/index.html');
        expect(() => teamCheckoutScript(page.replace("fetch('/api/create-checkout-session'", "fetch('/api/other'"), bundleOf(on))).toThrow(/exactly one/);
    });
    test('a Stripe script that failed to load is forgotten, on /team/ as on /blueprint/, so the next press loads it again', () => {
        for (const [name, src] of [['/team/', teamPage], ['/blueprint/', read('blueprint/index.html')]]) {
            const script = src.match(/<script>([\s\S]*?)<\/script>/g).map((m) => m.slice(8, -9)).find((x) => x.includes('initEmbeddedCheckout'));
            const loader = script.slice(script.indexOf('function loadStripe()'), script.indexOf('function bearer()'));
            expect(loader, name).toContain('loading = null');
            expect(loader, name).toContain('removeChild(el)');
            expect(loader, `${name}: both ways a load can fail`).toMatch(/onload = function \(\) \{ window\.Stripe \? resolve\(window\.Stripe\) : giveUp\('no Stripe'\); \};[\s\S]*onerror = function \(\) \{ giveUp\('stripe\.js blocked'\); \};/);
            expect(loader.match(/loading = null/g), `${name}: a load that worked must stay remembered`).toHaveLength(1);
        }
    });
    test('THE PRESS IS ANSWERED IN THE CLICK ITSELF: the busy line is shown before the request or Stripe\'s script is started, and cleared however the attempt ends', () => {
        const script = teamPage.match(/<script>([\s\S]*?)<\/script>/)[1];
        const click = script.slice(script.indexOf("onsite.addEventListener('click'"));
        const busyOn = click.indexOf('busyEl.hidden = false');
        expect(busyOn, 'the click handler never shows the busy line').toBeGreaterThan(-1);
        expect(busyOn, 'the busy line is shown after the request is started').toBeLessThan(click.indexOf('Promise.all('));
        expect(busyOn).toBeLessThan(click.indexOf('fetch('));
        expect(busyOn).toBeLessThan(click.indexOf('loadStripe()'));
        /* Off when the form mounts, and off when the attempt fails. */
        expect(script.match(/busyEl\.hidden = true/g), 'the busy line is not cleared on both exits').toHaveLength(2);
        expect(teamPage).toMatch(/<p class="bundle-note" id="checkout-loading" role="status" hidden>/);
        expect(teamPage).toMatch(/@media \(prefers-reduced-motion:reduce\)\{#checkout-loading::before\{animation:none/);
        /* Only the team page carries it: the home page and /blueprint/ are byte-for-byte what they were. */
        for (const other of [files.get('index.html'), read('blueprint/index.html')]) expect(other).not.toContain('checkout-loading');
    });
});

describe('the people in the story: two coaches by surname only, in context; the athletes never named', () => {
    /* The story refers to two basketball players without naming them, and to the coaches they both worked with by
       surname only: Mumford and Grover, as history, who worked with whom. A surname may appear only in ordinary paragraphs
       of the story and of a product's narrative, as plain text. Never in a heading, the title, the search or link-preview
       text, a social image, an image description, a tagline, a blurb, the pull quote, a closing line, a button, a
       testimonial, the emphasised opening or questions, or in bold. No first name, nickname, team, jersey number,
       championship count, photograph or likeness of anyone in the story is used. A paragraph that names a coach never
       names a product or a price, and the footer says the people referred to are examples, not endorsers. */
    const root = read('index.html');
    test('the story and both narratives refer to the coaches by surname, as the approved copy does', () => {
        const story = namedParagraphs(root.slice(root.indexOf('id="story"'), root.indexOf('class="letter"')));
        expect(story).toEqual([
            'Interestingly enough, they both worked with a mindfulness coach by the name of Mumford and a performance trainer by the name of Grover.',
        ]);
        expect(namedParagraphs(column(root, 'bedroom-athlete').body)).toEqual([
            'The two basketball legends I mentioned earlier were already exceptional players when they worked with Mumford.',
        ]);
        expect(namedParagraphs(column(root, 'blueprint').body)).toEqual([
            "What's particularly interesting about those same two athletes is that they both worked with Grover.",
        ]);
    });
    test('the athletes are never named, and nothing identifies anyone in the story: no first name, nickname, team, jersey number or championship count', () => {
        expect(identifiers(root)).toEqual([]);
        const lines = [];
        const walk = (v) => { if (typeof v === 'string') lines.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
        walk(data);
        expect(identifiers(lines.join('\n'))).toEqual([]);
        for (const f of ['blueprint/index.html', 'tools/og-card.mjs']) expect(identifiers(read(f)), f).toEqual([]);
    });
    test('and that check catches a full name, a first name, a nickname, a team, a jersey number or a championship count', () => {
        const at = '<p>Two of the greatest basketball players to ever step onto a court dominated the game across different generations.</p>';
        expect(root).toContain(at);
        for (const add of ['Michael Jordan', 'Kobe Bryant', 'George Mumford', 'Tim Grover', 'Jordan', 'Bryant', 'Air Jordan', 'Black Mamba', 'MJ',
            'the Bulls', 'the Lakers', 'number 23', 'No. 24', '#8', 'six championships', 'five-time champion', 'an MVP']) {
            expect(identifiers(root.replace(at, `<p>${add} played the game.</p>`)), add).not.toEqual([]);
        }
    });
    test('every mention on the page is a plain paragraph of the story prose or a narrative: nowhere else, never emphasised', () => {
        expect(misplacedNames(root)).toEqual([]);
    });
    test('and the check catches a surname in a heading, the title, an image description, bold text, a button, the pull quote, the letter, the opening or the questions', () => {
        const breaks = [
            ['<h3 id="p-blueprint">The Blueprint</h3>', '<h3 id="p-blueprint">Grover</h3>'],
            ['<title>', '<title>Mumford '],
            ['alt="Bedroom Athlete', 'alt="Mumford'],
            ['a performance trainer by the name of Grover.</p>', 'a performance trainer by the name of <b>Grover</b>.</p>'],
            ['>Explore your training program</a>', '>Train with Grover</a>'],
            ['<blockquote><p>', '<blockquote><p>Mumford: '],
            ['<p>I genuinely felt like something was broken.</p>', '<p>I thought of Mumford.</p>'],
            ['<p class="card-tag">', '<p class="card-tag">Grover '],
            ["<p>To understand it, let's look outside the bedroom for a moment.</p>", '<p>To understand it, think of Mumford.</p>'],
            ['<p>Are you training with a purpose?</p>', '<p>Are you training like Grover?</p>'],
        ];
        for (const [from, to] of breaks) {
            expect(root, from).toContain(from);
            expect(misplacedNames(root.replace(from, to)), to).not.toEqual([]);
        }
    });
    test('in the catalogue they appear only in the story and the narratives, never in bold, and never beside a product or a price', () => {
        const where = [];
        const walk = (v, at) => {
            if (typeof v === 'string') { if (NAMES.test(v)) where.push([at, v]); return; }
            if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
        };
        walk(data, 'data');
        expect(where.map(([at]) => at)).toEqual(['data.brand.story.1', 'data.products.0.narrative.0', 'data.products.1.narrative.0']);
        for (const [at, line] of where) {
            expect(line, at).not.toContain('**');
            expect(line, at).not.toMatch(/Bedroom Athlete|The Blueprint|Coach Tee|\$\d/);
        }
    });
    test('the title, descriptions, social images, the Blueprint page and the generators never name them', () => {
        for (const f of ['blueprint/index.html', 'tools/og-card.mjs', 'tools/build-storefront.mjs']) expect(read(f), f).not.toMatch(NAMES);
        const head = root.slice(0, root.indexOf('<body>'));
        expect(head).not.toMatch(NAMES);
        for (const v of Object.values(data.brand.meta)) expect(v).not.toMatch(NAMES);
        /* The only images on the page are the four product screenshots, described without them. */
        expect([...root.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1])).toEqual(data.products.flatMap((p) => p.media.map((m) => m.src)));
    });
    test('the footer says, once and quietly, that the people referred to are historical examples who do not endorse or sponsor anything here', () => {
        const note = 'The athletes and coaches referred to on this page are mentioned only as historical examples, drawn from public reporting. None of them is affiliated with, sponsors or endorses Coach Tee, Bedroom Athlete or The Blueprint, and neither product is based on their methods.';
        expect(data.brand.referencesNote).toBe(note);
        const footer = root.match(/<footer class="st-foot">[\s\S]*?<\/footer>/)[0];
        expect(footer).toContain(`<p>${esc(note)}</p>`);
        expect(root.split(esc(note)).length - 1).toBe(1);
        expect(() => renderStorefront({ ...data, brand: { ...data.brand, referencesNote: '' } })).toThrow(/referencesNote/);
    });
});

describe('accurate descriptions of the AI coach, privacy and what the app does', () => {
    const page = read('blueprint/index.html');
    const offer = page.slice(page.indexOf('<section id="get">'));
    test('/blueprint/ no longer promises unlimited coaching, total privacy, supplement benefits or control as a result', () => {
        for (const gone of ['as many questions as you want', 'the only person', 'who ever sees your numbers is you', 'foods and supplements that help',
            'Learn to control when it happens', 'The daily habits that hold erection quality up', 'a private training app']) {
            expect(page, gone).not.toContain(gone);
        }
        expect(visible(page)).not.toMatch(/unlimited/i);
    });
    test('the AI coach is called an AI wherever it is offered', () => {
        expect(offer).toContain("Coach Tee AI, the app's AI coach, for on-demand guidance throughout your training");
        expect(page).toContain("Coach Tee AI, the app's AI coach, for on-demand guidance.");
        expect(column(read('index.html'), 'blueprint').body).toContain("ask Coach Tee AI, the app's AI coach.");
    });
    test('the privacy card says where the log is kept and what the AI coach is sent', () => {
        const privacy = visible(`<body>${page.slice(page.indexOf('<span class="label">Privacy</span>'), page.indexOf('<!-- STORE-REVIEWS:START -->'))}</body>`);
        expect(privacy).toContain('Your log is saved to your account');
        expect(privacy).toContain("never shown to anyone else in the app");
        expect(privacy).toContain('your question and a summary of your recent training and measurements are sent to the AI service that writes the answer');
    });
    test('the storefront footer tells a reader when to see a doctor first, once', () => {
        const text = visible(read('index.html'));
        expect(text).toContain("If erection problems come on suddenly or don't go away, see a doctor first.");
        expect(text.split('see a doctor').length - 1).toBe(1);
    });
});

describe('customer access: an existing customer finds the way back in from either page', () => {
    test('the header offers a Customer access menu with Blueprint member sign in and Bedroom Athlete access', () => {
        for (const f of SHOP_PAGES) {
            const header = read(f).match(/<header class="st">[\s\S]*?<\/header>/)[0];
            const drop = header.match(/<details class="st-drop">[\s\S]*?<\/details>/)[0];
            expect(drop, f).toContain('<summary>Customer access');
            expect(drop, f).toContain('<a href="/app/"><b>Blueprint member sign in</b>');
            expect(drop, f).toContain(`<a href="${BA_URL}"><b>Bedroom Athlete access</b>`);
            expect(header, f).toContain(`<a href="${BA_URL}">Bedroom Athlete</a>`);
            expect(header, f).toContain('<a href="/blueprint/">The Blueprint</a>');
        }
    });
    test('the phone menu lists both products, both ways back in, and the help pages', () => {
        for (const f of SHOP_PAGES) {
            const sheet = read(f).match(/<nav class="st-sheet" aria-label="Main">[\s\S]*?<\/nav>/)[0];
            for (const [h, t] of [[BA_URL, 'Bedroom Athlete'], ['/blueprint/', 'The Blueprint'], ['/app/', 'Blueprint member sign in'],
                [BA_URL, 'Bedroom Athlete access'], ['/safety/', 'Safety'], ['/faq/', 'FAQ and privacy'], ['/support/', 'Support']]) {
                expect(sheet, `${f} menu: ${t}`).toContain(`<a href="${h}"><b>${t}</b>`);
            }
        }
    });
    test('the footer keeps every store page, both ways back in and the order contact', () => {
        for (const f of SHOP_PAGES) {
            const src = read(f);
            const foot = src.match(/<!-- STORE-FOOTLINKS:START -->([\s\S]*?)<!-- STORE-FOOTLINKS:END -->/)[1];
            for (const [h, t] of [['/', 'All products'], ['/app/', 'Blueprint member sign in'], [BA_URL, 'Bedroom Athlete access'],
                ['/safety/', 'Safety'], ['/faq/', 'FAQ and privacy'], ['/support/', 'Support']]) {
                expect(foot, `${f} footer: ${t}`).toContain(`<a href="${h}">${t}</a>`);
            }
        }
        expect(read('index.html')).toContain(`mailto:${data.brand.contactEmail}`);
    });
});

describe('one design system across / and /blueprint/', () => {
    const t = rootVars(TOKENS);
    test('the approved palette, type and radii are declared once in the generator, and /blueprint/ declares the same values', () => {
        expect(t).toMatchObject({
            '--bg': '#0B0E14', '--surface': '#141923', '--line': '#232B3A', '--fg': '#F5F7FA', '--fg-2': '#94A3B8',
            '--mindset': '#DC3545', '--mindset-text': '#F87171', '--training': '#2563EB', '--training-text': '#60A5FA',
            '--r-card': '8px', '--r-btn': '4px',
        });
        expect(t['--display']).toMatch(/^"Barlow Condensed",/);
        expect(t['--body']).toMatch(/^"Barlow",/);
        expect(read('index.html')).toContain(TOKENS);
        const page = rootVars(style(read('blueprint/index.html')).join('\n'));
        expect(Object.keys(page).length).toBeGreaterThan(10);
        for (const [k, v] of Object.entries(page)) expect(v, `/blueprint/ ${k}`).toBe(t[k]);
    });
    test('the type is Barlow and Barlow Condensed, self-hosted as woff2 under their licence, and both pages preload the first-screen faces', () => {
        for (const f of SHOP_PAGES) {
            const src = read(f);
            const urls = [...style(src).join('\n').matchAll(/src:url\((\/fonts\/[^)]+)\) format\("woff2"\)/g)].map((m) => m[1]).sort();
            expect(urls, f).toEqual(['/fonts/barlow-condensed-latin-700-normal.woff2', '/fonts/barlow-condensed-latin-800-normal.woff2',
                '/fonts/barlow-latin-400-normal.woff2', '/fonts/barlow-latin-700-normal.woff2']);
            for (const u of urls) expect(readFileSync(path.join(ROOT, u)).subarray(0, 4).toString('latin1'), `${u} is not a woff2 file`).toBe('wOF2');
            expect(src, f).toContain('<link rel="preload" href="/fonts/barlow-condensed-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>');
            expect(src, f).toContain('<link rel="preload" href="/fonts/barlow-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>');
        }
        expect(read('fonts/LICENSE-OFL.txt')).toMatch(/Barlow/);
    });
    test('every text, button, hover and focus colour pair meets WCAG AA', () => {
        for (const ground of [t['--bg'], t['--surface']]) {
            for (const ink of ['--fg', '--fg-2', '--mindset-text', '--training-text']) expect(ratio(t[ink], ground), `${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(t['--fg'], ground), 'the focus ring').toBeGreaterThanOrEqual(3);
            expect(ratio(t['--fg-2'], ground), 'the outline of a secondary button').toBeGreaterThanOrEqual(3);
        }
        for (const fill of ['--mindset', '--mindset-hover', '--training', '--training-hover']) {
            expect(ratio(t['--on-accent'], t[fill]), `button text on ${fill}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(ratio(t['--fg'], t['--mindset']), 'off-white on red is the failing pair that pure white button text avoids').toBeLessThan(4.5);
        const store = style(read('index.html')).join('\n'), page = style(read('blueprint/index.html')).join('\n');
        expect(store).toMatch(/\.pbtn\{[^}]*background:var\(--accent\);color:var\(--on-accent\)/);
        expect(store).toContain('a:focus-visible,summary:focus-visible{outline:2px solid var(--fg)');
        expect(page).toMatch(/\.btn\{[^}]*background:var\(--training\);color:var\(--on-accent\)/);
        expect(page).toContain(':focus-visible{outline:2px solid var(--fg)');
    });
    test('text wraps without leaving one word alone on a last line: paragraphs wrap "pretty", headings and centred lines balance', () => {
        const store = style(read('index.html')).join('\n'), page = style(read('blueprint/index.html')).join('\n');
        expect(store).toContain('p{text-wrap:pretty}');
        expect(store).toMatch(/h1,h2,h3\{[^}]*text-wrap:balance/);
        expect(store).toMatch(/\.closing p\{[^}]*text-wrap:balance/);
        expect(page).toContain('p,li{text-wrap:pretty}');
    });
    test('each product keeps its own accent: a red stripe and button for Bedroom Athlete, blue for The Blueprint; cards 8px, buttons 4px', () => {
        const css = style(read('index.html')).join('\n');
        /* The product's whole column, its switcher link and its decision-help box all take the product's accent. */
        expect(css).toContain('.prod,.pnav a,.decide>li{--accent:var(--training);--accent-hover:var(--training-hover);--accent-text:var(--training-text)');
        expect(css).toContain('.prod.mindset,.pnav a.mindset,.decide>li.mindset{--accent:var(--mindset);--accent-hover:var(--mindset-hover);--accent-text:var(--mindset-text)');
        expect(css).toMatch(/\.card\{[^}]*border-top:4px solid var\(--accent\);border-radius:var\(--r-card\)/);
        expect(css).toMatch(/\.pnav a\{[^}]*border-left:4px solid var\(--accent\)/);
        expect(css).toMatch(/\.pbtn\{[^}]*border-radius:var\(--r-btn\)/);
    });
});

describe('links published before the move still land on the offer', () => {
    const root = read('index.html');
    test('/ keeps the password-reset and installed-app forwarder, byte for byte the same as the sales page carries', () => {
        expect(root).toContain(forwarderBlock());
        expect(read('blueprint/index.html')).toContain(forwarderBlock());
        expect(root).toContain("window.location.replace('/app/' + q + h)");
        expect(root.indexOf('isRecovery')).toBeLessThan(root.indexOf("matchMedia('(display-mode: standalone)')"));
    });
    test('/#get and /#look are forwarded to /blueprint/ with the query string kept', () => {
        expect(root).toContain("h==='#get'||h==='#look'");
        expect(root).toContain("window.location.replace('/blueprint/'+(window.location.search||'')+h)");
        expect(read('blueprint/index.html')).toMatch(/id="get"/);
        expect(read('blueprint/index.html')).toMatch(/id="look"/);
    });
});

describe('hidden from the shop, not deleted', () => {
    test('every page that left the shopping experience still exists, and the app, welcome and support pages are untouched', () => {
        for (const p of ['assessment', 'daily', 'research-lab', 'learn', 'last-longer', 'stronger-erections', 'better-sexual-performance',
            'size-enhancement', 'how-it-works', 'whats-inside', 'faq', 'safety', 'support', 'welcome', 'app']) {
            expect(existsSync(path.join(ROOT, p, 'index.html')), `${p} is gone`).toBe(true);
        }
    });
    test('the Worker, its endpoints and the member app were not edited by the storefront', () => {
        /* Guarded by content, not by git: the entry point must still route exactly the endpoints it did, and the app must
           still send a non-member to the Blueprint purchase link, which /#get keeps working. */
        const worker = read('src/worker.js');
        for (const route of ['/api/kofi-webhook', '/api/coach-tee', '/api/stripe-webhook', '/api/create-checkout-session', '/api/checkout-status']) {
            expect(worker).toContain(route);
        }
        expect(read('app/index.html')).toContain("https://theblueprint.site/#get");
    });
});

describe('The Long Game is gone: Bedroom Athlete replaced it', () => {
    /** Every HTML file the site serves: the repository root is the site, less what .assetsignore keeps back. */
    const htmlFiles = (dir = ROOT, out = []) => {
        for (const name of readdirSync(dir)) {
            if (['node_modules', 'tests', 'tools', 'docs', 'supabase', 'functions'].includes(name) || name.startsWith('.')) continue;
            const abs = path.join(dir, name);
            if (statSync(abs).isDirectory()) htmlFiles(abs, out);
            else if (name.endsWith('.html')) out.push(path.relative(ROOT, abs));
        }
        return out;
    };
    test('its page, artwork and catalogue entry are deleted, with no redirect left in its place', () => {
        expect(existsSync(path.join(ROOT, 'long-game'))).toBe(false);
        expect(existsSync(path.join(ROOT, 'img/long-game-cover.jpg'))).toBe(false);
        expect(existsSync(path.join(ROOT, '_redirects'))).toBe(false);
        expect(data.products.map((p) => p.slug)).not.toContain('long-game');
    });
    test('no served page, the sitemap, the catalogue or the generators mention it', () => {
        const files = htmlFiles();
        expect(files).toContain('index.html');
        expect(files).toContain('blueprint/index.html');
        expect(files.length).toBeGreaterThanOrEqual(30);
        for (const f of [...files, 'sitemap.xml', 'robots.txt', 'tools/storefront/products.json', 'tools/build-storefront.mjs', 'tools/og-card.mjs', 'src/worker.js']) {
            expect(read(f), f).not.toMatch(/long[- ]?game/i);
        }
    });
});

describe('the Blueprint product page keeps its checkout and loses the funnels', () => {
    const page = read('blueprint/index.html');
    test('the embedded Stripe checkout, price and mount are still there', () => {
        expect(page).toContain('id="checkout-mount"');
        expect(page).toContain("fetch('/api/create-checkout-session'");
        expect(page).toContain('id="buy-onsite"');
    });
    test('its canonical is /blueprint/, and its header is the storefront header with a buy button', () => {
        expect(page).toContain('<link rel="canonical" href="https://theblueprint.site/blueprint/">');
        expect(page).toContain(headerHtml(data, { buy: true }));
        expect(page).toContain('<a class="st-buy" href="#get">Get The Blueprint, $99</a>');
        expect(page).not.toContain('SITE-NAV');
    });
});

describe('reviews: simple, honest, private', () => {
    const brand = data.brand;
    test('every product page on this site offers a way to review it, addressed to the contact email, naming the product', () => {
        for (const f of SHOP_PAGES.filter((x) => x !== 'index.html')) {
            const src = read(f);
            const m = src.match(/href="(mailto:[^"]*subject=Review[^"]*)"/);
            expect(m, `${f} has no review link`).not.toBeNull();
            expect(m[1].startsWith(`mailto:${brand.contactEmail}?subject=`)).toBe(true);
        }
        const url = reviewMailto(bp, brand);
        expect(decodeURIComponent(url)).toContain('Review: The Blueprint');
        const body = decodeURIComponent(url.split('body=')[1]);
        for (const need of ['Product: The Blueprint', 'Star rating (1 to 5)', 'My review', 'Name to show', 'Anonymous', 'permission to publish', 'never published']) expect(body).toContain(need);
    });
    test('with no reviews there is no reviews heading, no stars and no rating: only a small invitation', () => {
        const html = reviewsHtml(bp, [], brand);
        expect(html).not.toMatch(/<section|<h2|rv-stars|out of 5/);
        expect(html).toContain('Write a review');
        expect(reviewsFile).toEqual(reviewsFile.filter((r) => r.permission === true));   // nothing unapproved is ever committed
    });
    test('a review shows its stars, text, display name and a qualifier, and escapes everything', () => {
        const html = reviewsHtml(bp, [goodReview({ text: 'Great <script>alert(1)</script> & more text', name: 'A "B" <i>' })], brand);
        expect(html).toContain('<h2 id="reviews-h">Reviews</h2>');
        expect(html).toContain('role="img" aria-label="5 out of 5 stars"');
        expect(html).toMatch(/individual experiences, not a prediction/);
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<i>');
    });
    test(`an average appears only from ${AGGREGATE_MIN} reviews, and only the reviews of that product are counted`, () => {
        const four = Array.from({ length: 4 }, () => goodReview({ stars: 4 }));
        expect(reviewsHtml(bp, four, brand)).not.toContain('out of 5</b>');
        const five = [...four, goodReview({ stars: 5 })];
        expect(reviewsHtml(bp, five, brand)).toContain('<b>4.2 out of 5</b> from 5 reviews');
        expect(reviewsHtml(ba, five, brand)).not.toContain('Reviews</h2>');
    });
    test('a page never calls anything a verified purchase, because nothing here verifies one', () => {
        for (const f of SHOP_PAGES) expect(read(f), f).not.toMatch(/verified (purchase|buyer|customer|owner)/i);
        expect(() => validateReviews([goodReview({ verified: true })], data.products)).toThrow(/verified/);
    });
    test('validation refuses a review without permission, with a bad rating, with an address or link in it, or for a product with no page here', () => {
        const bad = [
            goodReview({ permission: false }), goodReview({ permission: undefined }), goodReview({ stars: 0 }), goodReview({ stars: 6 }), goodReview({ stars: 4.5 }),
            goodReview({ text: 'short' }), goodReview({ name: '' }), goodReview({ name: 'me@example.com' }), goodReview({ text: 'write me at a@b.co please thanks' }),
            goodReview({ name: 'see https://x.test' }), goodReview({ product: 'nope' }), goodReview({ product: 'bedroom-athlete' }),
        ];
        for (const r of bad) expect(() => validateReviews([r], data.products), JSON.stringify(r)).toThrow();
        expect(() => validateReviews([goodReview()], data.products)).not.toThrow();
    });
});

describe('link previews are current', () => {
    test('og-card.jpg, og-store.jpg and og-blueprint.jpg are 1200 by 630', () => {
        for (const f of ['og-card.jpg', 'og-store.jpg', 'og-blueprint.jpg']) expect(jpegSize(`img/${f}`), f).toEqual({ w: 1200, h: 630 });
    });
    test('/ and /blueprint/ each point at their own described preview, and neither preview prints a price', () => {
        expect(read('index.html')).toContain('<meta property="og:image" content="https://theblueprint.site/img/og-store.jpg">');
        expect(read('blueprint/index.html')).toContain('<meta property="og:image" content="https://theblueprint.site/img/og-blueprint.jpg">');
        for (const f of SHOP_PAGES) expect(read(f), f).toMatch(/<meta property="og:image:alt" content="[^"]{30,}">/);
        /* A platform keeps a preview image for weeks, so a price printed on one would outlive a price change. */
        const gen = read('tools/og-card.mjs');
        for (const file of ['og-store.jpg', 'og-blueprint.jpg']) {
            const block = gen.slice(gen.indexOf(`file: '${file}'`)).split(/\n {2}\{ file:|\n\];/)[0];
            expect(block.length, file).toBeGreaterThan(200);
            expect(block, `${file} prints a price`).not.toMatch(/\$\d/);
        }
    });
    test('no served page quotes the old $30 price in its meta or visible text', () => {
        for (const f of SHOP_PAGES) expect(read(f), f).not.toMatch(/\$30\b/);
    });
});

describe('The First 90: Bedroom Athlete Training Camp, the compact roadmap before the offers and the detailed phases after them', () => {
    const home = read('index.html');
    /* Two pieces on one page: the roadmap above the offers (title, opening, route, the link to the detail, the roles, updates) and the detailed phases after them. */
    const topOf = (src) => src.match(/<section class="camp" id="training-camp"[\s\S]*?<\/section>/)[0];
    const detailOf = (src) => src.match(/<section class="sec camp-more" id="training-camp-detail"[\s\S]*?<\/section>/)[0];
    const top = topOf(home);
    const detail = detailOf(home);
    const camp = top + detail;   // the whole feature, for every check that does not care which side of the offers a piece is on
    const topText = visible(`<body>${top}</body>`);
    const detailText = visible(`<body>${detail}</body>`);
    const campText = `${topText} ${detailText}`;
    const on = buildAll({ ...data, completeTeam: { ...data.completeTeam, enabled: true } }).files;
    const off = buildAll(OFF).files;
    const campOf = (src) => topOf(src) + detailOf(src);
    const stripOf = (c) => c.match(/<ul class="camp-team[\s\S]*?<\/ul>/)[0];

    /* What each sign says, and which coach prepares it. Physical signs are The Blueprint's; the book is the mindset coach;
       "Both" are the ones the two coaches cover together. A physical outcome is never tagged as the book's alone. */
    const SIGNS = [
        ['Better hip mobility, and possibly more comfortable movement during sex.', 'body'],
        ['Noticing less unnecessary pelvic tension.', 'body'],
        ['Greater awareness of your breathing and arousal.', 'both'],
        ['An easier time relaxing your body and calming your mind.', 'body'],
        ['Training gradually becoming a natural part of your day.', 'mind'],
        ['Firmer or more consistent erections, for some men.', 'body'],
        ['Better breathing and more physical ease during sex.', 'body'],
        ["Greater awareness of when you're approaching the point of no return.", 'both'],
        ['An improved ability to slow down, relax and regain control.', 'both'],
        ['More consistency in your daily training habits.', 'mind'],
        ['Improved stamina and freedom of movement.', 'body'],
        ['Greater ejaculatory control, which may help some men last longer.', 'both'],
        ['More confidence in your erections.', 'mind'],
        ['Less performance anxiety and a greater ability to stay present.', 'mind'],
        ['A better understanding of when your body needs training, relaxation or recovery.', 'body'],
    ];
    const cardOf = (n) => camp.match(new RegExp(`<li class="phase ph${n}">[\\s\\S]*?</li>\\s*(?=<li class="phase|</ol>)`))[0];

    test('says the approved words in order: above the offers the title, opening, route, link, roles and updates; after them the key, each phase and its signs, and the note', () => {
        expect(top).toContain('<h2 id="camp-h">The First 90: Bedroom Athlete Training Camp</h2>');
        const inOrder = [
            'Skip to the offers',
            'Welcome to Day 1 of Training Camp.',
            "You've spent enough time searching for ways to improve your performance in the bedroom. Now it's time to start applying what you've learned.",
            'Give yourself 90 intentional days. Choose your coaching team and start preparing with purpose.',
            'YOU ARE HERE · DAY 1',
            'Days 1–30', 'Establish Your Foundation', "Build the discipline to stay consistent, even on days you don't feel motivated.", 'Day 30',
            'Days 31–60', 'Find Your Rhythm', 'Learn how your body responds to different habits.', 'Day 60',
            'Days 61–90', 'Build Your Game', 'See how your preparation is carrying over into the bedroom.', 'Day 90',
            'Beyond Day 90', 'Stay Game Ready', 'Training Camp is the beginning, not the finish line.',
            'Explore the detailed phases',
            'Your coaching team',
            "Your training doesn't stand still, and neither do we.",
            "As your coach, I'm continually looking for ways to improve how you learn, train and understand your progress. Your one-time purchase includes future updates.",
        ];
        const check = (text, list) => {
            let at = -1;
            for (const t of list) {
                const i = text.indexOf(t, at + 1);
                expect(i, `missing or out of order: ${t}`).toBeGreaterThan(at);
                at = i;
            }
        };
        check(topText, inOrder);
        const afterTheOffers = [
            "The first 90 days build a foundation for ongoing development and maintenance, not a deadline for achieving results. Signs of progress may appear earlier or later than the phase where they're listed.",
            'Mindset', 'Bedroom Athlete, your mindset coach.', 'Physical', 'The Blueprint, your physical training coach.',
            'Mind and body together. Each coach covers their own side; the Complete Coaching Team brings both together.',
            'Days 1–30', 'Establish Your Foundation',
            "The first 30 days may be the toughest. You're learning to manage your time, make training a priority and stay consistent, even on days when you don't feel motivated. You're not just developing your sexual abilities. You're developing the discipline to maintain them.",
            'Possible signs of progress to look for', ...SIGNS.slice(0, 5).map((x) => x[0]),
            'The goal of your first 30 days is progress, not perfection.',
            'Days 31–60', 'Find Your Rhythm',
            "Your preparation is becoming more familiar. You're learning how your body responds to different habits, how to manage physical tension and how to recognize rising arousal before it becomes difficult to control.",
            'Possible signs of progress to look for', ...SIGNS.slice(5, 10).map((x) => x[0]),
            'Days 61–90', 'Build Your Game',
            "Now it's time to evaluate how your mental and physical preparation is carrying over into the bedroom. You're developing a better understanding of your body, what works for you and how to prepare yourself with intention.",
            'Possible signs of progress to look for', ...SIGNS.slice(10).map((x) => x[0]),
            'Beyond Day 90', 'Stay Game Ready',
            "Training Camp is the beginning, not the finish line. Continue practicing the principles, developing your sexual abilities and maintaining the habits that support your performance.",
            'The Bedroom Athlete mentality is a lifestyle.',
            'A note on progress',
            'Individual progress varies. These are possible signs to look for, not promises or deadlines, and they can show up sooner, later or not at all. Persistent sexual-health concerns, such as ongoing erection or ejaculation difficulty, pain or pelvic symptoms, deserve evaluation by a healthcare professional.',
        ];
        check(detailText, ['Inside each phase', ...afterTheOffers]);
    });
    test('the compact roadmap sits inside the team section before the offers; the detailed phases come after all three offers; neither is on any other page', () => {
        const order = ["And just like the greats, you don't have to figure everything out on your own.", 'id="training-camp"', 'Meet your coaching team.', 'class="pnav"', 'class="cols"',
            'id="bedroom-athlete"', 'id="blueprint"', ...(TEAM_ON ? ['id="complete-team"'] : []), 'id="training-camp-detail"', 'id="which"'].map((t) => home.indexOf(t));
        expect(order.every((i) => i > 0), JSON.stringify(order)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(home.indexOf('id="training-camp"')).toBeGreaterThan(home.indexOf('id="team"'));
        expect(home.indexOf('id="training-camp"')).toBeLessThan(home.indexOf('id="team-h"'));
        /* Above the offers: the route, the link to the detail, the roles, then the word on updates. Nothing else. */
        const inside = ['class="field"', 'class="camp-explore"', 'class="camp-team', 'class="camp-evolve"'].map((t) => top.indexOf(t));
        expect(inside.every((i) => i > 0), JSON.stringify(inside)).toBe(true);
        expect([...inside].sort((a, b) => a - b)).toEqual(inside);
        /* The cards, their signs, the key and the note are not above the offers, and not one sign's words is. */
        expect(top).not.toMatch(/class="phases"|class="phase |class="signs"|class="camp-key"|class="camp-note"|class="tag /);
        for (const [x] of SIGNS) expect(topText, x).not.toContain(x);
        expect(topText).not.toMatch(/Possible signs of progress|A note on progress|Inside each phase/);
        /* After the offers: the heading, the line, the key, the cards, the note. */
        const below = ['id="camp-detail-h"', 'class="camp-intro"', 'class="camp-key"', 'class="phases"', 'class="camp-note"'].map((t) => detail.indexOf(t));
        expect(below.every((i) => i > 0), JSON.stringify(below)).toBe(true);
        expect([...below].sort((a, b) => a - b)).toEqual(below);
        for (const page of ['blueprint/index.html', 'team/index.html']) {
            if (existsSync(path.join(ROOT, page))) expect(read(page), page).not.toMatch(/training-camp|The First 90|class="field"|class="phases"/);
        }
    });
    test('"Skip to the offers" sits directly under the title, and "Explore the detailed phases" sits after the route and lands on the heading of the phases below the offers', () => {
        const skip = '<p class="camp-skip"><a href="#team-h"><span aria-hidden="true">↓</span> Skip to the offers</a></p>';
        expect(camp.split(skip).length - 1).toBe(1);
        expect(top.indexOf(skip)).toBeGreaterThan(top.indexOf('id="camp-h"'));
        expect(top.indexOf(skip)).toBeLessThan(top.indexOf('class="camp-open"'));   // before the opening words, so it is on the first screen after the jump
        const explore = '<p class="camp-explore"><a href="#camp-detail-h"><span aria-hidden="true">↓</span> Explore the detailed phases</a></p>';
        expect(camp.split(explore).length - 1).toBe(1);
        expect(top.indexOf(explore)).toBeGreaterThan(top.indexOf('</ol>'));              // after the route, where a reader has just seen the phases
        expect(top.indexOf(explore)).toBeLessThan(top.indexOf('class="camp-kicker"'));   // and before the roles
        expect(detail).toContain('<h2 class="camp-sub" id="camp-detail-h">Inside each phase</h2>');
        expect(home.match(/id="camp-detail-h"/g)).toHaveLength(1);
        expect(home).toContain('id="team-h"');
    });
    test('the 90 days are a foundation for ongoing development and maintenance, said once in plain words, and never a deadline', () => {
        expect(campText.match(/build a foundation for ongoing development and maintenance, not a deadline for achieving results/g)).toHaveLength(1);
        expect(detailText).toContain('build a foundation for ongoing development and maintenance');
        expect(topText).toContain('Training Camp is the beginning, not the finish line.');   // and the roadmap above the offers says it too
        expect(campText).toContain('Continue practicing the principles, developing your sexual abilities and maintaining the habits that support your performance.');
        expect(campText.match(/deadlines?/gi), 'every mention of a deadline').toHaveLength(2);
        expect([...campText.matchAll(/(not a |not promises or )deadlines?/g)], 'and each says there is not one').toHaveLength(2);
    });
    test('no research citation is on the public storefront: the references live in the pull request, not on the page', () => {
        expect(home).not.toMatch(/pubmed|ncbi|\bPMID\b|doi\.org|\bet al\b|\bPMC\d|systematic review|meta-analysis|randomi[sz]ed|\bRCT\b|\bIIEF\b|Dorey|Pastore|Khera|Gerbild|Myers and Smith|Pyke/i);
        expect(camp).not.toMatch(/<sup|<cite|<blockquote|footnote|\[\d+\]/i);
    });
    test('the marker is on Day 1 for every visitor: one marker, no date, no countdown, nothing stored, no script', () => {
        expect(camp.match(/class="mark-dot"/g)).toHaveLength(1);
        expect(camp).toContain('<span class="mark-t">YOU ARE HERE · DAY 1</span>');
        expect(camp).not.toMatch(/<script|<form|<input|<button|<time|<canvas|<img|<svg|<iframe|data-|onclick|style=/i);
        expect(campText).not.toMatch(/countdown|days? (left|remaining|to go)|streak|xp\b|\btrack(s|ed|ing)?\b|sign in|log in|welcome back/i);
        expect(campText).not.toMatch(/\b20\d\d\b/);
        /* The page has the same two scripts it had (the member forwarder and the old-link redirect); the roadmap added none. */
        expect([...home.matchAll(/<script\b/g)].length).toBe([...read('tools/storefront/forwarder.html').matchAll(/<script\b/g)].length + 1);
    });
    test('the route goes on past Day 90: three checkpoints, the last phase has none, and it ends in an arrow, not a finish line', () => {
        const stops = [...camp.matchAll(/<li class="stop s(\d)">([\s\S]*?)<\/li>/g)].map((m) => ({ n: Number(m[1]), html: m[2] }));
        expect(stops.map((x) => x.n)).toEqual([1, 2, 3, 4]);
        expect(stops.map((x) => (x.html.match(/class="ck-t">(?:<span class="ck-w">Checkpoint · <\/span>)?([^<]+)</) || [])[1])).toEqual(['Day 30', 'Day 60', 'Day 90', undefined]);
        expect(stops[3].html).toContain('Beyond Day 90');
        expect(home).toMatch(/\.s4::after\{[^}]*border-right:3px solid var\(--chalk\)/);
        /* "not the finish line" is the owner's line and says the opposite; any other talk of an ending would be wrong. */
        expect(campText.replace(/not the finish line/gi, '')).not.toMatch(/\b(finish|graduat|complete the program|expires?|ends?)\b/i);
        expect(cardOf(4)).toContain('class="p-run" aria-hidden="true"');   // the fourth card carries the route on, too
    });
    test('each sign is tagged by the coach who prepares it: the body signs are The Blueprint\'s, the mindset ones the book\'s, and no physical sign is the book\'s alone', () => {
        const found = [...camp.matchAll(/<li class="(mind|body|both)"><span class="tag \1">(Mindset|Physical|Both)<\/span><span class="s-t">([^<]+)<\/span><\/li>/g)]
            .map((m) => [m[3].replace(/&#39;|&apos;/g, "'"), m[1], m[2]]);
        expect(found.map((f) => [f[0], f[1]])).toEqual(SIGNS);
        expect(found.map((f) => f[2])).toEqual(SIGNS.map(([, t]) => ({ mind: 'Mindset', body: 'Physical', both: 'Both' })[t]));   // the word is on the page, not just a colour
        const mindOnly = SIGNS.filter(([, t]) => t === 'mind').map(([x]) => x).join(' ');
        expect(mindOnly).not.toMatch(/hip|pelvic|erection firm|firmer|stamina|coordination|movement|ejaculat/i);
        expect(cardOf(1).match(/class="signs"/g)).toHaveLength(1);
        expect(cardOf(4)).not.toMatch(/class="signs"|class="tag/);
        /* The key says who each tag is, and the third never names the bundle when the offer is off. */
        expect(camp).toMatch(/class="camp-key"[\s\S]*?Bedroom Athlete, your mindset coach\.[\s\S]*?The Blueprint, your physical training coach\.[\s\S]*?the Complete Coaching Team brings both together/);
        const offKey = campOf(off.get('index.html')).match(/<ul class="camp-key"[\s\S]*?<\/ul>/)[0];
        expect(visible(`<body>${offKey}</body>`)).toContain('Mind and body together. Each coach covers their own side.');
        expect(visible(`<body>${offKey}</body>`)).not.toMatch(/Complete|\$109/);
    });
    test('the signs are possible indicators, not outcomes or deadlines: hedged where the research is thin, with the note on variation and professional evaluation', () => {
        expect(campText.match(/Possible signs of progress to look for/g)).toHaveLength(3);
        /* Said once, before the cards, in plain words: a sign can come before or after the phase it is listed under. */
        expect(campText.match(/earlier or later than the phase/g)).toHaveLength(1);
        expect(camp.indexOf('earlier or later than the phase')).toBeGreaterThan(camp.indexOf('id="camp-detail-h"'));
        expect(camp.indexOf('earlier or later than the phase')).toBeLessThan(camp.indexOf('class="camp-key"'));
        /* Erections and ejaculation are the two claims with the thinnest, most mixed evidence: each carries its hedge at the point of the claim. */
        expect(campText).toContain('Firmer or more consistent erections, for some men.');
        expect(campText).toContain('Greater ejaculatory control, which may help some men last longer.');
        /* Nothing is fixed to a date, a count or a result, and nothing claims the programme itself has been tested. */
        expect(campText).not.toMatch(/\b(?:(?:within|after|by day|in just|in only)\s+\d+|\d+\s*(?:weeks?|months?)|clinically|proven|proves?|guarantee[sd]?|cures?d?|treats?|treatment|diagnos\w*|restores?d?|permanent\w*|will)\b/i);
        expect(campText).not.toMatch(/\b(always|everyone|every man|all men|never fail)\b/i);
        const note = campText.slice(campText.indexOf('A note on progress'));
        expect(note).toContain('Individual progress varies.');
        expect(note).toContain('not promises or deadlines');
        expect(note).toContain('sooner, later or not at all');
        expect(note).toContain('deserve evaluation by a healthcare professional');
    });
    test('each product supports the journey in the words given: the mindset coach, the physical training coach, both coaches; prices and the saving are the catalogue\'s', () => {
        const itemsOf = (c) => [...stripOf(c).matchAll(/<li class="(mindset|training|both)">([\s\S]*?)<\/li>/g)].map((m) => ({ kind: m[1], text: visible(`<body>${m[2]}</body>`).trim(), href: (m[2].match(/href="([^"]+)"/) || [])[1] }));
        const items = itemsOf(camp);
        expect(items.map((i) => i.kind)).toEqual(TEAM_ON ? ['mindset', 'training', 'both'] : ['mindset', 'training']);
        expect(items[0]).toMatchObject({ href: '#bedroom-athlete' });
        expect(items[0].text).toContain(`Bedroom Athlete ${ba.price} Your mindset coach`);
        expect(items[1]).toMatchObject({ href: '#blueprint' });
        expect(items[1].text).toContain(`The Blueprint ${bp.price} Your physical training coach`);
        expect([ba.price, bp.price]).toEqual(['$29', '$99']);
        const t = bundleOf({ ...data, completeTeam: { ...data.completeTeam, enabled: true } });
        expect([t.price, t.saving]).toEqual(['$109', '$19']);
        const onItems = itemsOf(campOf(on.get('index.html')));
        expect(onItems.map((i) => i.kind)).toEqual(['mindset', 'training', 'both']);
        expect(onItems[2].href).toBe('#complete-team');
        expect(onItems[2].text).toContain('The Complete Coaching Team $109 Both coaches working toward the same philosophy You save $19 over buying them separately');
        for (const i of onItems) expect(on.get('index.html')).toContain(`id="${i.href.slice(1)}"`);   // every link lands on something
    });
    test('with the Complete Coaching Team switched off the roadmap names only the two products, and nothing about a bundle', () => {
        const c = campOf(off.get('index.html'));
        expect([...stripOf(c).matchAll(/<li class="(mindset|training|both)">/g)].map((m) => m[1])).toEqual(['mindset', 'training']);
        expect(c).toContain('class="camp-team n2"');
        expect(visible(`<body>${c}</body>`)).not.toMatch(/Complete|\$109|both coaches|You save|brings both together/i);
    });
    test('purchase buttons, prices and the no-download note are exactly where they were: the roadmap adds links to the offers, not a way to buy', () => {
        expect(camp).not.toMatch(/class="pbtn"|stripe|checkout|<a [^>]*href="(?!#)/i);
        expect([...camp.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]).every((h) => h.startsWith('#'))).toBe(true);
        expect(home.match(/class="access-note"/g)).toHaveLength(4);
        expect(home.split(ACCESS_NOTE).length - 1).toBe(4 + (TEAM_ON ? 1 : 0));
        expect(home.match(/class="pbtn"/g)).toHaveLength(4 + (TEAM_ON ? 1 : 0));
        expect(visible(home)).toContain('Bedroom Athlete $29 · The Blueprint $99');
        expect(camp).not.toMatch(/\$(?!29\b|99\b|109\b|19\b)\d/);   // the only prices on the roadmap are the catalogue's
    });
    test('no figure without a source, no em dash', () => {
        expect(campText).not.toMatch(/\u2014|most popular|%/i);
        expect(campText).not.toMatch(/\b\d+ (out of|in) \d+\b/);
    });
    test('accessible without sight or script: one named region, a heading tree, ordered lists, labelled signs, decoration hidden', () => {
        expect(top).toMatch(/^<section class="camp" id="training-camp" aria-labelledby="camp-h">/);
        expect(detail).toMatch(/^<section class="sec camp-more" id="training-camp-detail" aria-labelledby="camp-detail-h">/);
        expect(top.match(/<h2\b/g)).toHaveLength(1);
        expect(detail.match(/<h2\b/g)).toHaveLength(1);   // "Inside each phase" is a section of its own after the offers
        expect(top.match(/<h3\b/g)).toHaveLength(4);      // the four stops on the route
        expect(detail.match(/<h3\b/g)).toHaveLength(4);   // the four phase cards, one level under their heading
        expect(camp).not.toMatch(/<h4\b/);
        expect(camp).toContain('<ol class="field" aria-label="The First 90 roadmap">');
        expect(camp).toContain('<ol class="phases" aria-labelledby="camp-detail-h">');
        expect(camp.match(/<ol\b/g)).toHaveLength(2);
        for (const n of [1, 2, 3]) expect(camp).toContain(`<ul class="signs" aria-labelledby="signs-${n}">`);
        expect(camp).toContain('<span class="mark-dot" aria-hidden="true"></span>');
        expect(camp).toContain('<ul class="camp-team n' + (TEAM_ON ? '3' : '2') + '" aria-labelledby="camp-team-h">');
        expect(camp).toContain('<span class="ck-w">Checkpoint · </span>');   // the word is there for a screen reader, though the desktop map shows only "Day 30"
        expect(camp).not.toMatch(/tabindex|role="/);
    });
    test('colours: the marker is the only orange, and every pair meets WCAG 2.x', () => {
        const lum = (hex) => { const [r, g, b] = hex.match(/\w\w/g).map((h) => parseInt(h, 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
        expect(ratio('F97316', '0B0E14')).toBeGreaterThanOrEqual(4.5);   // orange on the page: "BEYOND DAY 90"
        expect(ratio('F97316', '141923')).toBeGreaterThanOrEqual(4.5);   // the same label on the fourth card
        expect(ratio('0B0E14', 'F97316')).toBeGreaterThanOrEqual(4.5);   // the marker's label
        expect(ratio('F5F7FA', '141923')).toBeGreaterThanOrEqual(4.5);   // the phase words, the "Both" tag
        expect(ratio('94A3B8', '141923')).toBeGreaterThanOrEqual(4.5);   // the route descriptions, the progress heading
        expect(ratio('94A3B8', '0B0E14')).toBeGreaterThanOrEqual(4.5);   // the key and the note, on the page
        expect(ratio('F87171', '141923')).toBeGreaterThanOrEqual(4.5);   // the "Mindset" tag on a card
        expect(ratio('60A5FA', '141923')).toBeGreaterThanOrEqual(4.5);   // the "Physical" tag on a card
        expect(ratio('F87171', '0B0E14')).toBeGreaterThanOrEqual(4.5);   // the same two in the key
        expect(ratio('60A5FA', '0B0E14')).toBeGreaterThanOrEqual(4.5);
        for (const [name, hex] of [['mindset-text', 'F87171'], ['training-text', '60A5FA']]) expect(home, name).toContain(`--${name}:#${hex}`);
        /* The route (#F5F7FA at .62 over the field) must reach 3:1 as a graphic. */
        const blend = Math.round(0.62 * 0xF5 + 0.38 * 0x14).toString(16).padStart(2, '0') + Math.round(0.62 * 0xF7 + 0.38 * 0x19).toString(16).padStart(2, '0') + Math.round(0.62 * 0xFA + 0.38 * 0x23).toString(16).padStart(2, '0');
        expect(ratio(blend, '141923')).toBeGreaterThanOrEqual(3);
        expect(home.match(/#F97316|249,115,22/gi).length).toBeGreaterThan(0);
        for (const page of ['blueprint/index.html']) expect(read(page)).not.toMatch(/#F97316/i);
    });
    test('it is light: no image, no script, no request; the words the owner asked for add under 9 KB gzipped to a page that was 44 KB before', () => {
        const c = data.brand.trainingCamp;
        const without = renderStorefront({ ...data, brand: { ...data.brand, trainingCamp: { ...c, heading: 'x', opening: ['x'], phases: [{ days: 'a', title: 'b', text: 'c', lead: 'd' }], key: [{ tag: 'mind', text: 'x' }], team: [], evolve: ['x'] } } });
        const added = gzipSync(home).length - gzipSync(without).length;
        expect(added).toBeLessThan(9 * 1024);
        expect(camp).not.toMatch(/https?:\/\//);
    });
    test('the generator refuses a roadmap that would end the route, lose a checkpoint, leave a sign untagged or a phase without words', () => {
        const c = data.brand.trainingCamp;
        const build = (over) => trainingCampHtml({ ...c, ...over }, data.products, null);
        expect(() => build({ phases: c.phases.map((p, i) => (i === 3 ? { ...p, checkpoint: 'Day 120' } : p)) })).toThrow(/route runs on/);
        expect(() => build({ phases: c.phases.map((p, i) => (i === 1 ? { ...p, checkpoint: undefined } : p)) })).toThrow(/route runs on/);
        expect(() => build({ marker: '' })).toThrow(/marker is missing/);
        expect(() => build({ explore: '' })).toThrow(/explore is missing/);
        expect(() => trainingCampDetailHtml({ ...c, note: undefined }, null)).toThrow(/note is missing/);
        expect(() => trainingCampDetailHtml({ ...c, phases: c.phases.map((p, i) => (i === 0 ? { ...p, signs: [{ tag: 'guaranteed', text: 'x' }] } : p)) }, null)).toThrow(/known tag/);
        expect(() => build({ note: undefined })).toThrow(/note is missing/);
        expect(() => build({ phases: c.phases.map((p, i) => (i === 0 ? { ...p, lead: '' } : p)) })).toThrow(/phase 1: lead is missing/);
        expect(() => build({ phases: c.phases.map((p, i) => (i === 0 ? { ...p, signs: [{ tag: 'guaranteed', text: 'x' }] } : p)) })).toThrow(/known tag/);
        expect(() => build({ key: [{ tag: 'nobody', text: 'x' }] })).toThrow(/known tag/);
    });
});
