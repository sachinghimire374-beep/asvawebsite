export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** A single detail line: label, value, and an optional leading glyph. */
export type DetailRow = [string, string | null | undefined, string?];

/** A prominent fact shown in the highlight card above the detail table. */
export interface Highlight {
  label: string;
  value: string | null | undefined;
  /** Short text glyph rendered in the leading badge, e.g. a date or clock mark. */
  glyph?: string;
}

interface LayoutOptions {
  companyName: string;
  siteUrl: string;
  preheader: string;
  /** Small uppercase label above the heading, e.g. 'Interview invitation'. */
  eyebrow?: string;
  heading: string;
  /** Short line under the heading, set slightly larger than the body copy. */
  subheading?: string;
  paragraphs: string[];
  /** Emphasised facts (date, time, mode) shown in a tinted card. */
  highlights?: Highlight[];
  /** Optional title above the detail table. */
  detailsTitle?: string;
  rows?: DetailRow[];
  button?: { label: string; href: string };
  /** Plain text under the button, e.g. the raw URL as a fallback. */
  buttonNote?: string;
  /** Soft bordered box after the body, e.g. what to do if you cannot attend. */
  callout?: { title: string; body: string };
  /** Highlighted banner above the body, e.g. to flag an updated interview schedule. */
  notice?: string;
  /** Sign-off above the footer, e.g. 'Recruitment Team, ASVA Innovation Lab'. */
  signOff?: string[];
  footerNote?: string;
}

/* Brand palette. Kept here so every transactional email stays visually consistent. */
const INK = '#0B1736'; // navy — headings, header band
const INK_SOFT = '#4A5A7D'; // muted navy — labels, secondary copy
const ACCENT = '#2F6BFF'; // primary blue — buttons, links
const LINE = '#E3E8F2'; // hairline borders
const SURFACE = '#F7F9FC'; // card fill
const PAGE = '#EEF2F8'; // page background

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif";

/**
 * Accessible, table-based email layout with a text wordmark (images are often blocked by mail
 * clients). Fully fluid rather than media-query based, so it reads correctly in Gmail, Outlook
 * and mobile clients that strip `<style>`. Every dynamic value is HTML-escaped.
 */
export function renderEmail(subject: string, o: LayoutOptions): RenderedEmail {
  const present = (v: string | null | undefined) => v !== null && v !== undefined && v !== '';

  const highlights = (o.highlights ?? []).filter((h) => present(h.value));
  const highlightsHtml = highlights.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:0 0 24px">
<tr><td bgcolor="${SURFACE}" style="background:${SURFACE};border:1px solid ${LINE};border-left:4px solid ${ACCENT};border-radius:12px;padding:6px 20px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${highlights
        .map(
          (h) =>
            `<tr><td width="34" valign="top" style="padding:12px 12px 12px 0"><div style="width:34px;height:34px;line-height:34px;text-align:center;background:#FFFFFF;border:1px solid ${LINE};border-radius:9px;font-size:15px;color:${ACCENT}">${escapeHtml(h.glyph ?? '•')}</div></td>
<td valign="middle" style="padding:12px 0"><div style="font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:${INK_SOFT};font-weight:700;padding-bottom:3px">${escapeHtml(h.label)}</div><div style="font-size:17px;line-height:1.35;color:${INK};font-weight:700">${escapeHtml(h.value)}</div></td></tr>`,
        )
        .join('')}</table></td></tr></table>`
    : '';

  const rows = (o.rows ?? []).filter(([, v]) => present(v));
  const rowsHtml = rows.length
    ? `${
        o.detailsTitle
          ? `<div style="font-size:12px;letter-spacing:1.4px;text-transform:uppercase;color:${INK_SOFT};font-weight:700;margin:0 0 10px">${escapeHtml(o.detailsTitle)}</div>`
          : ''
      }<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:0 0 24px">
<tr><td style="border:1px solid ${LINE};border-radius:12px;padding:4px 20px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-size:14px">${rows
        .map(
          ([k, v, glyph], index) =>
            `<tr><td style="padding:14px 0;${index < rows.length - 1 ? `border-bottom:1px solid ${LINE};` : ''}font-size:12px;letter-spacing:0.6px;text-transform:uppercase;color:${INK_SOFT};font-weight:700;width:40%;vertical-align:top">${
              glyph ? `<span style="color:${ACCENT};font-weight:400">${escapeHtml(glyph)}</span>&nbsp;` : ''
            }${escapeHtml(k)}</td><td style="padding:14px 0;${index < rows.length - 1 ? `border-bottom:1px solid ${LINE};` : ''}font-size:15px;line-height:1.55;color:${INK};font-weight:600;white-space:pre-wrap;word-break:break-word;vertical-align:top">${escapeHtml(v)}</td></tr>`,
        )
        .join('')}</table></td></tr></table>`
    : '';

  const notice = o.notice
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:0 0 24px"><tr><td bgcolor="#FFF6E8" style="background:#FFF6E8;border:1px solid #F3D9AC;border-left:4px solid #B25E00;border-radius:10px;padding:14px 16px;color:#6B3B00;font-size:14px;line-height:1.55;font-weight:600">${escapeHtml(o.notice)}</td></tr></table>`
    : '';

  const callout = o.callout
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:0 0 24px"><tr><td bgcolor="${SURFACE}" style="background:${SURFACE};border:1px solid ${LINE};border-radius:12px;padding:16px 20px">
<div style="font-size:14px;color:${INK};font-weight:700;margin:0 0 6px">${escapeHtml(o.callout.title)}</div>
<div style="font-size:14px;line-height:1.6;color:${INK_SOFT}">${escapeHtml(o.callout.body)}</div></td></tr></table>`
    : '';

  const signOff = o.signOff?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:28px 0 0"><tr><td style="border-top:1px solid ${LINE};padding-top:20px;font-size:15px;line-height:1.65;color:${INK_SOFT}">${o.signOff
        .map((line) => (line === '' ? '<br>' : escapeHtml(line)))
        .join('<br>')}</td></tr></table>`
    : '';

  // Table-wrapped button: Outlook ignores border-radius but still paints the solid bgcolor.
  const button = o.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="border-collapse:separate;margin:0 auto 10px"><tr>
<td bgcolor="${ACCENT}" align="center" style="background:${ACCENT};border-radius:10px"><a href="${escapeHtml(o.button.href)}" target="_blank" style="display:inline-block;padding:15px 34px;font-family:${FONT};font-size:16px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;letter-spacing:0.2px">${escapeHtml(o.button.label)}</a></td></tr></table>
${o.buttonNote ? `<div style="text-align:center;font-size:12px;line-height:1.6;color:${INK_SOFT};margin:0 0 24px;word-break:break-all">${escapeHtml(o.buttonNote)}</div>` : '<div style="height:14px;line-height:14px">&nbsp;</div>'}`
    : '';

  const paragraphs = o.paragraphs
    .map((p) => `<p style="font-size:15px;line-height:1.7;margin:0 0 14px;color:${INK_SOFT}">${escapeHtml(p)}</p>`)
    .join('');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:${PAGE};font-family:${FONT};color:${INK};-webkit-font-smoothing:antialiased">
<span style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(o.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAGE}" style="background:${PAGE}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid ${LINE};border-radius:16px;overflow:hidden">

<tr><td bgcolor="${INK}" style="background:${INK};padding:26px 32px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>
<td width="46" valign="middle" style="padding-right:14px"><div style="width:46px;height:46px;line-height:46px;text-align:center;background:${ACCENT};border-radius:12px;color:#FFFFFF;font-size:19px;font-weight:800;letter-spacing:0.5px">A</div></td>
<td valign="middle"><div style="color:#FFFFFF;font-size:21px;font-weight:800;letter-spacing:3.5px;line-height:1.1">ASVA</div><div style="color:#9FB2D8;font-size:10px;letter-spacing:2.4px;font-weight:600;padding-top:3px">INNOVATION LAB</div></td>
</tr></table></td></tr>
<tr><td height="4" bgcolor="${ACCENT}" style="background:${ACCENT};height:4px;line-height:4px;font-size:0">&nbsp;</td></tr>

<tr><td style="padding:34px 32px 30px">
${notice}${o.eyebrow ? `<div style="font-size:11px;letter-spacing:1.6px;text-transform:uppercase;color:${ACCENT};font-weight:800;margin:0 0 10px">${escapeHtml(o.eyebrow)}</div>` : ''}
<h1 style="font-size:25px;line-height:1.3;margin:0 0 ${o.subheading ? '10px' : '18px'};color:${INK};font-weight:800;letter-spacing:-0.3px">${escapeHtml(o.heading)}</h1>
${o.subheading ? `<p style="font-size:16px;line-height:1.6;margin:0 0 20px;color:${INK_SOFT}">${escapeHtml(o.subheading)}</p>` : ''}
${paragraphs}
<div style="height:10px;line-height:10px">&nbsp;</div>
${highlightsHtml}${rowsHtml}${button}${callout}${signOff}
</td></tr>

<tr><td bgcolor="${SURFACE}" style="background:${SURFACE};border-top:1px solid ${LINE};padding:24px 32px;color:${INK_SOFT};font-size:12px;line-height:1.7">
<div style="color:${INK};font-size:13px;font-weight:800;letter-spacing:2px;padding-bottom:8px">ASVA INNOVATION LAB</div>
${escapeHtml(o.footerNote ?? `You are receiving this email because of an interaction with ${o.companyName}.`)}<br>
We process personal data in line with our <a href="${escapeHtml(o.siteUrl)}/privacy-policy" style="color:${ACCENT};text-decoration:underline">Privacy Policy</a>. &middot; <a href="${escapeHtml(o.siteUrl)}" style="color:${ACCENT};text-decoration:underline">${escapeHtml(o.siteUrl.replace(/^https?:\/\//, ''))}</a><br>
<span style="color:#8B99B5">&copy; ${new Date().getFullYear()} ${escapeHtml(o.companyName)}. All rights reserved.</span>
</td></tr></table></td></tr></table></body></html>`;

  const text = [
    ...(o.notice ? [o.notice.toUpperCase(), ''] : []),
    ...(o.eyebrow ? [o.eyebrow.toUpperCase(), ''] : []),
    o.heading,
    '',
    ...(o.subheading ? [o.subheading, ''] : []),
    ...o.paragraphs,
    '',
    ...highlights.map((h) => `${h.label}: ${h.value}`),
    ...(highlights.length ? [''] : []),
    ...(o.detailsTitle && rows.length ? [o.detailsTitle, ''] : []),
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(o.button ? ['', `${o.button.label}: ${o.button.href}`] : []),
    ...(o.callout ? ['', o.callout.title, o.callout.body] : []),
    ...(o.signOff?.length ? ['', ...o.signOff] : []),
    '',
    '—',
    o.footerNote ?? `You are receiving this email because of an interaction with ${o.companyName}.`,
    `Privacy Policy: ${o.siteUrl}/privacy-policy`,
  ].join('\n');

  return { subject, html, text };
}
