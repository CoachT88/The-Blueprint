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

/** An invitation that was never dismissed comes back at most this often, at most this many times. */
export const REINVITE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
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

/** Whether the manual Settings entry should appear. Not inside the installed app. */
export function entryAvailable({ installedLaunch }) {
  return !installedLaunch;
}

export const INVITE = Object.freeze({
  title: 'Keep The Blueprint one tap away',
  body: 'Add it to your Home Screen and your training opens full screen, like an app.',
  show: 'Show me how',
  add: 'Add to Home Screen',
  later: 'Not now',
  hint: 'You can add it any time from Account.',
});

const ART = Object.freeze({ share: 'share', add: 'add', toggle: 'toggle', open: 'open' });

/**
 * The instructions to render for this device.
 * @param {{device:ReturnType<typeof classifyDevice>, nativeAvailable:boolean, nativeDeclined?:boolean}} p
 */
export function guideFor({ device, nativeAvailable = false, nativeDeclined = false }) {
  const title = 'Add The Blueprint to your Home Screen';
  if (device.os !== 'ios' && nativeAvailable && !nativeDeclined) {
    return { mode: 'native', title, lead: 'One tap adds it to your Home Screen.', native: INVITE.add, steps: [] };
  }
  if (device.os === 'ios' && device.browser === 'safari') {
    return {
      mode: 'ios-safari', title, lead: 'Four quick steps in Safari.',
      steps: [
        { text: 'Tap Share', detail: 'If Safari shows ⋯ instead, tap that first, then Share.', art: ART.share },
        { text: 'Choose Add to Home Screen', detail: 'Scroll down the list. Not there? Scroll to the bottom, tap Edit Actions, then add it.', art: ART.add },
        { text: 'Tap Add', detail: 'If you see Open as Web App, leave it on. If your iPhone has no such switch, just tap Add.', art: ART.toggle },
        { text: 'Open it from your Home Screen', detail: 'Sign in once there. iPhone keeps Home Screen apps separate from Safari, so it asks again.', art: ART.open },
      ],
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
      mode: 'ios-browser', title, lead: 'Safari gives the clearest steps. Open this page there if you can.',
      steps: [
        { text: 'Tap the Share button' },
        { text: 'Choose Add to Home Screen' },
        { text: 'Tap Add, then open it from your Home Screen', detail: 'Sign in once there. iPhone keeps Home Screen apps separate from your browser, so it asks again.' },
      ],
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
          { text: 'Tap the ⋮ menu' },
          { text: 'Tap Install app, or Add to Home screen', detail: 'Chrome may word it Install and create shortcut.' },
          { text: 'Tap Install and follow the prompts' },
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
