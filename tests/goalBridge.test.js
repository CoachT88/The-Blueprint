/**
 * Four goals, four pathways, and no claim the app cannot keep.
 *
 * The relevance gap this closes: a man read about his own concern on a hub
 * page and then met the same generic sentence everyone else met, leaving him
 * to work out for himself what $99 bought for the thing he came for.
 *
 * Two kinds of assertion here, and the second is the one that matters.
 * Structure, so a pathway cannot quietly break: four homepage choices, four
 * anchors that exist, four hubs that point at the right one. And TRUTH, so a
 * pathway cannot quietly start selling something that is not there. Each
 * bridge has to carry a limitation, the erection section has to keep saying
 * there is no erection quality session, and the whole page is checked against
 * the capability claims that are forbidden while #177 and #180 are open.
 *
 * Every capability sentence in those sections was verified against
 * app/index.html before it was written:
 *
 *   EQ rating 1 to 10, optional        app/index.html eq-checkin-btns
 *   EQ chart and weekly trend note     eq-chart, the EQ trend line
 *   pelvic screening gates contraction PELVIC_SCREEN_QUESTIONS, tight profile
 *   stop and start stamina session     ROUTINES.stamina Edging, Controlled Hold
 *   manual length and girth routines   ROUTINES.length, ROUTINES.girth
 *   BPEL and MSEG with charts          input-bpel, input-mseg, bpel-chart
 *   a combined week with rest in it    GOALS.all.schedule
 *   the week calendar is editable      the weekly editor on the HQ
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';

const home = readFileSync('blueprint/index.html', 'utf8');
const product = readFileSync('whats-inside/index.html', 'utf8');
const productMain = product.slice(product.indexOf('<main class="wrap">'), product.indexOf('</main>'));

/* THE LAUNCH GATE. Whether the page must describe the new Erection Quality
   programme is decided by one thing: the flag the app ships. While it is false
   the page keeps its current, true copy and must not advertise anything new.
   Once it is true the page must carry the activation copy in tools/launch/.
   Flipping the flag without applying the copy, or applying the copy without
   flipping the flag, fails here. See tools/launch/apply-eq-website-copy.mjs. */
const appSrc = readFileSync('app/index.html', 'utf8');
const EQ_LIVE = /^let EQ_SESSIONS_ENABLED\s*=\s*true\b/m.test(appSrc);
const LIVE_BRIDGE = readFileSync('tools/launch/eq-bridge.live.html', 'utf8');
const LIVE_HUB_READING = readFileSync('tools/launch/eq-hub-reading.live.html', 'utf8');
const hubPage = readFileSync('stronger-erections/index.html', 'utf8');

/* Capabilities that are forbidden everywhere on the page, in either state. */
const FORBIDDEN_CLAIMS = [
    /five (meaningful )?activity days/i,
    /support[- ]only day/i,
    /daily (erection quality|EQ) (plan|schedule|programme|program)/i,
    /clinically (validated|reviewed|approved)/i,
    /doctor[- ]approved/i,
    /\bcures?\b/i,
    /permanent (gains|increase)/i,
    /* An AFFIRMATIVE guarantee only. The bare word is not the
    problem: the page already carries "No exercise or technique
    can guarantee changes", which is the sentence we want to keep,
    and a pattern that forbade the word would have deleted the
    disclaimer to satisfy the test. */
    /\b(we|it|the app|this) guarantees?\b/i,
    /\bguaranteed (results|gains|growth|outcome)/i,
];

const whyAt = home.indexOf('<section id="why">');
const why = whyAt < 0 ? '' : home.slice(whyAt, home.indexOf('</section>', whyAt));

/** One bridge block, by anchor id. */
const bridge = id => {
    const start = productMain.indexOf(`<div class="goal-bridge" id="${id}">`);
    expect(start, `#${id} must exist`).toBeGreaterThanOrEqual(0);
    return productMain.slice(start, productMain.indexOf('</div>', start));
};

const visible = html => html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&middot;/g, '·').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

/* intent -> the hub a man reads for free, and the anchor he lands on. */
const PATHS = [
    { goal: 'erections', hub: 'stronger-erections/index.html', anchor: 'for-erections', minFree: 3 },
    { goal: 'stamina',   hub: 'last-longer/index.html',        anchor: 'for-stamina',   minFree: 3 },
    /* Size is a research page rather than a list of guides: its free value
       is the report itself, which is why its link count is lower and why
       the test below also checks the report is still there. A flat
       threshold across all four would have been a number chosen to pass. */
    { goal: 'size',      hub: 'size-enhancement/index.html',   anchor: 'for-size',      minFree: 2 },
    { goal: 'combined',  hub: 'better-sexual-performance/index.html', anchor: 'for-multiple-goals', minFree: 3 },
];

describe('the goal picker is no longer part of the public shopping experience', () => {
    /* The storefront decision replaced the goal cards on the sales page with a plain product page. The four goal hubs, the
       assessment and the bridges on /whats-inside/ are unchanged and still reachable by URL; only the picker is gone. */
    test('the sales page carries no goal cards and no #why section', () => {
        expect(why).toBe('');
        expect(home).not.toContain('class="card goal"');
        expect(home).not.toContain('<section id="why">');
    });

    test('the four hubs and the multiple-goals bridge still exist at their routes', () => {
        for (const hub of ['last-longer', 'stronger-erections', 'size-enhancement', 'better-sexual-performance']) {
            expect(readFileSync(`${hub}/index.html`, 'utf8').length, `${hub} is gone`).toBeGreaterThan(1000);
        }
        expect(productMain).toContain('id="for-multiple-goals"');
    });
});

describe('every pathway reaches its own goal, for free first', () => {
    test.each(PATHS)('$goal: the hub points at its anchor and keeps its free guides', ({ hub, anchor, minFree }) => {
        const src = readFileSync(hub, 'utf8');
        expect(src, `${hub} must bridge to #${anchor}`).toContain(`href="/whats-inside/#${anchor}"`);
        /* THE FREE READING IS STILL REACHABLE FROM THE BODY, measured in
           <main> rather than anywhere on the page. The first version of this
           matched any internal link and was therefore satisfied by the
           footer, which every page has: it would have passed on a hub
           stripped of every guide it exists to offer. */
        const main = src.slice(src.indexOf('<main'), src.indexOf('</main>'));
        const free = [...main.matchAll(/href="(\/[a-z0-9-]*\/)"/g)].map(m => m[1])
            .filter(h => !['/whats-inside/', '/#get', '/learn/'].includes(h));
        expect(new Set(free).size, `${hub} offers no free reading in its body`)
            .toBeGreaterThanOrEqual(minFree);
        if (hub.startsWith('size-enhancement')) {
            /* Its free value is the report, so the report has to survive the
               bridge rather than the bridge replacing it. */
            expect(main).toContain('Last reviewed:');
            expect(main).toMatch(/community reports|what their own logs|members report/i);
        }
        /* No answer, concern or intent is carried in a query string. */
        expect(src).not.toMatch(/href="\/whats-inside\/\?/);
    });

    test.each(PATHS)('$goal: its anchor exists on the product page', ({ anchor }) => {
        expect(productMain).toContain(`id="${anchor}"`);
    });

    test('the four anchors are the only goal bridges, and each is scrolled clear of the sticky header', () => {
        expect((productMain.match(/class="goal-bridge"/g) || [])).toHaveLength(4);
        expect(product).toContain('#for-your-goal,.goal-bridge{scroll-margin-top:76px}');
    });

    test('nothing in the pathway stores, sends or encodes what he chose', () => {
        /* The whole mechanism is anchors. If a future change reaches for
           localStorage, a query parameter or an analytics call to carry the
           intent, this fails and the privacy promise is re-examined first. */
        const added = productMain.slice(productMain.indexOf('<section id="for-your-goal">'),
                                        productMain.indexOf('<h2>Your training tools</h2>'));
        for (const forbidden of ['localStorage', 'sessionStorage', 'fetch(', 'gtag', 'dataLayer', '?goal=', 'onclick']) {
            expect(added, `${forbidden} has no place in a navigation choice`).not.toContain(forbidden);
        }
        expect(added).not.toContain('<script');
    });
});

/* The three goals the page currently invites a purchase on. Erections is
   deliberately not among them; see the held-offer test below. */
const SELLING = EQ_LIVE
    ? ['for-stamina', 'for-size', 'for-multiple-goals', 'for-erections']
    : ['for-stamina', 'for-size', 'for-multiple-goals'];

describe('each bridge says what is there, then the most useful thing against it', () => {
    test.each(PATHS.map(p => p.anchor))('%s carries a recognition line, a limit and a free way out', anchor => {
        const b = bridge(anchor);
        expect(b, 'his own words first').toContain('class="recognition"');
        expect(b, 'what is actually in the app').toContain('What is actually in the app');
        expect(b, 'the honest limit').toContain('The honest limit');
        /* The free route, so reading is never the thing he pays for. */
        expect(visible(b)).toMatch(/read first/i);
        expect(b).toMatch(/<a href="\/[a-z-]+\/"/);
    });

    test.each(SELLING)('%s offers exactly one secondary purchase action', anchor => {
        const b = bridge(anchor);
        /* SECONDARY, deliberately. tests/pageTemplate.test.js caps a page at
           two primary actions, on the grounds that three is a page that has
           not decided what it wants, and four goal buttons plus the page's
           own two broke it. The rule was right and the fix is the honest one
           rather than a looser cap: inside a goal section the offer is an
           option beside the free reading, not the thrust of the page, which
           is also what the issue asked for by calling it optional. */
        expect((b.match(/class="cta"/g) || []), 'a bridge must not add a primary action').toHaveLength(0);
        expect((b.match(/class="cta secondary"/g) || [])).toHaveLength(1);
        expect(b).toContain('href="/#get"');
        expect(visible(b)).toContain('$99 once');
        expect(visible(b)).toMatch(/One payment, no subscription/);
    });

    test.skipIf(EQ_LIVE)('the erection section tells a buyer the week the goal schedules', () => {
        /* THE P0 FROM #177, AND THE PART THE FIRST DRAFT MISSED.
           Saying only that no erection-quality session exists left a man free
           to assume the goal therefore schedules nothing he did not ask for,
           and it used to schedule a length day. The goal-based weekly
           templates removed that length day: GOALS.eq.schedule is now three
           stamina sessions, Monday, Wednesday and Friday. A purchase decision
           made without the actual mix is not an informed one, so the page
           states it, and states that days cannot be swapped. */
        const b = visible(bridge('for-erections'));
        expect(b).toMatch(/no erection quality session type/i);
        expect(b).toMatch(/three stamina sessions a week, on Monday, Wednesday and Friday/i);
        expect(b).not.toMatch(/length session/i);
        expect(b).toMatch(/cannot currently be swapped/i);
        expect(b).toMatch(/treats erectile dysfunction/i);
        expect(b).toMatch(/medical assessment/i);
        /* What it does claim is the tracking, which is real. */
        expect(b).toMatch(/1 to 10/);
        expect(b).toMatch(/charts/i);
    });

    test.skipIf(EQ_LIVE)('THE ERECTION GOAL MAKES NO PURCHASE INVITATION WHILE THE MISMATCH IS OPEN', () => {
        /* The owner's review pre-authorised this: "If a concise, truthful
           explanation cannot coexist with the offer, hold the EQ-specific
           direct purchase invitation until #177 addresses the mismatch."

           The condition turned out to be met, and only after the second
           pass. The goal scheduled a length session then, and the day-editing
           escape I first offered as the remedy does not exist for anyone on
           authoritative plans. The weekly templates have since removed that
           length session; the hold itself is the owner's decision and stays
           until it is lifted deliberately, so the section still ends in free
           reading.

           ONE LINE TO REVERSE. Restoring the CTA means adding the anchor
           back and moving this anchor into SELLING. The page's own two
           purchase actions are untouched, so the app is still for sale. */
        const b = bridge('for-erections');
        expect(b, 'the held offer came back without a decision').not.toContain('href="/#get"');
        expect(b).not.toMatch(/class="cta/);
        expect(visible(b)).toMatch(/not asking you to buy on this goal yet/i);
        expect(visible(b)).toMatch(/under review/i);
        /* And he is told the app is still purchasable, so the hold reads as
           candour about one goal rather than the product being unavailable. */
        expect(visible(b)).toMatch(/still for sale/i);
    });

    test('the pelvic screener is described as a precaution, never a diagnosis', () => {
        /* Six yes/no questions and a 3-yes threshold cannot establish muscle
           tone, so the page may say what the check DOES, and may not say
           what the man's body IS. The earlier draft asserted that a tight
           pelvic floor is made worse by contraction work, which is a
           clinical claim applied to an individual the app has not examined. */
        const b = visible(bridge('for-erections'));
        expect(b).toMatch(/not a diagnosis/i);
        expect(b).toMatch(/professional evaluation/i);
        expect(b).toMatch(/helps the app decide/i);
        expect(b).not.toMatch(/made worse by/i);
        expect(b).not.toMatch(/\bdiagnoses\b|\bdetects\b|\bmeasures your (tone|muscle)/i);
    });

    test('the size section does not turn community reports into evidence', () => {
        const b = visible(bridge('for-size'));
        expect(b).toMatch(/No manual method has established evidence/i);
        expect(b).toMatch(/reports, not proof/i);
        expect(b).toMatch(/injury and scarring/i);
        /* An EVIDENCE limit, not a promise about how the app behaves. The
           first draft said the app would never tell you to use more force or
           train more often, which is not verifiable: difficulty tiers change
           sets and durations, and the manual instructions carry explicit
           force percentages such as "60-70% force at pubic bone ligament".
           What is true is that no force, frequency or dose is established. */
        expect(b).toMatch(/no established safe or effective force, frequency or dose/i);
        expect(b).toMatch(/more intensity is not evidence of a better result/i);
        expect(b).not.toMatch(/will not tell you to use more force/i);
        expect(b).not.toMatch(/\binches\b/i);
    });

    test('the stamina section promises practice, not a cure', () => {
        const b = visible(bridge('for-stamina'));
        expect(b).toMatch(/weak and inconsistent/i);
        expect(b).toMatch(/cannot promise/i);
        expect(b).toMatch(/clinician/i);
    });

    test('the combined section does not announce the unshipped schedule', () => {
        /* #180 and #177 are open. The combined section does not describe a
           validated week or an independent EQ support day, and it does not
           announce the activity-day count either: none of them is a claim
           this section is the place to make. */
        const b = visible(bridge('for-multiple-goals'));
        expect(b).toMatch(/not a fifth kind of training/i);
        expect(b).toMatch(/does not add a separate erection quality session/i);
        expect(b).toMatch(/recovery and realistic expectations/i);
        /* No prediction about how this customer will behave. The draft said
           it was the easiest goal to fall behind on, which is a guess about
           him rather than a fact about the app, and it argues against the
           thing it is describing. */
        expect(b).not.toMatch(/fall behind|most work of the four/i);
    });

    test('and no goal section predicts what the customer will do', () => {
        for (const p of PATHS) {
            const b = visible(bridge(p.anchor));
            expect(b, `${p.anchor} predicts behaviour`)
                .not.toMatch(/you will (probably|likely|struggle|give up|fail)/i);
        }
    });

    test('a direct visitor can skip to his own goal without scrolling all four', () => {
        /* Skimmability answered with four anchors that already exist, so no
           limitation is collapsed, shortened or put behind a click. */
        const jump = productMain.slice(productMain.indexOf('class="muted jump"'),
                                       productMain.indexOf('class="goal-bridge"'));
        for (const p of PATHS) expect(jump).toContain(`href="#${p.anchor}"`);
    });

    test('NO UNSHIPPED CAPABILITY IS CLAIMED ANYWHERE ON THE PAGE', () => {
        const copy = visible(productMain);
        for (const claim of FORBIDDEN_CLAIMS) {
            expect(copy, `forbidden claim ${claim}`).not.toMatch(claim);
        }
    });

    test('the price stays one price, and the existing purchase actions are untouched', () => {
        /* The bridge CTAs are deliberately labelled differently from the two
           established ones, so the existing coupling test keeps its exact
           count instead of being loosened to accommodate this work. */
        expect(productMain.split('<a class="cta" href="/#get">Get The Blueprint, $99</a>')).toHaveLength(3);
        /* Two page-level actions plus three selling goals. Five, not six,
           because the erection goal's invitation is held. */
        expect((productMain.match(/href="\/#get"/g) || [])).toHaveLength(EQ_LIVE ? 6 : 5);
        /* The page's two primary actions, and only two, which is the ceiling
           tests/pageTemplate.test.js enforces across every public page. */
        expect((productMain.match(/<a class="(?:cta|btn|daily-cta)"/g) || [])).toHaveLength(2);
        const copy = visible(productMain);
        expect(copy).not.toMatch(/\$49|\$69|\$149/);
        expect(copy).not.toMatch(/\/mo\b|per month|monthly|subscription fee/i);
    });

    test('no em dashes in the new copy', () => {
        const added = productMain.slice(productMain.indexOf('<section id="for-your-goal">'),
                                        productMain.indexOf('<h2>Your training tools</h2>'));
        for (const ch of ['—', '–', '⸺', '⸻', '&mdash;', '&ndash;']) {
            expect(added.includes(ch), `${JSON.stringify(ch)} appears`).toBe(false);
        }
    });
});

describe('THE PAGE IS CHECKED AGAINST THE APP, NOT AGAINST ITSELF', () => {
    /* Marketing copy goes stale silently. Every sentence in these sections
       was verified against app/index.html by hand once, and a hand check
       expires the moment someone edits a schedule. These tests read the app
       and fail when the page stops describing it, which is the same drift
       that produced a false safety finding in #177: three surfaces
       describing one thing, two of them stale.

       A failure here usually means THE COPY needs updating, not that the app
       change was wrong. */
    const app = readFileSync('app/index.html', 'utf8');
    const slotSrc = readFileSync('src/scheduleSlot.js', 'utf8');

    const goalSchedule = key => {
        const m = app.match(new RegExp(`\\n\\s{4}${key}:\\s*\\{[\\s\\S]{0,400}?schedule:\\s*\\[([^\\]]+)\\]`));
        expect(m, `GOALS.${key}.schedule must be readable`).not.toBeNull();
        return m[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));
    };
    const count = (arr, t) => arr.filter(x => x === t).length;

    test.skipIf(EQ_LIVE)('the erection section states the real GOALS.eq week', () => {
        const eq = goalSchedule('eq');
        const why = 'GOALS.eq.schedule changed; rewrite the #for-erections day mix to match';
        expect(count(eq, 'stamina'), why).toBe(3);
        expect(count(eq, 'length'), why).toBe(0);
        expect(count(eq, 'girth'), why).toBe(0);
        const days = eq.flatMap((t, i) => t === 'stamina'
            ? [['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]] : []);
        expect(days, why).toEqual(['Monday', 'Wednesday', 'Friday']);
        expect(visible(bridge('for-erections'))).toMatch(/three stamina sessions a week, on Monday, Wednesday and Friday/i);
    });

    test.skipIf(EQ_LIVE)('and the claim that no erection quality session type exists is still true', () => {
        const m = slotSrc.match(/LEGACY_PRIMARY_TYPES = Object\.freeze\(\[([^\]]+)\]/);
        expect(m, 'LEGACY_PRIMARY_TYPES must be readable').not.toBeNull();
        expect(m[1], 'an EQ session type now exists; the page says it does not')
            .not.toMatch(/\beq\b|erection/i);
    });

    test('the size section names routines the app actually ships', () => {
        for (const title of ['Directional Pulls', 'V-Stretch', 'Wet Jelq', 'Uli']) {
            expect(app, `${title} is named on the page but not in ROUTINES`).toContain(`title:'${title}`);
        }
        const b = visible(bridge('for-size'));
        for (const phrase of ['directional stretching', 'V stretch', 'wet jelq', 'Uli clamp']) {
            expect(b.toLowerCase()).toContain(phrase.toLowerCase());
        }
    });

    test('the page never promises day editing, because the app withdrew it', () => {
        /* THE HOLE THE SECOND PASS LEFT. The first fix for the EQ mismatch
           told a buyer he could change any day from the week calendar.
           openDayModal() hides the day types whenever onAuthoritativePlans()
           is true, which is every member who has a programme key, and the
           app's own comment calls it "a withdrawn feature, not a finished
           one". The remedy was fiction for exactly the reader it addressed. */
        expect(app, 'the lock must still exist for this rule to be needed')
            .toMatch(/const locked=onAuthoritativePlans\(\)/);
        expect(app).toContain('Your week is set by your program now.');
        const copy = visible(productMain);
        for (const claim of [
            /week calendar lets you change/i,
            /change any day/i,
            /swap (that|the) (length )?(day|session) (for|to)/i,
            /choose which days/i,
            /edit your week/i,
        ]) {
            expect(copy, `the page promises day editing: ${claim}`).not.toMatch(claim);
        }
    });

    test('the EQ tracking the page sells is present in the app', () => {
        expect(app, 'the 1 to 10 EQ control').toContain('id="eq-checkin-btns"');
        expect(app, 'the EQ chart').toContain('id="eq-chart"');
        expect(app, 'BPEL entry').toContain('id="input-bpel"');
        expect(app, 'MSEG entry').toContain('id="input-mseg"');
    });

    test('and the weekly report is described as the member sees it, not as Coach Tee sees it', () => {
        /* CAUGHT BY ADVERSARIAL REVIEW, AND IT WAS THE SUBTLEST ONE. The
           first wording said the weekly note compares the recent average
           against the one before. That sentence IS in the app, at
           "EQ trend: ... recent avg X vs prior Y", and it is inside
           _coachContext(): it is written for Coach Tee, not rendered to the
           member, and it needs four rated sessions.

           What the member actually reads is #weekly-report-content, which
           needs two rated sessions in the week and reports that week's
           average plus an up, down or stable direction from the first
           rating to the last. Describing the model's context as the
           member's screen is a marketing claim about a surface he will
           never find. */
        expect(app, 'the member-visible weekly report').toContain('weekly-report-content');
        expect(app, 'its two-rating threshold').toMatch(/weekSessions\.filter\(s=>s\.eq\)\.length>=2/);
        expect(app).toMatch(/EQ trending up/);
        const b = visible(bridge('for-erections'));
        expect(b).toMatch(/weekly report/i);
        expect(b).toMatch(/at least two sessions/i);
        expect(b).not.toMatch(/recent average sits above or below/i);
    });

    test('the screener the page describes is still six questions behind a threshold', () => {
        /* If the screener ever becomes a validated instrument, or stops
           being a routing precaution, the page's careful wording about it
           needs revisiting rather than inheriting. */
        expect(app).toContain('PELVIC_SCREEN_QUESTIONS');
        expect(app).toMatch(/PELVIC_TIGHT_THRESHOLD\s*=\s*3/);
        const b = visible(bridge('for-erections'));
        expect(b).toMatch(/not a diagnosis/i);
    });
});

describe('direct entry to the product page still reads as one page', () => {
    test('the goal sections sit between the focus cards and the tools, not in front of the offer', () => {
        const focus = productMain.indexOf('<h2>Choose a training focus</h2>');
        const goals = productMain.indexOf('<section id="for-your-goal">');
        const tools = productMain.indexOf('<h2>Your training tools</h2>');
        const offer = productMain.indexOf('<h2>What you get for $99</h2>');
        expect(focus).toBeGreaterThan(0);
        expect(goals).toBeGreaterThan(focus);
        expect(tools).toBeGreaterThan(goals);
        expect(offer).toBeGreaterThan(tools);
    });

    test('a visitor who never followed a goal link is told what the section is for', () => {
        const intro = visible(productMain.slice(productMain.indexOf('<section id="for-your-goal">'),
                                                productMain.indexOf('class="goal-bridge"')));
        expect(intro).toMatch(/What this does for your goal/i);
        expect(intro).toMatch(/one per goal/i);
    });

    test('every original route survives', () => {
        for (const route of ['/last-longer/', '/stronger-erections/',
                             '/better-sexual-performance/', '/size-enhancement/',
                             '/assessment/', '/daily/', '/learn/']) {
            expect(home + product, `${route} must still be linked`).toContain(`href="${route}"`);
        }
    });
});

describe('THE ERECTION QUALITY WEBSITE COPY IS GATED ON THE PROGRAMME BEING ON', () => {
    const dayName = i => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i];
    const list = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];
    const readArray = (src, key) => {
        const m = src.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`));
        expect(m, `${key} must be readable in app/index.html`).not.toBeNull();
        return m[1].split(',').map(x => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
    };
    const liveText = visible(LIVE_BRIDGE);

    /* ── The page follows the flag, in both directions ───────────────────── */

    test('the page carries the activation copy exactly when the programme is on, and never before', () => {
        const onPage = bridge('for-erections') + '</div>';
        const hubReading = hubPage.match(/<p class="reading">The app charts the erection quality[\s\S]*?<\/p>/);
        expect(hubReading, 'the hub reading paragraph must exist').not.toBeNull();
        if (EQ_LIVE) {
            expect(onPage.trim(), 'EQ is on but #for-erections is not the activation copy: run tools/launch/apply-eq-website-copy.mjs')
                .toBe(LIVE_BRIDGE.trim());
            expect(hubReading[0], 'EQ is on but the hub still describes the old app').toBe(LIVE_HUB_READING.trim());
        } else {
            const t = visible(onPage);
            // Still the truthful pre-activation copy, and nothing of the new programme.
            expect(t).toMatch(/not asking you to buy on this goal yet/i);
            expect(t, 'the new programme is advertised before it is on').not.toMatch(/three short sessions|Sunday, Wednesday and Friday|Cat-Cow|Happy Baby/i);
            expect(onPage, 'a purchase invitation appeared on a goal that is not on yet').not.toContain('href="/#get"');
            expect(hubReading[0]).toMatch(/no separate erection quality session/i);
            expect(visible(hubReading[0])).not.toMatch(/three short sessions a week/i);
        }
    });

    // ── The activation copy, checked now, while it is still unused ─────────

    test('the activation copy states the real EQ week, read from the app', () => {
        const slots = readArray(appSrc.slice(appSrc.indexOf('eq:      {label:'), appSrc.indexOf('all:     {label:')), 'eqSchedule');
        const eqBlock = appSrc.slice(appSrc.indexOf('eq:      {label:'), appSrc.indexOf('all:     {label:'));
        const supportDays = readArray(eqBlock, 'supportDays').map(Number);
        const fullRest = readArray(eqBlock, 'fullRestDays').map(Number);
        expect(slots, 'a week has seven slots').toHaveLength(7);
        const sessionDays = slots.flatMap((t, i) => t === 'stamina' ? [i] : []);
        /* The copy reads Monday first, so Sunday (index 0) comes last. */
        const mondayFirst = (x, y) => ((x + 6) % 7) - ((y + 6) % 7);
        const restDays = slots.flatMap((t, i) => t === 'rest' && !supportDays.includes(i) ? [i] : []).sort(mondayFirst);
        const why = 'GOALS.eq.eqSchedule, supportDays or fullRestDays changed; rewrite tools/launch/eq-bridge.live.html to match';
        expect(sessionDays.length, why).toBeGreaterThan(0);
        /* The flag changes what a session day serves, never which days a member trains: the week the flag-on code
           reads is the week a member is on today, and the copy describes that week. */
        expect(slots, 'eqSchedule must be the week the member is on with the flag off').toEqual(
            readArray(eqBlock.slice(0, eqBlock.indexOf('supportDays')), 'schedule'));
        expect(fullRest, 'every rest day keeps its short daily practice, so the copy may not call one full rest').toEqual([]);
        expect(liveText, why).toContain(`${words[sessionDays.length][0].toUpperCase()}${words[sessionDays.length].slice(1)} short sessions a week, on ${list(sessionDays.map(dayName))}`);
        expect(liveText, why).toContain(`${list(supportDays.map(dayName))} are Support days with hip mobility, breathing and gentle pelvic floor work`);
        expect(liveText, why).toContain(`${list(restDays.map(dayName))} are rest days with a short daily practice`);
        expect(liveText).not.toMatch(/full rest|nothing asked|nothing is asked/i);
        // Nothing but legacy slot values, so the Worker and older clients read the week unchanged.
        for (const t of slots) expect(['stamina', 'rest'], `slot ${t}`).toContain(t);
    });

    test('and it makes the claims the app can keep, with the same safety wording as every other goal', () => {
        expect(liveText).toMatch(/1 to 10/);
        expect(liveText).toMatch(/charts/i);
        expect(liveText).toMatch(/weekly report/i);
        expect(liveText).toMatch(/at least two sessions/i);
        expect(liveText).toMatch(/helps the app decide/i);
        expect(liveText).toMatch(/not a diagnosis/i);
        expect(liveText).toMatch(/professional evaluation/i);
        /* The one safety note: a stop line, the pause after pain, and what it is. Said once. */
        expect(liveText).toMatch(/If anything hurts, stop\./);
        expect(liveText).toMatch(/pauses your training until you tell it your symptoms have settled/);
        expect(liveText).toMatch(/practice, not treatment/i);
        expect(liveText.match(/practice, not treatment/gi) || []).toHaveLength(1);
        expect(liveText).not.toMatch(/made worse by/i);
        expect(liveText).not.toMatch(/\bdiagnoses\b|\bdetects\b|\bmeasures your (tone|muscle)/i);
        // It describes practice, and never an outcome.
        expect(liveText).not.toMatch(/will (improve|boost|restore|strengthen|fix|increase)/i);
        expect(liveText).not.toMatch(/\b(improves?|boosts?|restores?|strengthens?|fixes?) (your )?erections?\b/i);
        expect(liveText).not.toMatch(/you will (probably|likely|struggle|give up|fail)/i);
    });

    test('and it passes the page-wide guards, which the old copy also passes', () => {
        for (const claim of FORBIDDEN_CLAIMS) expect(liveText, `forbidden claim ${claim}`).not.toMatch(claim);
        for (const ch of ['—', '–', '⸺', '⸻', '&mdash;', '&ndash;']) expect(LIVE_BRIDGE.includes(ch), JSON.stringify(ch)).toBe(false);
        expect(LIVE_BRIDGE).toContain('class="recognition"');
        /* Leads with what a member does and tracks; the safety note comes after, once. */
        expect(LIVE_BRIDGE).toContain('What is actually in the app');
        expect(LIVE_BRIDGE).toContain('What you track');
        expect(LIVE_BRIDGE.indexOf('What you track')).toBeLessThan(LIVE_BRIDGE.indexOf('Before you start'));
        expect(liveText).not.toMatch(/not asking you to buy|under review|mismatch between the name/i);
        expect(liveText).toMatch(/read first/i);
        // Selling bridge shape: exactly one secondary purchase action, no primary one, the one price.
        expect(LIVE_BRIDGE.match(/class="cta secondary"/g) || []).toHaveLength(1);
        expect(LIVE_BRIDGE.match(/class="cta"/g) || []).toHaveLength(0);
        expect(LIVE_BRIDGE).toContain('href="/#get"');
        expect(liveText).toContain('$99 once');
        expect(liveText).toMatch(/One payment, no subscription/);
        // It does not describe any day as editable, because the app withdrew that.
        expect(liveText).not.toMatch(/swap|edit your (week|days)/i);
    });

    // ── The swap itself is mechanical, and safe ───────────────────────────

    test('applying the activation copy changes exactly the two regions, and is idempotent', async () => {
        const { applyEqCopy } = await import('../tools/launch/apply-eq-website-copy.mjs');
        const whatsInside = readFileSync('whats-inside/index.html', 'utf8');
        const input = { whatsInside, hub: hubPage, bridge: LIVE_BRIDGE, hubReading: LIVE_HUB_READING };
        const out = applyEqCopy(input);
        const again = applyEqCopy({ ...input, whatsInside: out.whatsInside, hub: out.hub });
        expect(again).toEqual(out);                                           // idempotent
        // Only the #for-erections block differs on the product page.
        const start = whatsInside.indexOf('<div class="goal-bridge" id="for-erections">');
        const end = whatsInside.indexOf('</div>', start) + 6;
        expect(out.whatsInside.slice(0, start)).toBe(whatsInside.slice(0, start));
        expect(out.whatsInside.slice(start, start + LIVE_BRIDGE.trim().length)).toBe(LIVE_BRIDGE.trim());
        expect(out.whatsInside.slice(start + LIVE_BRIDGE.trim().length)).toBe(whatsInside.slice(end));
        // Only the one paragraph differs on the hub.
        const hubOld = hubPage.match(/<p class="reading">The app charts the erection quality[\s\S]*?<\/p>/)[0];
        expect(out.hub).toBe(hubPage.replace(hubOld, LIVE_HUB_READING.trim()));
    });

    test('the page as it will be after activation satisfies the live-state rules, and the old claims are gone', async () => {
        const { applyEqCopy } = await import('../tools/launch/apply-eq-website-copy.mjs');
        const out = applyEqCopy({ whatsInside: readFileSync('whats-inside/index.html', 'utf8'), hub: hubPage,
                                  bridge: LIVE_BRIDGE, hubReading: LIVE_HUB_READING });
        const main = out.whatsInside.slice(out.whatsInside.indexOf('<main class="wrap">'), out.whatsInside.indexOf('</main>'));
        // Two page-level actions plus four selling goals; still only two primary actions.
        expect(main.match(/href="\/#get"/g) || []).toHaveLength(6);
        expect(main.match(/<a class="(?:cta|btn|daily-cta)"/g) || []).toHaveLength(2);
        const t = visible(main);
        expect(t).not.toMatch(/no erection quality session type|three stamina sessions a week|not asking you to buy on this goal yet|under review/i);
        for (const claim of FORBIDDEN_CLAIMS) expect(t, `forbidden claim ${claim}`).not.toMatch(claim);
        expect(visible(out.hub)).not.toMatch(/no separate erection quality session/i);
        expect(visible(out.hub)).toMatch(/three short sessions a week/i);
        expect(visible(out.hub)).toMatch(/practice, not treatment/i);
    });
});
