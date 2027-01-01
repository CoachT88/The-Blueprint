import { describe, test, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  classifyDevice, isInstalledLaunch, readInstallState, withShown, withDismissed, withInstalled,
  shouldInvite, entryCopy, guideFor, urlCarriesCredential, INVITE, REINVITE_AFTER_MS, MAX_INVITES, INSTALL_STATE_PREFIX,
} from '../src/installGuidance.js';

/**
 * Home Screen install guidance: what is offered, to whom, and in what words.
 * The user agents below are real strings from the browsers they name.
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.119 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15',
  iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/138.0.3351.95 Mobile/15E148 Safari/605.1.15',
  iphoneInstagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.9.82 (iPhone14,5; iOS 18_5; en_US; en; scale=3.00; 1170x2532; 123456789)',
  iphoneFacebook: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/520.0.0.0;FBBV/1;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/18.5;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]',
  iphoneBareWebView: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  ipadAsMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
  androidSamsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  androidEdge: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 EdgA/138.0.3351.65',
  androidWebView: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.0.0 Mobile Safari/537.36',
  androidFacebook: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/520.0.0.0;]',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
};
const dev = (userAgent, extra = {}) => classifyDevice({ userAgent, ...extra });
const NOW = Date.UTC(2027, 0, 5, 12);
const DAY = 24 * 60 * 60 * 1000;

describe('which browser is this', () => {
  test.each([
    ['iphoneSafari', 'ios', 'safari', false],
    ['iphoneChrome', 'ios', 'chrome', false],
    ['iphoneFirefox', 'ios', 'firefox', false],
    ['iphoneEdge', 'ios', 'edge', false],
    ['iphoneInstagram', 'ios', 'inapp', true],
    ['iphoneFacebook', 'ios', 'inapp', true],
    ['iphoneBareWebView', 'ios', 'inapp', true],
    ['androidChrome', 'android', 'chrome', false],
    ['androidSamsung', 'android', 'samsung', false],
    ['androidFirefox', 'android', 'firefox', false],
    ['androidEdge', 'android', 'edge', false],
    ['androidWebView', 'android', 'inapp', true],
    ['androidFacebook', 'android', 'inapp', true],
    ['desktopChrome', 'desktop', 'other', false],
    ['macSafari', 'desktop', 'other', false],
  ])('%s', (name, os, browser, inApp) => {
    const d = dev(UA[name]);
    expect([d.os, d.browser, d.inApp]).toEqual([os, browser, inApp]);
    expect(d.mobile).toBe(os !== 'desktop');
  });

  test('an iPad that asks for the desktop site is still an iPad', () => {
    expect(dev(UA.ipadAsMac, { platform: 'MacIntel', maxTouchPoints: 5 })).toMatchObject({ os: 'ios', browser: 'safari', mobile: true });
    expect(dev(UA.macSafari, { platform: 'MacIntel', maxTouchPoints: 0 })).toMatchObject({ os: 'desktop', mobile: false });
  });

  test('missing signals never throw', () => {
    expect(() => classifyDevice()).not.toThrow();
    expect(classifyDevice({}).os).toBe('desktop');
  });
});

describe('is this the installed app', () => {
  test('display-mode and the iOS flag say yes; a plain tab, even one opened from another Android app, says no', () => {
    expect(isInstalledLaunch({ displayModeStandalone: true })).toBe(true);
    expect(isInstalledLaunch({ navigatorStandalone: true })).toBe(true);
    expect(isInstalledLaunch({ referrer: 'android-app://com.google.android.googlequicksearchbox' })).toBe(false);   // another app opened a normal tab
    expect(isInstalledLaunch({})).toBe(false);
    expect(isInstalledLaunch({ displayModeStandalone: false, navigatorStandalone: false, referrer: 'https://theblueprint.site/' })).toBe(false);
    expect(isInstalledLaunch({ navigatorStandalone: 'true' })).toBe(false);   // only a real boolean counts
  });
});

describe('what this device remembers', () => {
  test('anything in storage reads as a clean slate rather than throwing', () => {
    for (const raw of [null, undefined, '', 'not json', '[]', '"x"', '42', '{"dismissedAt":"yesterday","shown":-3}', '{"dismissedAt":-1}']) {
      expect(readInstallState(raw)).toEqual({ dismissedAt: null, installedAt: null, lastShownAt: null, shown: 0 });
    }
  });
  test('round trips and does not lose the other fields', () => {
    let s = withShown(null, 1000);
    s = withDismissed(JSON.stringify(s), 2000);
    s = withInstalled(s, 3000);
    expect(readInstallState(JSON.stringify(s))).toEqual({ dismissedAt: 2000, installedAt: 3000, lastShownAt: 1000, shown: 1 });
  });
  test('the key is per member and versioned', () => {
    expect(INSTALL_STATE_PREFIX).toBe('bp_install_v1_');
  });
});

describe('who is invited, and when', () => {
  const base = { device: dev(UA.iphoneSafari), installedLaunch: false, state: null, memberReady: true, now: NOW };

  test('a member on an iPhone or an Android browser is invited', () => {
    expect(shouldInvite(base)).toBe(true);
    expect(shouldInvite({ ...base, device: dev(UA.androidChrome) })).toBe(true);
    expect(shouldInvite({ ...base, device: dev(UA.iphoneChrome) })).toBe(true);
  });
  test('NEVER before membership is confirmed', () => {
    expect(shouldInvite({ ...base, memberReady: false })).toBe(false);
  });
  test('NEVER inside the installed app, whichever signal says so', () => {
    expect(shouldInvite({ ...base, installedLaunch: true })).toBe(false);
  });
  test('not on a computer, and not inside another app', () => {
    expect(shouldInvite({ ...base, device: dev(UA.desktopChrome) })).toBe(false);
    expect(shouldInvite({ ...base, device: dev(UA.iphoneInstagram) })).toBe(false);
    expect(shouldInvite({ ...base, device: dev(UA.androidWebView) })).toBe(false);
  });
  test('a dismissal is permanent, and so is an install', () => {
    expect(shouldInvite({ ...base, state: withDismissed(null, NOW - 400 * DAY) })).toBe(false);
    expect(shouldInvite({ ...base, state: withInstalled(null, NOW - 400 * DAY) })).toBe(false);
  });
  test('a card that was shown but never answered returns slowly, and stops', () => {
    expect(shouldInvite({ ...base, state: withShown(null, NOW - DAY) })).toBe(false);
    expect(shouldInvite({ ...base, state: withShown(null, NOW - REINVITE_AFTER_MS) })).toBe(true);
    let s = null;
    for (let i = 0; i < MAX_INVITES; i++) s = withShown(s, NOW - 30 * DAY);
    expect(shouldInvite({ ...base, state: s })).toBe(false);
  });
  test('NEVER while the address carries a login token or a one-time code', () => {
    expect(shouldInvite({ ...base, urlClean: false })).toBe(false);
    for (const [q, h] of [['', '#access_token=abc&refresh_token=def&type=recovery'], ['?token=abc', ''], ['?code=123', ''], ['', '#t=abc.def'], ['?x=1&key=k', ''], ['?token_hash=zz&type=email', '']]) {
      expect(urlCarriesCredential(q, h), `${q}${h}`).toBe(true);
    }
    for (const [q, h] of [['', ''], ['?utm_source=push', ''], ['?goal=stamina', '#today'], ['?week=2027-W01', ''], ['?mode=guided', '']]) {
      expect(urlCarriesCredential(q, h), `${q}${h}`).toBe(false);
    }
  });
  test('the Account entry stays for everyone; only its words change inside the installed app', () => {
    expect(entryCopy({ installedLaunch: false })).toEqual({ note: 'Open The Blueprint in one tap', button: 'Add' });
    expect(entryCopy({ installedLaunch: true })).toEqual({ note: 'Already added to your Home Screen', button: 'View steps' });
  });
  test('the installed app never gets the automatic invitation, whatever else is true', () => {
    expect(shouldInvite({ ...base, installedLaunch: true })).toBe(false);
  });
});

describe('what the guide says', () => {
  const g = (name, extra) => guideFor({ device: dev(UA[name]), nativeAvailable: false, ...extra });

  describe('opened from the Home Screen icon', () => {
    // An iPhone Home Screen app carries no Safari/ token, so on its own it reads as "another app".
    const iphoneIcon = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    test('says it is already added, and still shows the steps for another device', () => {
      for (const ua of [iphoneIcon, UA.iphoneSafari, UA.androidChrome]) {
        const r = guideFor({ device: dev(ua), installed: true });
        expect(r.installed, ua).toBe(true);
        expect(r.title, ua).toBe('Already on your Home Screen');
        expect(r.lead, ua).toMatch(/^You opened The Blueprint from your Home Screen\./);
        expect(r.steps.length, ua).toBeGreaterThanOrEqual(3);
        expect(r.native, ua).toBeUndefined();
      }
    });
    test('an iPhone icon gets Apple\'s four Safari steps, not the "open it in another app" advice', () => {
      const r = guideFor({ device: dev(iphoneIcon), installed: true });
      expect(r.steps.map((s) => s.text)).toEqual(guideFor({ device: dev(UA.iphoneSafari) }).steps.map((s) => s.text));
      expect(r.steps.map((s) => s.text).join(' ')).not.toMatch(/Open in Safari/);
    });
    test('a browser tab never gets the "already added" words', () => {
      expect(guideFor({ device: dev(UA.iphoneSafari) }).installed).toBeUndefined();
      expect(guideFor({ device: dev(UA.androidChrome), nativeAvailable: true }).installed).toBeUndefined();
    });
  });

  test('Android Chrome with the browser prompt gets a button, not instructions', () => {
    const r = guideFor({ device: dev(UA.androidChrome), nativeAvailable: true });
    expect(r.mode).toBe('native');
    expect(r.native).toBe('Add to Home Screen');
    expect(r.steps).toEqual([]);
  });
  test('a prompt that was used and declined falls back to the menu steps', () => {
    const r = guideFor({ device: dev(UA.androidChrome), nativeAvailable: true, nativeDeclined: true });
    expect(r.mode).toBe('android-chrome');
    expect(r.native).toBeUndefined();
    expect(r.steps.length).toBe(3);
  });
  test('an iPhone never gets a button, whatever the page claims to have captured', () => {
    expect(guideFor({ device: dev(UA.iphoneSafari), nativeAvailable: true }).native).toBeUndefined();
  });
  test('iPhone Safari: the four steps in the owner\'s order, Apple\'s fallbacks, three of them drawn', () => {
    const r = g('iphoneSafari');
    expect(r.mode).toBe('ios-safari');
    expect(r.steps.map((s) => s.text)).toEqual([
      'Open the product in Safari', 'Tap Share', 'Select Add to Home Screen', 'Turn on Open as Web App if you see it, then tap Add',
    ]);
    expect(r.steps.map((s) => s.art)).toEqual(['safari', 'share', 'add', 'toggle']);
    expect(r.steps[1].detail).toMatch(/⋯/);                            // the Tabs layout caveat
    expect(r.steps[1].detail).toMatch(/View More/);                    // "view more options if necessary"
    expect(r.steps[2].detail).toMatch(/Edit Actions/);                 // Apple's own fallback
    expect(JSON.stringify(r)).not.toMatch(/sign in|Sign in|unlock/i); // no extra instructions: the page explains itself if the icon opens signed out
  });
  test('an iPhone browser other than Safari is told to start in Safari and gets the same four steps', () => {
    const r = g('iphoneChrome');
    expect(r.lead).toMatch(/Safari/);
    expect(r.steps.map((s) => s.text)).toEqual(g('iphoneSafari').steps.map((s) => s.text));
  });
  test('every other browser still gets a way in', () => {
    expect(g('iphoneChrome').mode).toBe('ios-browser');
    expect(g('iphoneEdge').mode).toBe('ios-browser');
    expect(g('iphoneInstagram').mode).toBe('in-app');
    expect(g('androidWebView').mode).toBe('in-app');
    expect(g('androidSamsung').mode).toBe('android-samsung');
    expect(g('androidFirefox').mode).toBe('android-firefox');
    expect(g('androidEdge').mode).toBe('android-other');
    expect(g('androidChrome').mode).toBe('android-chrome');
    expect(g('desktopChrome').mode).toBe('desktop');
    for (const n of ['iphoneChrome', 'iphoneInstagram', 'androidSamsung', 'androidFirefox', 'androidEdge', 'androidChrome', 'desktopChrome']) {
      expect(g(n).steps.length).toBeGreaterThan(1);
    }
  });
  test('words: benefit first, no dashes, no figures, nothing that overpromises', () => {
    const all = [JSON.stringify(INVITE)];
    for (const n of Object.keys(UA)) {
      for (const native of [false, true]) all.push(JSON.stringify(guideFor({ device: dev(UA[n]), nativeAvailable: native })));
    }
    const text = all.join('\n');
    expect(text).not.toMatch(/[\u2012-\u2015]/);                          // no en or em dashes
    expect(text).not.toMatch(/\d/);                                       // no unsourced numbers (steps are numbered by the page)
    expect(text).not.toMatch(/erection|pelvic|stamina|size|sexual|cure|guarantee|offline/i);
    expect(INVITE).toEqual({
      title: 'Keep your coach one tap away.',
      body: 'Add this to your Home Screen for easy access whenever you\u2019re ready to train.',
      add: 'Add to Home Screen',
      later: 'Maybe Later',
    });
  });
});

describe('what installing must never change', () => {
  const sw = read('sw.js');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  const prompt = read('src/installPrompt.js');
  const guidance = read('src/installGuidance.js');

  test('the service worker still caches nothing and never answers a request itself', () => {
    expect(sw).not.toMatch(/\bcaches\b/);
    expect(sw).not.toMatch(/addEventListener\(\s*['"]fetch['"]/);
    expect(sw).not.toMatch(/cache\.(put|add|addAll)|CacheStorage|indexedDB/);
  });
  test('the install code does not register a worker, touch the cache, or make a request', () => {
    for (const src of [prompt, guidance]) {
      expect(src).not.toMatch(/serviceWorker|caches\.|indexedDB|fetch\(|XMLHttpRequest|sendBeacon/);
    }
  });
  test('the install code never builds or changes a URL; it only reads the address to stay quiet when it holds a credential', () => {
    for (const src of [prompt, guidance]) {
      expect(src).not.toMatch(/history\.|URLSearchParams|\.href\s*=|window\.open|searchParams|location\.(assign|replace|reload)|\bpassword\b/i);
    }
    // The only reads of location in the drawing code are the two that feed urlCarriesCredential.
    expect([...prompt.matchAll(/win\.location\.\w+/g)].map((m) => m[0])).toEqual(['win.location.search', 'win.location.hash']);
    expect(guidance).not.toMatch(/\blocation\b/);
  });
  test('the launch URL is clean: no query, no fragment, and the scope is the app', () => {
    for (const k of ['start_url', 'id', 'scope']) {
      expect(manifest[k]).toBe('/app/');
      expect(manifest[k]).not.toMatch(/[?#=]|token|key|code/i);
    }
    expect(manifest.display).toBe('standalone');
  });
  test('it stores one small key per member and nothing a person typed', () => {
    const calls = [...prompt.matchAll(/localStorage\.(get|set)Item\(([^\n;]*)\)/g)].map((m) => `${m[1]}:${m[2]}`);
    expect(calls).toEqual(['get:keyFor(uid))', 'set:keyFor(uid), JSON.stringify(s)']);
    expect(prompt).not.toMatch(/sessionStorage|cookie/i);
  });
  test('every icon the card and the sheet draw exists', () => {
    for (const ref of new Set([...prompt.matchAll(/['"=](\/icons\/[a-z0-9-]+\.png)/g)].map((m) => m[1]))) {
      expect(existsSync(path.join(ROOT, ref.replace(/^\//, ''))), `${ref} is missing`).toBe(true);
    }
  });
  test('the app loads it on its own, so a failure there can never stop the app starting', () => {
    const html = read('app/index.html');
    expect(html).toMatch(/import\('\.\.\/src\/installPrompt\.js'\)\.then\(/);
    expect(html).not.toMatch(/^import\s*[{*\w][^\n]*installPrompt/m);
    expect(html).toMatch(/\.catch\(e=>console\.warn\('home screen guidance unavailable:'/);
  });
  test('Chrome\'s early install prompt is kept by the app\'s one classic script, and the module script wires without deciding', () => {
    // The page keeps one classic script (the app) and one module script (wiring only): tests/syntax.test.js enforces both.
    const html = read('app/index.html');
    const classic = [...html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type\s*=\s*["']module["'])[^>]*>([\s\S]*?)<\/script>/g)];
    expect(classic).toHaveLength(1);
    expect(classic[0][1]).toMatch(/window\.addEventListener\('beforeinstallprompt',function\(e\)\{e\.preventDefault\(\);window\.__bpInstallPrompt=e;\}\);/);
    const wiring = html.match(/import\('\.\.\/src\/installPrompt\.js'\)[\s\S]*?\.catch\(/)[0];
    expect(wiring).not.toMatch(/\b(if|for|while|switch)\s*\(/);          // the "is a member signed in" decision lives in maybeInvite
  });
});

describe('the reassurance beside every purchase button', () => {
  const NOTE = 'No downloads required. Access your products directly through your browser and add them to your Home Screen for one-tap access. Available on iPhone and Android.';
  const count = (src, needle) => src.split(needle).length - 1;
  test('the storefront builder, the storefront, the Blueprint page and the Complete Coaching Team page all say the same words', async () => {
    const { ACCESS_NOTE } = await import('../tools/build-storefront.mjs');
    expect(ACCESS_NOTE).toBe(NOTE);
    expect(NOTE).not.toMatch(/[\u2012-\u2015]/);
    expect(count(read('index.html'), NOTE)).toBe(5);              // both cards, both closing blocks, and the offer
    expect(count(read('blueprint/index.html'), NOTE)).toBe(1);    // under the buy button
    expect(count(read('team/index.html'), NOTE)).toBe(1);         // under the buy button
  });
  test('it sits right after the purchase button and nowhere inside the checkout', () => {
    const page = read('blueprint/index.html');
    const at = page.indexOf(NOTE);
    expect(page.slice(page.lastIndexOf('<button class="btn" id="buy-onsite"', at), at)).toMatch(/^<button class="btn" id="buy-onsite" type="button" hidden><\/button>\s*<\/div>\s*<p class="tiny"[^>]*id="access-note">$/);
    expect(page.slice(page.indexOf('id="checkout-mount"'), page.indexOf('id="checkout-mount"') + 400)).not.toContain('No downloads');
  });
});

describe('the invitation never reaches a visitor on the public pages', () => {
  test('the storefront, the product page and the Complete Coaching Team page load none of the invitation code', () => {
    for (const page of ['index.html', 'blueprint/index.html', 'team/index.html']) {
      const html = read(page);
      expect(html, page).not.toMatch(/installPrompt|installGuidance|bpi-|BPInstall|beforeinstallprompt|bp_install_v1/);
    }
  });
  test('only the signed-in app imports it, and the app asks nothing of a visitor who is not a signed-in member', () => {
    const importers = ['index.html', 'blueprint/index.html', 'team/index.html', 'app/index.html'].filter((p) => /installPrompt\.js/.test(read(p)));
    expect(importers).toEqual(['app/index.html']);
  });
});
