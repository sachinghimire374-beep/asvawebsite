import { describe, expect, it } from 'vitest';
import { DEFAULT_INTERVIEW_TIMEZONE, formatZonedDateTime, zonedTimeToUtc } from '@asva/shared';
import { emailFrom, type Env } from '../config/env.js';
import { isEmailAddress } from './email.service.js';
import { renderEmail } from './templates.js';

const env = (over: Partial<Env>) => ({ ...over } as Env);

describe('sender address', () => {
  it('combines a display name with a bare address', () => {
    expect(emailFrom(env({ EMAIL_FROM: 'noreply@asva.com.np', EMAIL_FROM_NAME: 'ASVA Innovation Lab' }))).toBe('"ASVA Innovation Lab" <noreply@asva.com.np>');
  });

  it('leaves an address that already carries a name untouched', () => {
    expect(emailFrom(env({ EMAIL_FROM: 'ASVA Innovation Lab <noreply@asva.com.np>', EMAIL_FROM_NAME: 'Ignored' }))).toBe('ASVA Innovation Lab <noreply@asva.com.np>');
  });

  it('strips characters that could break out of the header', () => {
    expect(emailFrom(env({ EMAIL_FROM: 'noreply@asva.com.np', EMAIL_FROM_NAME: 'Bad"\r\nBcc: victim@example.com' }))).toBe('"BadBcc: victim@example.com" <noreply@asva.com.np>');
  });

  it('is undefined when no sender is configured', () => {
    expect(emailFrom(env({ EMAIL_FROM: undefined, EMAIL_FROM_NAME: 'ASVA' }))).toBeUndefined();
  });
});

describe('recipient validation', () => {
  it('accepts ordinary addresses and rejects junk', () => {
    expect(isEmailAddress('candidate@example.com')).toBe(true);
    expect(isEmailAddress('candidate@mail.example.co.uk')).toBe(true);
    expect(isEmailAddress('no-at-sign')).toBe(false);
    expect(isEmailAddress('two@@example.com')).toBe(false);
    expect(isEmailAddress('spaces in@example.com')).toBe(false);
    expect(isEmailAddress('no@tld')).toBe(false);
    expect(isEmailAddress(undefined)).toBe(false);
    expect(isEmailAddress('')).toBe(false);
  });
});

describe('interview invitation template', () => {
  const when = zonedTimeToUtc('2026-12-05', '14:30', DEFAULT_INTERVIEW_TIMEZONE);
  const render = (notice?: string) =>
    renderEmail('Interview Invitation – ASVA Innovation Lab', {
      companyName: 'Asva Innovation Lab Pvt. Ltd.',
      siteUrl: 'https://asva.com.np',
      preheader: 'Interview details',
      notice,
      heading: 'You are invited to an interview, Sita Sharma',
      paragraphs: ['Thank you for your interest in Backend Engineer.'],
      rows: [
        ['Applicant', 'Sita Sharma'],
        ['Position applied for', 'Backend Engineer'],
        ['Date & time', formatZonedDateTime(when, DEFAULT_INTERVIEW_TIMEZONE)],
        ['Interview mode', 'Online'],
        ['Meeting link', 'https://meet.example.com/abc'],
        ['Additional instructions', null],
      ],
      signOff: ['Kind regards,', 'Recruitment Team — ASVA Innovation Lab'],
    });

  it('renders every interview detail in both the HTML and the text part', () => {
    const email = render();
    for (const part of [email.html, email.text]) {
      expect(part).toContain('Sita Sharma');
      expect(part).toContain('Backend Engineer');
      expect(part).toContain('5 December 2026');
      expect(part).toContain('02:30 pm');
      expect(part).toContain('Online');
      expect(part).toContain('https://meet.example.com/abc');
      expect(part).toContain('Recruitment Team');
    }
    // Empty rows are dropped rather than rendered blank.
    expect(email.html).not.toContain('Additional instructions');
  });

  it('uses only mail-client-safe markup: tables, inline styles, no scripts', () => {
    const { html } = render();
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('role="presentation"');
    expect(html).toContain('max-width:600px');
    expect(html).toContain('name="viewport"');
    expect(html).not.toMatch(/<script|<style|position:\s*(absolute|fixed)|display:\s*flex|display:\s*grid/i);
  });

  it('flags an updated schedule when a notice is given', () => {
    const email = render('Updated interview schedule — this replaces the details sent to you earlier.');
    expect(email.html).toContain('Updated interview schedule');
    expect(email.text.startsWith('UPDATED INTERVIEW SCHEDULE')).toBe(true);
  });

  it('escapes candidate-supplied values so a name cannot inject markup', () => {
    const { html } = renderEmail('Application Received – ASVA Innovation Lab', {
      companyName: 'Asva',
      siteUrl: 'https://asva.com.np',
      preheader: 'x',
      heading: 'Thank you for applying, <img src=x onerror=alert(1)>',
      paragraphs: ['ok'],
      rows: [['Applicant', '"><script>alert(1)</script>']],
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });
});
