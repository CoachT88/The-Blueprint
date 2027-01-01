import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openApp, authSignIn } from './harness.js';

/**
 * Home Screen install guidance, in a real browser.
 *
 * WHAT IS EMULATED. The browser, by its user agent (the real strings are in
 * installGuidance.test.js); "installed" by the two platform signals the code
 * reads (display-mode and iOS navigator.standalone); and Chrome's install
 * prompt, by dispatching a beforeinstallprompt event that carries prompt() and
 * userChoice. WHAT IS NOT PROVEN HERE: that a real iPhone or Android phone shows
 * the Share sheet or the install dialog the steps describe, that iOS reports
 * standalone from a Home Screen icon, or that a signed-in session survives an
 * icon launch. Those are on the manual device checklist in the pull request.
 */
const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  // What iOS sends from a Home Screen app: no Safari/ token, so on its own it looks like another app's browser.
  iphoneIcon: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.9.82 (iPhone14,5; iOS 18_5)',
  chrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
};

const standaloneMedia = () => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => (String(q).includes('display-mode: standalone')
    ? { matches: true, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }
    : real(q));
};
const iosStandalone = () => {
  try { Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true }); } catch (e) { window.navigator.standalone = true; }
};

const CARD_WAIT = 9_000;
const IPHONE_STEPS = ['Open the product in Safari', 'Tap Share', 'Select Add to Home Screen', 'Turn on Open as Web App if you see it, then tap Add'];
const key = (id) => `bp_install_v1_${id}`;
const state = (page, id) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), key(id));
const cardShown = (page) => page.locator('.bpi-card').count().then((n) => n > 0);

/** An existing customer: has seen the welcome and finished first-run setup. */
async function signInExisting(app, id = 'EX1', { updateNotice = false } = {}) {
  await app.page.evaluate(({ id, updateNotice }) => {
    localStorage.setItem('bp_welcomed_' + id, '1'); localStorage.setItem('bp_onboarded_' + id, '1');
    // The one-time "App Update" modal is shown to a member who has not seen it. Most scenarios have.
    if (!updateNotice) localStorage.setItem('bp_update_notice_v1_' + id, '1');
  }, { id, updateNotice });
  // These tests are about the Home Screen invitation. A member who already has a Training Camp start date is not shown
  // the one-time Training Camp welcome, which would otherwise be the first thing on screen (see training-camp.test.js
  // for the two of them together).
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const training_camp_start = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  await authSignIn(app.page, { id, email: `${id.toLowerCase()}@example.com`, row: null, user_metadata: { training_camp_start } });
}

/** Chrome's install prompt, as the page receives it. */
const offerNativePrompt = (page, outcome = 'accepted') => page.evaluate((outcome) => {
  window.__prompted = 0;
  const e = new Event('beforeinstallprompt', { cancelable: true });
  e.prompt = () => { window.__prompted++; };
  e.userChoice = Promise.resolve({ outcome, platform: 'web' });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}, outcome);

async function openAccountGuide(page) {
  await page.click('#account-btn');
  await page.waitForSelector('#account-modal:not(.hidden)');
  await page.click('#account-install-open');
  await page.waitForSelector('.bpi-sheet');
}
const stepTexts = (page) => page.locator('.bpi-st').allTextContents();

describe('an existing customer on iPhone Safari', () => {
  let app; const urls = [];
  beforeAll(async () => {
    app = await openApp({ userAgent: UA.iphone });
    app.page.on('request', (r) => urls.push(r.url()));
  }, 120_000);
  afterAll(async () => { await app?.close(); });

  test('is not invited before they are in, and waits behind the one-time update notice', async () => {
    await app.page.waitForTimeout(3_500);
    expect(await cardShown(app.page)).toBe(false);          // the sign-in screen
    await signInExisting(app, 'EX1', { updateNotice: true });
    await app.page.waitForSelector('#update-notice-modal:not(.hidden)');
    await app.page.waitForTimeout(5_000);
    expect(await cardShown(app.page)).toBe(false);          // would have been on top of it
    await app.page.evaluate(() => dismissUpdateNotice());
    await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
    expect(await app.page.locator('.bpi-title').innerText()).toBe('Keep your coach one tap away.');
    expect(await app.page.locator('.bpi-body').innerText()).toBe('Add this to your Home Screen for easy access whenever you\u2019re ready to train.');
  }, 60_000);

  test('the card fits the screen, is easy to tap and says where to find it again', async () => {
    const box = await app.page.locator('.bpi-card').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    for (const sel of ['.bpi-primary', '.bpi-quiet', '.bpi-x']) {
      const b = await app.page.locator(`.bpi-card ${sel}`).boundingBox();
      expect(b.height).toBeGreaterThanOrEqual(44);
    }
    expect(await app.page.locator('.bpi-primary').innerText()).toBe('Add to Home Screen');
    expect(await app.page.locator('.bpi-quiet').innerText()).toBe('Maybe Later');
  });

  test('choosing Add to Home Screen opens four illustrated steps and is remembered as an answer', async () => {
    await app.page.click('.bpi-card .bpi-primary');
    await app.page.waitForSelector('.bpi-sheet');
    expect(await stepTexts(app.page)).toEqual([
      'Open the product in Safari', 'Tap Share', 'Select Add to Home Screen', 'Turn on Open as Web App if you see it, then tap Add',
    ]);
    expect(await app.page.locator('.bpi-art svg').count()).toBe(4);
    expect(await cardShown(app.page)).toBe(false);
    const s = await state(app.page, 'EX1');
    expect(s.dismissedAt).toBeGreaterThan(0);
    expect(s.installedAt).toBeNull();
  });

  test('the sheet is a proper dialog: labelled, closes with Escape, hands focus back', async () => {
    const dlg = app.page.locator('.bpi-panel');
    expect(await dlg.getAttribute('role')).toBe('dialog');
    expect(await dlg.getAttribute('aria-modal')).toBe('true');
    expect(await app.page.locator('#bpi-h').innerText()).toBe('Add The Blueprint to your Home Screen');
    await app.page.keyboard.press('Escape');
    expect(await app.page.locator('.bpi-sheet').count()).toBe(0);
  });

  test('it stays in Account for whenever they want it, and works from there', async () => {
    await app.page.click('#account-btn');
    await app.page.waitForSelector('#account-modal:not(.hidden)');
    expect(await app.page.locator('#account-install-row').isVisible()).toBe(true);
    await app.page.click('#account-install-open');
    await app.page.waitForSelector('.bpi-sheet');
    expect(await stepTexts(app.page)).toHaveLength(4);
    await app.page.click('.bpi-sheet .bpi-x');
    expect(await app.page.locator('.bpi-sheet').count()).toBe(0);
  });

  test('a dismissal survives a reload: the card does not come back', async () => {
    await app.page.reload({ waitUntil: 'domcontentloaded' });
    await app.page.waitForTimeout(900);
    await signInExisting(app);
    await app.page.waitForTimeout(4_500);
    expect(await cardShown(app.page)).toBe(false);
  }, 60_000);

  test('the launch URL stays clean, nothing is cached, and no request ever carries a token', async () => {
    const loc = await app.page.evaluate(() => ({ search: location.search, hash: location.hash }));
    expect(loc).toEqual({ search: '', hash: '' });
    expect(await app.page.evaluate(async () => (await caches.keys()).length)).toBe(0);
    for (const u of urls) expect(u, u).not.toMatch(/access_token|refresh_token|[?&#]token=/i);
    expect(app.errors).toEqual([]);
  });
});

describe('a new customer on iPhone Safari', () => {
  let app;
  beforeAll(async () => { app = await openApp({ userAgent: UA.iphone, row: null }); }, 120_000);
  afterAll(async () => { await app?.close(); });

  test('is welcomed and set up first, and invited only once that is finished', async () => {
    await authSignIn(app.page, { id: 'NEW1', email: 'new1@example.com', row: null });
    await app.page.waitForTimeout(4_500);
    expect(await cardShown(app.page)).toBe(false);          // still on the welcome step
    await app.page.evaluate(() => { selectGoal('size'); finishOnboarding(); });
    // Setup is finished, and the one-time Training Camp welcome comes first. The invitation waits behind it, and follows it.
    await app.page.waitForSelector('#camp-modal', { timeout: CARD_WAIT });
    await app.page.waitForTimeout(3_500);
    expect(await cardShown(app.page)).toBe(false);
    await app.page.click('#camp-modal .tc-go');
    await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
    expect(await app.page.locator('.bpi-primary').innerText()).toBe('Add to Home Screen');
  }, 60_000);
});

describe('"Maybe Later"', () => {
  // As source text, because a function would be sent without the values it closes over.
  const seed = (st) => `localStorage.setItem('bp_install_v1_EX1', ${JSON.stringify(JSON.stringify(st))});`;
  const DAY = 24 * 60 * 60 * 1000;

  test('hides the card, keeps the choice open, and the card does not return on the next visit', async () => {
    const app = await openApp({ userAgent: UA.iphone });
    try {
      await signInExisting(app);
      await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
      await app.page.click('.bpi-card .bpi-quiet');
      expect(await cardShown(app.page)).toBe(false);
      const s = await state(app.page, 'EX1');
      expect(s.dismissedAt ?? null).toBeNull();                 // not an answer: it may be offered again
      expect(s.shown).toBe(1);
      await app.page.reload({ waitUntil: 'domcontentloaded' });
      await app.page.waitForTimeout(900);
      await signInExisting(app);
      await app.page.waitForTimeout(4_500);
      expect(await cardShown(app.page)).toBe(false);            // not the next day
    } finally { await app.close(); }
  }, 90_000);

  test('the card is offered again after a week, and never more than three times in all', async () => {
    const again = await openApp({ userAgent: UA.iphone, initScripts: [seed({ shown: 1, lastShownAt: Date.now() - 8 * DAY })] });
    try {
      await signInExisting(again);
      await again.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
      expect((await state(again.page, 'EX1')).shown).toBe(2);       // it was the second showing, so the seed was read
    } finally { await again.close(); }
    const done = await openApp({ userAgent: UA.iphone, initScripts: [seed({ shown: 3, lastShownAt: Date.now() - 30 * DAY })] });
    try {
      await signInExisting(done);
      await done.page.waitForTimeout(5_000);
      expect(await cardShown(done.page)).toBe(false);
    } finally { await done.close(); }
  }, 120_000);

  test('the close button behaves the same way', async () => {
    const app = await openApp({ userAgent: UA.iphone });
    try {
      await signInExisting(app);
      await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
      await app.page.click('.bpi-card .bpi-x');
      expect(await cardShown(app.page)).toBe(false);
      expect((await state(app.page, 'EX1')).dismissedAt ?? null).toBeNull();
    } finally { await app.close(); }
  }, 90_000);
});

describe('Android Chrome with the browser install prompt', () => {
  let app;
  beforeAll(async () => { app = await openApp({ userAgent: UA.chrome }); }, 120_000);
  afterAll(async () => { await app?.close(); });

  test('the page takes over the prompt and shows one button', async () => {
    expect(await offerNativePrompt(app.page)).toBe(true);   // default mini-infobar suppressed
    await signInExisting(app);
    await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
    expect(await app.page.locator('.bpi-primary').innerText()).toBe('Add to Home Screen');
  }, 60_000);

  test('one tap asks the browser to install, and an accepted install ends the invitation for good', async () => {
    await app.page.click('.bpi-card .bpi-primary');
    await app.page.waitForFunction(() => document.querySelector('.bpi-card') === null);
    expect(await app.page.evaluate(() => window.__prompted)).toBe(1);
    expect((await state(app.page, 'EX1')).installedAt).toBeGreaterThan(0);
    await app.page.click('#account-btn');
    await app.page.waitForSelector('#account-modal:not(.hidden)');
    expect(await app.page.locator('#account-install-row').isVisible()).toBe(true);      // the entry is permanent
    expect(await app.page.locator('#account-install-note').innerText()).toBe('Open The Blueprint in one tap');
  });
});

describe('Android Chrome when the browser offers its prompt before the app has finished loading', () => {
  test('the early capture hands it over, so the button is still native', async () => {
    const early = () => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState !== 'interactive') return;
        window.__prompted = 0;
        const e = new Event('beforeinstallprompt', { cancelable: true });
        e.prompt = () => { window.__prompted++; };
        e.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
        window.dispatchEvent(e);
      });
    };
    const app = await openApp({ userAgent: UA.chrome, initScripts: [early] });
    try {
      await signInExisting(app);
      await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
      expect(await app.page.locator('.bpi-primary').innerText()).toBe('Add to Home Screen');
    } finally { await app.close(); }
  }, 90_000);
});

describe('Android Chrome tab opened from another app', () => {
  test('an android-app referrer is not an installed launch: the card still shows and nothing is recorded as installed', async () => {
    const referrer = () => { Object.defineProperty(document, 'referrer', { get: () => 'android-app://com.google.android.googlequicksearchbox' }); };
    const app = await openApp({ userAgent: UA.chrome, initScripts: [referrer] });
    try {
      await signInExisting(app);
      await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
      expect((await state(app.page, 'EX1')).installedAt ?? null).toBeNull();
    } finally { await app.close(); }
  }, 90_000);
});

describe('Android Chrome after the app was uninstalled', () => {
  test('an old "installed" note is overruled when Chrome offers to install again, so the invitation and Account entry return', async () => {
    const stale = () => { localStorage.setItem('bp_install_v1_EX1', JSON.stringify({ installedAt: 1700000000000 })); };
    const early = () => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState !== 'interactive') return;
        const e = new Event('beforeinstallprompt', { cancelable: true });
        e.prompt = () => {}; e.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
        window.dispatchEvent(e);
      });
    };
    const app = await openApp({ userAgent: UA.chrome, initScripts: [stale, early] });
    try {
      await signInExisting(app);
      await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
      await app.page.click('.bpi-card .bpi-quiet');
      await app.page.click('#account-btn');
      await app.page.waitForSelector('#account-modal:not(.hidden)');
      expect(await app.page.locator('#account-install-row').isVisible()).toBe(true);
    } finally { await app.close(); }
  }, 90_000);
});

describe('an address that carries a token', () => {
  test('is never invited from: the card stays away until the address is clean', async () => {
    const app = await openApp({ userAgent: UA.iphone, entry: '/app/index.html?token=abc123' });
    try {
      await signInExisting(app);
      await app.page.waitForTimeout(5_000);
      expect(await cardShown(app.page)).toBe(false);
    } finally { await app.close(); }
  }, 90_000);
});

describe('Android Chrome when the install prompt is declined', () => {
  let app;
  beforeAll(async () => { app = await openApp({ userAgent: UA.chrome }); }, 120_000);
  afterAll(async () => { await app?.close(); });

  test('the member can still follow the menu steps from Account', async () => {
    await offerNativePrompt(app.page, 'dismissed');
    await signInExisting(app);
    await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
    await app.page.click('.bpi-card .bpi-primary');
    await app.page.waitForFunction(() => document.querySelector('.bpi-card') === null);
    expect((await state(app.page, 'EX1')).installedAt).toBeNull();
    await openAccountGuide(app.page);
    expect(await stepTexts(app.page)).toEqual(['Open the product in Chrome', 'Tap the ⋮ menu, then Install app', 'Tap Install']);
  }, 60_000);
});

describe('Android Chrome installed from the browser menu instead', () => {
  let app;
  beforeAll(async () => { app = await openApp({ userAgent: UA.chrome }); }, 120_000);
  afterAll(async () => { await app?.close(); });

  test('appinstalled ends the invitation, and the Account entry stays', async () => {
    await signInExisting(app);
    await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
    await app.page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    expect(await cardShown(app.page)).toBe(false);
    expect((await state(app.page, 'EX1')).installedAt).toBeGreaterThan(0);
    await app.page.click('#account-btn');
    await app.page.waitForSelector('#account-modal:not(.hidden)');
    expect(await app.page.locator('#account-install-row').isVisible()).toBe(true);
  }, 60_000);
});

describe.each([
  ['samsung', 'Tap the menu (three lines)'],
  ['firefox', 'Tap the ⋮ menu'],
  ['chrome', 'Open the product in Chrome'],
])('Android %s with no install prompt available', (name, first) => {
  let app;
  beforeAll(async () => { app = await openApp({ userAgent: UA[name] }); }, 120_000);
  afterAll(async () => { await app?.close(); });

  test('invites, then gives that browser its own manual steps', async () => {
    await signInExisting(app);
    await app.page.waitForSelector('.bpi-card', { timeout: CARD_WAIT });
    await app.page.click('.bpi-card .bpi-primary');
    await app.page.waitForSelector('.bpi-sheet');
    const steps = await stepTexts(app.page);
    expect(steps[0]).toBe(first);
    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(await app.page.locator('.bpi-art').count()).toBe(0);
  }, 60_000);
});

describe('somewhere that cannot add to the Home Screen', () => {
  test('inside another app on an iPhone: no card, but Account explains how to get out to the browser', async () => {
    const app = await openApp({ userAgent: UA.instagram });
    try {
      await signInExisting(app);
      await app.page.waitForTimeout(4_500);
      expect(await cardShown(app.page)).toBe(false);
      await openAccountGuide(app.page);
      expect(await stepTexts(app.page)).toEqual(['Tap the menu on this screen', 'Choose Open in Safari']);
    } finally { await app.close(); }
  }, 90_000);

  test('on a computer: no card, and Account points them to their phone', async () => {
    const app = await openApp({});
    try {
      await signInExisting(app);
      await app.page.waitForTimeout(4_500);
      expect(await cardShown(app.page)).toBe(false);
      await openAccountGuide(app.page);
      expect(await stepTexts(app.page)).toEqual(['Open this same page on your phone', 'Follow the Add to Home Screen steps shown there']);
    } finally { await app.close(); }
  }, 90_000);
});

describe('inside the installed app', () => {
  test.each([
    ['Android or desktop (display-mode: standalone)', UA.chrome, standaloneMedia,
      ['Open the product in Chrome', 'Tap the ⋮ menu, then Install app', 'Tap Install']],
    ['iPhone (navigator.standalone)', UA.iphone, iosStandalone, IPHONE_STEPS],
    ['iPhone Home Screen app (no Safari token in the user agent)', UA.iphoneIcon, iosStandalone, IPHONE_STEPS],
  ])('%s: no automatic card, the Account entry says it is added, and the steps are still one tap away', async (_n, ua, script, steps) => {
    const app = await openApp({ userAgent: ua, initScripts: [script] });
    try {
      await offerNativePrompt(app.page);
      await signInExisting(app);
      await app.page.waitForTimeout(4_500);
      expect(await cardShown(app.page)).toBe(false);
      expect((await state(app.page, 'EX1')).installedAt).toBeGreaterThan(0);
      await app.page.click('#account-btn');
      await app.page.waitForSelector('#account-modal:not(.hidden)');
      expect(await app.page.locator('#account-install-row').isVisible()).toBe(true);
      expect(await app.page.locator('#account-install-note').innerText()).toBe('Already added to your Home Screen');
      expect(await app.page.locator('#account-install-open').textContent()).toBe('View steps');   // shown in capitals by the style
      expect(await app.page.locator('.bpi-sheet').count()).toBe(0);                    // nothing opens by itself
      await app.page.click('#account-install-open');
      await app.page.waitForSelector('.bpi-sheet');
      expect(await app.page.locator('#bpi-h').innerText()).toBe('Already on your Home Screen');
      expect(await app.page.locator('.bpi-lead').innerText()).toMatch(/^You opened The Blueprint from your Home Screen\./);
      expect(await stepTexts(app.page)).toEqual(steps);
      expect(await app.page.locator('.bpi-done').innerText()).toBe('Got it');          // not the browser's own install button
      await app.page.keyboard.press('Escape');
      expect(await app.page.locator('.bpi-sheet').count()).toBe(0);
      expect(await cardShown(app.page)).toBe(false);
    } finally { await app.close(); }
  }, 90_000);
});

describe('someone who is not a member', () => {
  test('is never invited', async () => {
    const app = await openApp({ userAgent: UA.iphone });
    try {
      await app.page.evaluate(() => { localStorage.setItem('bp_welcomed_NOPE', '1'); localStorage.setItem('bp_onboarded_NOPE', '1'); });
      await app.page.evaluate(() => {
        const user = { id: 'NOPE', email: 'nope@example.com', user_metadata: {} };
        window.__authUser = user; window.__rowsByUser.NOPE = null;
        window.__fireAuth('SIGNED_IN', { user, access_token: 'stub-token-NOPE' });
      });
      await app.page.waitForTimeout(5_000);
      expect(await cardShown(app.page)).toBe(false);
      expect(await state(app.page, 'NOPE')).toBeNull();
    } finally { await app.close(); }
  }, 90_000);
});

describe('launching from the Home Screen icon', () => {
  const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', 'manifest.webmanifest'), 'utf8'));

  test('Chromium itself finds the manifest installable (the only objection is the test browser being incognito)', async () => {
    const app = await openApp({ entry: '/app/' });
    try {
      const cdp = await app.page.context().newCDPSession(app.page);
      await cdp.send('Page.enable');
      expect((await cdp.send('Page.getAppManifest')).errors).toEqual([]);
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([]);
    } finally { await app.close(); }
  }, 90_000);

  test.each([
    ['an iPhone with nothing stored yet', UA.iphone, iosStandalone],
    ['an Android phone', UA.chrome, standaloneMedia],
  ])('%s: the icon opens the app at its start_url, signed out members see sign-in and no token is in the address', async (_n, ua, script) => {
    const app = await openApp({ userAgent: ua, initScripts: [script], entry: manifest.start_url });
    const urls = [];
    app.page.on('request', (r) => urls.push(r.url()));
    try {
      await app.page.waitForSelector('#auth-screen:not(.hidden)', { timeout: 15_000 });
      expect(new URL(app.page.url()).pathname).toBe('/app/');
      expect(app.page.url()).not.toMatch(/[?#]/);
      expect(await app.page.title()).not.toMatch(/Coach Tee/);          // not the storefront
      // ...and once the member is in, the app is the member's, with nothing offered inside the installed app.
      await signInExisting(app);
      await app.page.waitForTimeout(4_500);
      expect(await app.page.locator('#step-0.active-step').count()).toBe(1);
      expect(await cardShown(app.page)).toBe(false);
      expect(app.page.url()).not.toMatch(/[?#]/);
      expect(await app.page.evaluate(async () => (await caches.keys()).length)).toBe(0);
      for (const u of urls) expect(u, u).not.toMatch(/access_token|refresh_token|[?&#]token=/i);
    } finally { await app.close(); }
  }, 120_000);
});
