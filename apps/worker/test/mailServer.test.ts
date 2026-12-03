import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import {
  describeDelivery,
  explainSmtpError,
  smtpSecurity,
  transportOptions,
} from '../src/mailServer.js';

const config = (env: Record<string, string>) => loadConfig({ ...env });

describe('mail server settings', () => {
  it('treats the defaults as the test mail catcher', () => {
    const c = config({});
    expect(smtpSecurity(c)).toBe('none');
    const d = describeDelivery(c, { connected: true, error: null });
    expect(d.mode).toBe('catcher');
    expect(config({ SMTP_HOST: 'mailpit' }).SMTP_HOST).toBe('mailpit');
    expect(describeDelivery(config({ SMTP_HOST: 'mailpit' }), d).mode).toBe('catcher');
  });

  it('uses TLS on port 465 even when SMTP_SECURE is left false', () => {
    const c = config({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '465', SMTP_SECURE: 'false' });
    expect(smtpSecurity(c)).toBe('tls');
    expect(transportOptions(c)).toMatchObject({ secure: true, requireTLS: false });
  });

  it('requires STARTTLS on port 587 so the password never goes in the clear', () => {
    const c = config({
      SMTP_HOST: 'smtp.office365.com',
      SMTP_PORT: '587',
      SMTP_USER: 'expenses@example.com',
      SMTP_PASSWORD: 'secret',
    });
    expect(transportOptions(c)).toMatchObject({
      secure: false,
      requireTLS: true,
      auth: { user: 'expenses@example.com', pass: 'secret' },
    });
    const d = describeDelivery(c, { connected: false, error: 'x' });
    expect(d).toMatchObject({ mode: 'smtp', security: 'starttls', user: 'expenses@example.com' });
    expect(JSON.stringify(d)).not.toContain('secret');
  });

  it('explains common failures', () => {
    const c = config({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '465' });
    expect(explainSmtpError({ code: 'EAUTH', message: '535 bad' }, c)).toMatch(/app password/);
    expect(explainSmtpError({ code: 'EDNS', message: 'getaddrinfo ENOTFOUND' }, c)).toMatch(
      /Could not find/,
    );
    expect(explainSmtpError({ code: 'ETIMEDOUT', message: 'Connection timeout' }, c)).toMatch(
      /No answer from smtp.gmail.com:465/,
    );
  });
});
