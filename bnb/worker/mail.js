// Transactional email through Resend. Swapping providers means replacing this
// one function; nothing else knows who delivers the mail.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function sendUnlockEmail(cfg, to, link, { restored = false } = {}) {
  if (!cfg.resendKey || !cfg.mailFrom) throw new Error('mail not configured (RESEND_API_KEY / MAIL_FROM)');
  const subject = restored ? 'Your fresh Built, Not Bought access link' : 'Your Built, Not Bought access link';
  const lead = restored ? 'Here is a fresh link to open the book on this device.' : 'Thank you. Your book is unlocked on the device you bought on. Use this link to open it anywhere else.';
  const text = `${lead}\n\n${link}\n\nIt works on up to 3 devices and stays valid for 30 days. If you did not ask for this, you can ignore it.\n`;
  const html = `<p>${esc(lead)}</p><p><a href="${esc(link)}">Open Built, Not Bought</a></p><p style="color:#555;font-size:14px">It works on up to 3 devices and stays valid for 30 days. If you did not ask for this, you can ignore it.</p>`;
  const res = await fetch(`${cfg.resendBase}/emails`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.resendKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: cfg.mailFrom, to: [to], subject, text, html }),
  });
  if (!res.ok) throw new Error(`resend failed: ${res.status}`);
}
