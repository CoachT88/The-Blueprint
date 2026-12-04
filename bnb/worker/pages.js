// The few pages the Worker renders itself. Plain, self-contained, no external
// requests, so a one-time token in the URL cannot leak through a subresource.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const shell = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>:root{color-scheme:light dark}body{margin:0;font:18px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;background:Canvas;color:CanvasText}main{max-width:30rem}h1{font-size:30px;line-height:1.15;margin:0 0 12px}p{margin:0 0 14px}a.btn,button{display:inline-block;min-height:48px;padding:12px 18px;border-radius:10px;border:2px solid currentColor;font:inherit;font-weight:700;background:none;color:inherit;text-decoration:none;cursor:pointer;box-sizing:border-box}.go{background:CanvasText;color:Canvas}</style></head><body><main>${body}</main></body></html>`;

export const page = (status, title, body) =>
  new Response(shell(title, body), {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // NOT "no-referrer": with that policy Chrome sends `Origin: null` on the
      // page's own form POST, which the Worker's origin check then rejects.
      // "same-origin" keeps the token out of any cross-origin Referer.
      'referrer-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    },
  });

/** The interstitial a link lands on. Email scanners fetch links with GET; only a person presses the button. */
export const unlockConfirmPage = (token) =>
  page(200, 'Open Built, Not Bought', `<h1>Open Built, Not Bought on this device</h1>
<p>This adds this browser to your access. Each purchase works on up to 3 devices.</p>
<form method="post" action="/api/unlock"><input type="hidden" name="t" value="${esc(token)}"><button class="go" type="submit">Unlock on this device</button></form>`);

export const linkProblemPage = (baseUrl) =>
  page(400, 'Link no longer works', `<h1>That link no longer works</h1>
<p>It may have expired or been mistyped. You can get a fresh one in a few seconds with the email you bought with.</p>
<p><a class="btn go" href="${esc(baseUrl)}/?restore=1">Restore my access</a></p>`);

export const deviceLimitPage = (baseUrl, supportEmail) => page(403, 'Device limit reached', `<h1>This purchase is already on 3 devices</h1>
<p>Each purchase works on up to 3 devices, and all 3 are in use. Devices you have already unlocked keep working.</p>
${supportEmail ? `<p>Need to move to a new device? Email <a href="mailto:${esc(supportEmail)}">${esc(supportEmail)}</a> from your purchase address and we will free a slot.</p>` : '<p>Need to move to a new device? Reply to your purchase email and we will free a slot.</p>'}
<p><a class="btn" href="${esc(baseUrl)}/">Back to the book</a></p>`);

export const paymentProblemPage = (baseUrl, retryUrl, title, message) => page(402, title, `<h1>${esc(title)}</h1><p>${esc(message)}</p>
<p><a class="btn go" href="${esc(retryUrl)}">Try again</a> <a class="btn" href="${esc(baseUrl)}/">Back to the book</a></p>`);

export const unavailablePage = () => page(503, 'Temporarily unavailable', `<h1>Temporarily unavailable</h1><p>Please try again in a few minutes. If you were charged, you will not be charged twice.</p>`);
