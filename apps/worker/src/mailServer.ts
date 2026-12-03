import { isMailCatcher, type MailDelivery } from '@ticketmanager/shared';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import type { WorkerConfig } from './config.js';

type SmtpConfig = Pick<
  WorkerConfig,
  'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_SECURE' | 'SMTP_USER' | 'SMTP_PASSWORD' | 'MAIL_FROM'
>;

/**
 * Port 465 always means TLS from the start, whatever SMTP_SECURE says. Any other real mail server
 * must upgrade with STARTTLS before the password is sent; only the local catcher may stay plain.
 */
export function smtpSecurity(config: SmtpConfig): MailDelivery['security'] {
  if (config.SMTP_SECURE || config.SMTP_PORT === 465) return 'tls';
  if (isMailCatcher(config.SMTP_HOST, config.SMTP_PORT)) return 'none';
  return 'starttls';
}

export function transportOptions(config: SmtpConfig): SMTPTransport.Options {
  const security = smtpSecurity(config);
  return {
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    // Fail fast when the mail server is unreachable, so one bad send doesn't hold up the rest.
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  };
}

/** Turns nodemailer's errors into a line an admin can act on. */
export function explainSmtpError(err: unknown, config: SmtpConfig): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  const where = `${config.SMTP_HOST}:${config.SMTP_PORT}`;
  const raw = (e.message ?? String(err)).slice(0, 300);
  if (e.code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 534) {
    return `The mail server refused the username or password (${raw}). Gmail and Microsoft 365 need an app password, not the normal one.`;
  }
  if (e.code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/.test(raw)) {
    return `Could not find the mail server "${config.SMTP_HOST}". Check SMTP_HOST.`;
  }
  if (e.code === 'ETIMEDOUT' || /timeout/i.test(raw)) {
    return `No answer from ${where}. Check SMTP_HOST and SMTP_PORT, and that the server may connect out on port ${config.SMTP_PORT}.`;
  }
  if (e.code === 'ESOCKET' || e.code === 'ECONNECTION' || /ECONNREFUSED|ECONNRESET/.test(raw)) {
    if (/wrong version number|ssl/i.test(raw)) {
      return `TLS mismatch talking to ${where}. Use port 465 with SMTP_SECURE=true, or port 587 with SMTP_SECURE=false.`;
    }
    return `Could not connect to ${where} (${raw}).`;
  }
  return raw;
}

/** What the worker publishes for the admin's status card. Never includes the password. */
export function describeDelivery(
  config: SmtpConfig,
  check: { connected: boolean; error: string | null },
  now = new Date(),
): MailDelivery {
  return {
    mode: isMailCatcher(config.SMTP_HOST, config.SMTP_PORT) ? 'catcher' : 'smtp',
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    security: smtpSecurity(config),
    user: config.SMTP_USER || null,
    from: config.MAIL_FROM,
    connected: check.connected,
    error: check.error,
    checkedAt: now.toISOString(),
  };
}
