import { z } from 'zod';
import { emailSchema } from './auth.js';
import type { DependencyStatus } from './health.js';

/** Redis key the worker refreshes on every outbox sweep. The API reads it for /health. */
export const WORKER_HEARTBEAT_KEY = 'ticketmanager:worker:heartbeat';
/** Gone this long after the last beat means the worker is down (a sweep runs every 15 s). */
export const WORKER_HEARTBEAT_TTL_SECONDS = 120;

/** Redis key where the worker publishes which mail server it sends through (no password). */
export const WORKER_MAIL_KEY = 'ticketmanager:worker:mail';

/**
 * Where the worker sends email, as it reported last. `catcher` means the built-in test mail
 * catcher (Mailpit): nothing reaches anyone's real inbox.
 */
export interface MailDelivery {
  mode: 'catcher' | 'smtp';
  host: string;
  port: number;
  /** 'tls' (port 465), 'starttls' (587) or 'none'. */
  security: 'tls' | 'starttls' | 'none';
  /** The account it signs in with, if any. Never the password. */
  user: string | null;
  from: string;
  /** Whether the worker could connect and sign in to the mail server, last time it checked. */
  connected: boolean;
  error: string | null;
  checkedAt: string;
}

/** Hosts that mean "the test mail catcher", not a real mailbox. */
export const isMailCatcher = (host: string, port: number) =>
  host === 'mailpit' || ((host === 'localhost' || host === '127.0.0.1') && port === 1025);

/** POST /admin/system/test-email: who to send it to (the admin themself when left out). */
export const testEmailSchema = z.object({ to: emailSchema.optional() });

export interface TestEmailResult {
  to: string;
  delivery: MailDelivery | null;
}

/** A backup older than this is reported as overdue (nightly, with some slack). */
export const BACKUP_OVERDUE_HOURS = 26;

export const BACKUP_RUN_STATUSES = ['ok', 'failed'] as const;
export type BackupRunStatus = (typeof BACKUP_RUN_STATUSES)[number];

/** One nightly (or manual) database backup, as recorded by the backup service. */
export interface BackupRun {
  id: number;
  status: BackupRunStatus;
  file: string | null;
  sizeBytes: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

/** What Admins see on the dashboard: services, the worker, email and backups. */
export interface SystemStatus {
  version: string;
  uptimeSeconds: number;
  checks: Record<string, DependencyStatus>;
  worker: { lastSeenAt: string | null };
  email: {
    pending: number;
    failed: number;
    oldestPendingAt: string | null;
    /** Null until the worker has reported (older worker, or not started). */
    delivery: MailDelivery | null;
  };
  backups: {
    lastSuccessAt: string | null;
    /** No successful backup in BACKUP_OVERDUE_HOURS (or ever). */
    overdue: boolean;
    recent: BackupRun[];
  };
}

/** The Record Voucher's logo: GET /voucher-logo/info and the admin's upload and reset. */
export interface VoucherLogoInfo {
  /** An admin uploaded it (false: the logo that came with the app). */
  custom: boolean;
  /** False only when there is no logo at all. */
  hasLogo: boolean;
  updatedAt: string | null;
  /** Changes whenever the image does; add it to the image URL so browsers fetch the new one. */
  version: string | null;
}
