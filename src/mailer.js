import nodemailer from 'nodemailer';

// Sends mail through SMTP when it is configured. Without SMTP settings the
// message is printed to the server log instead, so the app works out of the box.
export function createMailer(env = process.env) {
  const from = env.MAIL_FROM || 'Gather <no-reply@localhost>';
  let transport = null;

  if (env.SMTP_URL) {
    transport = nodemailer.createTransport(env.SMTP_URL);
  } else if (env.SMTP_HOST) {
    transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: env.SMTP_SECURE === 'true' || Number(env.SMTP_PORT) === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
  }

  return {
    configured: Boolean(transport),
    /** @returns {Promise<'sent'|'logged'>} */
    async send({ to, subject, text, html }) {
      if (!transport) {
        console.log(`\n[mail not configured, logging instead]\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`);
        return 'logged';
      }
      await transport.sendMail({ from, to, subject, text, html });
      return 'sent';
    },
  };
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function prettyDate(iso, opts = {}) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC', ...opts,
  });
}

function layout(bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#faf4ee;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#2d211b">
<div style="max-width:520px;margin:0 auto;padding:28px 20px">
<div style="background:#fff;border-radius:14px;padding:28px 24px;border:1px solid #eddcce">${bodyHtml}</div>
<p style="font-size:12px;color:#9a877b;text-align:center;margin-top:16px">Sent by Gather, a group date finder. No account needed.</p>
</div></body></html>`;
}

function button(href, label) {
  return `<p style="margin:24px 0"><a href="${esc(href)}" style="background:#c2410c;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600;display:inline-block">${esc(label)}</a></p>`;
}

export function inviteEmail({ event, link }) {
  const range = `${prettyDate(event.start_date, { weekday: undefined })} – ${prettyDate(event.end_date, { weekday: undefined })}`;
  const subject = `${event.creator_name} invited you: ${event.title}`;
  const text = `${event.creator_name} is planning "${event.title}" and wants to know which days work for you.

Dates being considered: ${range}
${event.description ? `\n${event.description}\n` : ''}
Pick the days that work for you (no sign-up needed):
${link}
`;
  const html = layout(`
<h1 style="font-size:22px;margin:0 0 8px">${esc(event.title)}</h1>
<p style="margin:0 0 16px;color:#6d5a4f">${esc(event.creator_name)} wants to know which days work for you.</p>
<p style="margin:0"><strong>Dates being considered:</strong><br>${esc(range)}</p>
${event.description ? `<p style="white-space:pre-wrap">${esc(event.description)}</p>` : ''}
${button(link, 'Pick the days that work')}
<p style="font-size:13px;color:#9a877b">No sign-up needed. Just type your name and tap the days you're free.</p>`);
  return { subject, text, html };
}

export function signInEmail({ link, circleName, addedBy }) {
  const subject = addedBy ? `${addedBy} added you as an organizer of ${circleName}` : 'Your Gather sign-in link';
  const intro = addedBy
    ? `${addedBy} added you as an organizer of "${circleName}" on Gather. You can create events, invite people and lock in dates.`
    : 'Tap the button to sign in to Gather on this device.';
  const text = `${intro}

Sign in (no password needed):
${link}

This link works once and expires in 60 minutes${addedBy ? '. If it has expired, go to the site and enter your email to get a new one.' : '. If you didn\'t ask for it, you can ignore this email.'}
`;
  const html = layout(`
<h1 style="font-size:22px;margin:0 0 8px">${addedBy ? `You're an organizer of ${esc(circleName)}` : 'Sign in to Gather'}</h1>
<p style="margin:0;color:#6d5a4f">${esc(intro)}</p>
${button(link, 'Sign in')}
<p style="font-size:13px;color:#9a877b">No password needed. This link works once and expires in 60 minutes.${addedBy ? ' If it has expired, go to the site and enter your email to get a new one.' : " If you didn't ask for it, you can ignore this email."}</p>`);
  return { subject, text, html };
}

export function finalEmail({ event, link }) {
  const when = prettyDate(event.final_date);
  const subject = `It's set: ${event.title} on ${when}`;
  const text = `${event.title} is happening on ${when}.
${event.final_message ? `\n${event.final_message}\n` : ''}
Details and who's coming:
${link}
`;
  const html = layout(`
<p style="margin:0;color:#c2410c;font-weight:600;text-transform:uppercase;letter-spacing:.04em;font-size:12px">It's set</p>
<h1 style="font-size:22px;margin:6px 0 4px">${esc(event.title)}</h1>
<p style="font-size:18px;margin:0 0 16px"><strong>${esc(when)}</strong></p>
${event.final_message ? `<p style="white-space:pre-wrap">${esc(event.final_message)}</p>` : ''}
${button(link, 'See details')}`);
  return { subject, text, html };
}
