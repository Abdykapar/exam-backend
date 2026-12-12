import type { Mail } from './mail.service.js';
import { escape, type Locale } from './templates.js';

/** A short notice with an optional button, in the same look as the code emails. */
function notice(to: string, subject: string, lines: string[], link?: { url: string; label: string }): Mail {
  const text = [...lines, ...(link ? ['', `${link.label}: ${link.url}`] : []), '', 'Bilim · bilim.biz'].join('\n');
  const body = lines
    .map((l, i) => `<tr><td style="font-size:16px;line-height:24px;${i ? 'padding-top:8px' : ''}">${escape(l)}</td></tr>`)
    .join('');
  const button = link
    ? `<tr><td style="padding:24px 0"><a href="${escape(link.url)}" style="display:inline-block;background:#0e7c66;color:#ffffff;text-decoration:none;font-weight:700;border-radius:12px;padding:12px 24px">${escape(link.label)}</a></td></tr>`
    : '';
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f2f6f5;font-family:Arial,Helvetica,sans-serif;color:#0b1f1a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;padding:32px">
<tr><td style="font-size:20px;font-weight:800;color:#0e7c66;padding-bottom:20px">Bilim</td></tr>
${body}${button}
<tr><td style="font-size:12px;color:#6f847e;padding-top:24px">Bilim · bilim.biz</td></tr>
</table></td></tr></table></body></html>`;
  return { to, subject, text, html };
}

const en = {
  invite: (school: string, inviter: string, days: number) => ({
    subject: `${inviter} invited you to teach at ${school} on Bilim`,
    lines: [
      'Hello,',
      `${inviter} invited you to join ${school} as a teacher on Bilim. You'll be able to create exams for the school.`,
      `The invitation is valid for ${days} days. If you don't have a Bilim account yet, create one with this email address.`,
    ],
    button: 'Accept invitation',
  }),
  joinRequest: (owner: string, teacher: string, email: string) => ({
    subject: `${teacher} wants to join your school on Bilim`,
    lines: [`Hi ${owner},`, `${teacher} (${email}) used your school's join code and is waiting for your approval.`],
    button: 'Review requests',
  }),
  approved: (name: string, school: string) => ({
    subject: `You've joined ${school} on Bilim`,
    lines: [`Hi ${name},`, `${school} approved your request. You can now create exams for the school.`],
    button: 'Open dashboard',
  }),
  schoolActive: (name: string, school: string, url: string) => ({
    subject: `${school} is now live on Bilim`,
    lines: [`Hi ${name},`, `Your school page was approved and is now public at ${url}.`],
    button: 'Open school page',
  }),
  postSubmitted: (owner: string, author: string, title: string) => ({
    subject: `${author} sent a news post for review: ${title}`,
    lines: [`Hi ${owner},`, `${author} wrote "${title}" for your school's site. It goes online once you publish it.`],
    button: 'Review post',
  }),
  postPublished: (name: string, title: string, school: string) => ({
    subject: `Your post "${title}" is published`,
    lines: [`Hi ${name},`, `"${title}" is now on the ${school} site.`],
    button: 'Open post',
  }),
  postRejected: (name: string, title: string, note: string) => ({
    subject: `Your post "${title}" needs changes`,
    lines: [`Hi ${name},`, `Your school's owner sent "${title}" back with this note:`, note, 'Edit the post and send it again when it is ready.'],
    button: 'Edit post',
  }),
  schoolSuspended: (name: string, school: string) => ({
    subject: `${school} was suspended on Bilim`,
    lines: [
      `Hi ${name},`,
      `The public page of ${school} is no longer available. Your exams and results are kept. Reply to this email or contact support to find out more.`,
    ],
  }),
};

// TODO(i18n): Kyrgyz and Russian copies are English until translated (same as templates.ts).
const COPY: Record<Locale, typeof en> = { en, ky: en, ru: en };

export function schoolInviteEmail(o: { to: string; school: string; inviter: string; url: string; days: number; locale: Locale }) {
  const c = COPY[o.locale].invite(o.school, o.inviter, o.days);
  return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
}

export function joinRequestEmail(o: { to: string; owner: string; teacher: string; teacherEmail: string; url: string; locale: Locale }) {
  const c = COPY[o.locale].joinRequest(o.owner, o.teacher, o.teacherEmail);
  return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
}

export function joinApprovedEmail(o: { to: string; name: string; school: string; url: string; locale: Locale }) {
  const c = COPY[o.locale].approved(o.name, o.school);
  return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
}

export function schoolStatusEmail(o: {
  to: string;
  name: string;
  school: string;
  status: 'active' | 'suspended';
  url: string;
  locale: Locale;
}) {
  const copy = COPY[o.locale];
  if (o.status === 'active') {
    const c = copy.schoolActive(o.name, o.school, o.url);
    return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
  }
  const c = copy.schoolSuspended(o.name, o.school);
  return notice(o.to, c.subject, c.lines);
}

export function postSubmittedEmail(o: { to: string; owner: string; author: string; title: string; url: string; locale: Locale }) {
  const c = COPY[o.locale].postSubmitted(o.owner, o.author, o.title);
  return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
}

export function postPublishedEmail(o: { to: string; name: string; title: string; school: string; url: string; locale: Locale }) {
  const c = COPY[o.locale].postPublished(o.name, o.title, o.school);
  return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
}

export function postRejectedEmail(o: { to: string; name: string; title: string; note: string; url: string; locale: Locale }) {
  const c = COPY[o.locale].postRejected(o.name, o.title, o.note);
  return notice(o.to, c.subject, c.lines, { url: o.url, label: c.button });
}
