/**
 * Home Screen install guidance: what to offer, to whom, and in what words.
 *
 * Pure. No DOM, no storage, no network. The page reads the signals the browser
 * gives it, asks this module, and renders the answer (src/installPrompt.js).
 *
 * WHAT THIS DOES NOT TOUCH. Sign-in, membership, the service worker and what it
 * caches, and the manifest's start_url all stay as they are. The invitation is
 * a convenience layered over a member who is already in. Nothing here can grant,
 * keep or remove access, and nothing here puts a credential in a URL.
 *
 * WHY IPHONE GETS ITS OWN WORDS. iOS has no programmatic install, so the
 * invitation can only teach the Share, Add to Home Screen path (Apple, "Turn a
 * website into an app in Safari on iPhone"). It also has to say that the icon
 * asks you to sign in once: WebKit keeps a Home Screen web app's website data
 * isolated from Safari, so a Safari sign-in does not follow the member into it.
 */

export const INSTALL_STATE_PREFIX = 'bp_install_v1_';

/** "Maybe Later" and an unanswered card come back at most this often, at most this many times in all. Adding it ends the invitation for good. */
export const REINVITE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_INVITES = 3;

/** Browsers that wrap a page inside another app. They cannot add to the Home Screen themselves. */
const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|Snapchat|Twitter|LinkedInApp|Pinterest|TikTok|musical_ly|BytedanceWebview|GSA\/|Messenger/i;

/**
 * @param {{userAgent?:string, platform?:string, maxTouchPoints?:number}} sig
 * @returns {{os:'ios'|'android'|'desktop', browser:string, mobile:boolean, inApp:boolean}}
 */
export function classifyDevice(sig = {}) {
  const ua = String(sig.userAgent || '');
  // iPadOS asks for the desktop site by default and reports itself as a Mac.
  const iPadAsMac = sig.platform === 'MacIntel' && Number(sig.maxTouchPoints) > 1;
  const ios = /iPhone|iPad|iPod/.test(ua) || iPadAsMac;
  const android = !ios && /Android/i.test(ua);
  const inApp = IN_APP.test(ua)
    || (android && /; wv\)/.test(ua))
    // Every iOS browser carries a Safari/ token; a bare WebView does not.
    || (ios && !iPadAsMac && !/Safari\//.test(ua));
  let browser = 'other';
  if (inApp) browser = 'inapp';
  else if (ios) {
    browser = /CriOS/.test(ua) ? 'chrome' : /FxiOS/.test(ua) ? 'firefox' : /EdgiOS/.test(ua) ? 'edge'
      : /OPiOS|OPT\//.test(ua) ? 'other' : 'safari';
  } else if (android) {
    browser = /SamsungBrowser/.test(ua) ? 'samsung' : /Firefox\//.test(ua) ? 'firefox' : /EdgA/.test(ua) ? 'edge'
      : /OPR\/|OPX\//.test(ua) ? 'other' : /Chrome\//.test(ua) ? 'chrome' : 'other';
  }
  return { os: ios ? 'ios' : android ? 'android' : 'desktop', browser, mobile: ios || android, inApp };
}

/**
 * True when this page is running as an installed app, not in a browser tab.
 * Only the two signals a browser gives for its own installed window. A referrer of android-app:// is deliberately NOT
 * one of them: Chrome also sets it when another app opens a link in an ordinary tab, which would hide the invitation
 * and the Account entry for good for no reason.
 * @param {{displayModeStandalone?:boolean, navigatorStandalone?:boolean}} sig
 */
export function isInstalledLaunch(sig = {}) {
  return sig.displayModeStandalone === true
    || sig.navigatorStandalone === true;           // iOS only
}

/** What this device has been shown and what it answered. Tolerant of anything in storage. */
export function readInstallState(raw) {
  let v = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch (e) { v = null; } }
  const t = (x) => (Number.isFinite(x) && x > 0 ? x : null);
  const c = v && Number.isInteger(v.shown) && v.shown > 0 ? Math.min(v.shown, 99) : 0;
  return v && typeof v === 'object'
    ? { dismissedAt: t(v.dismissedAt), installedAt: t(v.installedAt), lastShownAt: t(v.lastShownAt), shown: c }
    : { dismissedAt: null, installedAt: null, lastShownAt: null, shown: 0 };
}
export const withShown = (s, now) => ({ ...readInstallState(s), lastShownAt: now, shown: readInstallState(s).shown + 1 });
export const withDismissed = (s, now) => ({ ...readInstallState(s), dismissedAt: now });
export const withInstalled = (s, now) => ({ ...readInstallState(s), installedAt: now });

/**
 * True when the address carries something that looks like a credential or a one-time
 * code. Some phones remember the address a page was added from, so the invitation is
 * never offered while the address holds one: a login token must not be able to end
 * up behind a Home Screen icon. In normal use the address is clean long before this
 * is asked, because the app and the sign-in library strip it on arrival.
 */
export function urlCarriesCredential(search = '', hash = '') {
  const q = `${String(search).replace(/^\?/, '')}&${String(hash).replace(/^#/, '')}`;
  return /(^|&)(access_token|refresh_token|provider_token|id_token|token|token_hash|code|key|jwt|otp|session|t)=/i.test(q);
}

/**
 * Should the page volunteer the invitation now?
 * Only on a phone or tablet browser tab, only for a member who is in, never once
 * installed or dismissed, never in an app that cannot add to the Home Screen, and
 * never while the address carries a credential.
 */
export function shouldInvite({ device, installedLaunch, state, memberReady, now, urlClean = true }) {
  if (!urlClean) return false;
  if (!memberReady || installedLaunch || !device || !device.mobile || device.inApp) return false;
  const s = readInstallState(state);
  if (s.dismissedAt || s.installedAt) return false;
  if (s.shown >= MAX_INVITES) return false;
  return s.lastShownAt === null || now - s.lastShownAt >= REINVITE_AFTER_MS;
}

/**
 * The Account entry is always there for a member with confirmed access, in a browser tab or inside the
 * installed app (only the automatic invitation steps aside once it is on the Home Screen). Its words say which.
 */
export function entryCopy({ installedLaunch }) {
  return installedLaunch
    ? { note: 'Already added to your Home Screen', button: 'View steps' }
    : { note: 'Open The Blueprint in one tap', button: 'Add' };
}

export const INVITE = Object.freeze({
  title: 'Keep your coach one tap away.',
  body: 'Add this to your Home Screen for easy access whenever you\u2019re ready to train.',
  add: 'Add to Home Screen',
  later: 'Maybe Later',
});

const ART = Object.freeze({ safari: 'safari', share: 'share', add: 'add', toggle: 'toggle' });

/** Apple's own order (iPhone User Guide, "Turn a website into an app in Safari on iPhone"). */
const IOS_STEPS = Object.freeze([
  { text: 'Open the product in Safari', art: ART.safari },
  { text: 'Tap Share', detail: 'No Share button? Tap the ⋯ button first. Tap View More if the list looks short.', art: ART.share },
  { text: 'Select Add to Home Screen', detail: 'Not listed? Scroll to the bottom, tap Edit Actions, then add it.', art: ART.add },
  { text: 'Turn on Open as Web App if you see it, then tap Add', art: ART.toggle },
]);

/**
 * The instructions to render for this device.
 * @param {{device:ReturnType<typeof classifyDevice>, nativeAvailable:boolean, nativeDeclined?:boolean}} p
 */
export function guideFor({ device, nativeAvailable = false, nativeDeclined = false, installed = false }) {
  if (installed) {
    // Opened from the Home Screen icon. Say so, and still show the steps (for another phone or tablet). Inside an
    // iPhone Home Screen app the user agent has no "Safari/", which would read as "another app": it is not.
    const d = { ...device, inApp: false, browser: device.os === 'ios' ? 'safari' : device.browser };
    const g = guideFor({ device: d, nativeAvailable: false, nativeDeclined: true });
    return {
      ...g, installed: true, title: 'Already on your Home Screen',
      lead: 'You opened The Blueprint from your Home Screen. The steps are below if you want it on another phone or tablet.',
    };
  }
  const title = 'Add The Blueprint to your Home Screen';
  if (device.os !== 'ios' && nativeAvailable && !nativeDeclined) {
    return { mode: 'native', title, lead: 'One tap adds it to your Home Screen.', native: INVITE.add, steps: [] };
  }
  if (device.os === 'ios' && device.browser === 'safari') {
    return {
      mode: 'ios-safari', title, lead: 'Four quick steps.',
      steps: IOS_STEPS,
    };
  }
  if (device.os === 'ios' && device.inApp) {
    return {
      mode: 'in-app', title, lead: 'This page is open inside another app. Open it in your browser first.',
      steps: [
        { text: 'Tap the menu on this screen', detail: 'It is usually ⋯ or the share icon.' },
        { text: 'Choose Open in Safari', detail: 'Then follow the Safari steps from there.' },
      ],
    };
  }
  if (device.os === 'ios') {
    return {
      mode: 'ios-browser', title, lead: 'These steps are for Safari. Open this page there first.',
      steps: IOS_STEPS.map(({ text, detail }) => ({ text, detail })),
    };
  }
  if (device.os === 'android') {
    if (device.inApp) {
      return {
        mode: 'in-app', title, lead: 'This page is open inside another app. Open it in your browser first.',
        steps: [
          { text: 'Tap the menu on this screen', detail: 'It is usually ⋮ or ⋯.' },
          { text: 'Choose Open in browser', detail: 'Then add it to your Home Screen from there.' },
        ],
      };
    }
    if (device.browser === 'samsung') {
      return {
        mode: 'android-samsung', title, lead: 'Three taps in Samsung Internet.',
        steps: [{ text: 'Tap the menu (three lines)' }, { text: 'Tap Add page to, then Home screen' }, { text: 'Tap Add' }],
      };
    }
    if (device.browser === 'firefox') {
      return {
        mode: 'android-firefox', title, lead: 'Three taps in Firefox.',
        steps: [{ text: 'Tap the ⋮ menu' }, { text: 'Tap Install, or Add to Home screen' }, { text: 'Confirm to add it' }],
      };
    }
    if (device.browser === 'chrome') {
      return {
        mode: 'android-chrome', title, lead: 'Three taps in Chrome.',
        steps: [
          { text: 'Open the product in Chrome' },
          { text: 'Tap the ⋮ menu, then Install app', detail: 'Chrome may word it Add to Home screen or Install and create shortcut.' },
          { text: 'Tap Install' },
        ],
      };
    }
    return {
      mode: 'android-other', title, lead: 'Your browser has its own way to add it.',
      steps: [
        { text: 'Open your browser menu' },
        { text: 'Look for Add to Home screen or Install app' },
        { text: 'Confirm, then open it from your Home Screen' },
      ],
    };
  }
  return {
    mode: 'desktop', title: 'Use The Blueprint like an app', lead: 'It is made for your phone.',
    steps: [
      { text: 'Open this same page on your phone', detail: 'In Safari on iPhone, or Chrome on Android.' },
      { text: 'Follow the Add to Home Screen steps shown there', detail: 'Chrome and Edge on a computer also offer an install icon in the address bar.' },
    ],
  };
}

export const ART_IDS = ART;
