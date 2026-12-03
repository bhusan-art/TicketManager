import { writeFile } from 'node:fs/promises';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { pino } from 'pino';
import { loadConfig } from './config.js';
import { makeEmailProcessor, QUEUES } from './jobs.js';
import { purgeOldChats } from './chatRetention.js';
import { deliverDue } from './outbox.js';
import {
  WORKER_HEARTBEAT_KEY,
  WORKER_HEARTBEAT_TTL_SECONDS,
  WORKER_MAIL_KEY,
} from '@ticketmanager/shared';
import { describeDelivery, explainSmtpError, transportOptions } from './mailServer.js';

/** Docker's health check looks at this file's age. */
const HEARTBEAT_FILE = '/tmp/worker-heartbeat';

const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL });
const connection = { url: config.REDIS_URL };
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 3 });

const transport = nodemailer.createTransport(transportOptions(config));

const queue = new Queue(QUEUES.email, { connection });
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });

/**
 * Shows the worker is alive and its job loop is running: a Redis key the API's health check
 * reads, and a file Docker's health check looks at. Beats on every outbox sweep.
 */
async function beat() {
  const at = new Date().toISOString();
  try {
    await redis.set(WORKER_HEARTBEAT_KEY, at, 'EX', WORKER_HEARTBEAT_TTL_SECONDS);
    await writeFile(HEARTBEAT_FILE, at);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Heartbeat failed');
  }
}

/** How often the worker re-checks that it can sign in to the mail server. */
const MAIL_CHECK_MINUTES = 10;
let lastMailCheck = 0;

/**
 * Connects and signs in to the mail server (without sending anything) and publishes the result,
 * so Admin can see where email goes and whether it works.
 */
async function checkMailServer() {
  lastMailCheck = Date.now();
  let check: { connected: boolean; error: string | null };
  try {
    await transport.verify();
    check = { connected: true, error: null };
  } catch (err) {
    check = { connected: false, error: explainSmtpError(err, config) };
    logger.warn({ err: check.error }, 'Mail server check failed');
  }
  const delivery = describeDelivery(config, check);
  try {
    await redis.set(WORKER_MAIL_KEY, JSON.stringify(delivery), 'EX', 24 * 60 * 60);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Could not publish the mail server status');
  }
  return delivery;
}

// Emails jobs queued by an older API carry the email itself; finish those directly.
const legacy = makeEmailProcessor(transport, config.MAIL_FROM);

const emailWorker = new Worker(
  QUEUES.email,
  async (job) => {
    if (job.name === 'send') return legacy(job);
    await beat();
    const result = await deliverDue(
      pool,
      async (mail) => {
        const info = await transport.sendMail({ from: config.MAIL_FROM, ...mail });
        return { messageId: info.messageId };
      },
      {
        publicUrl: config.PUBLIC_URL,
        onError: (email, err) => {
          logger.warn(
            { emailId: email.id, attempt: email.attempts, err: err.message },
            'Email failed',
          );
          // Show the reason on the status card soon, without checking on every failure.
          if (Date.now() - lastMailCheck > 60_000) void checkMailServer();
        },
      },
    );
    if (result.sent || result.retrying || result.failed) logger.info(result, 'Outbox delivered');
    await beat();
    return result;
  },
  // One at a time: each run drains everything that is due.
  { connection, concurrency: 1 },
);

emailWorker.on('failed', (job, err) =>
  logger.warn({ jobId: job?.id, err: err.message }, 'Email job failed'),
);
emailWorker.on('ready', () => {
  logger.info('Worker connected to Redis');
  void beat();
});

void checkMailServer().then((d) =>
  logger.info(
    { mode: d.mode, host: d.host, port: d.port, security: d.security, connected: d.connected },
    d.mode === 'catcher'
      ? 'Email goes to the test mail catcher (Mailpit), not to real inboxes'
      : 'Email goes out through the mail server',
  ),
);
const mailTimer = setInterval(() => void checkMailServer(), MAIL_CHECK_MINUTES * 60 * 1000);

// Sweep regularly, so retries go out and nothing waits on a lost wake-up.
await queue.upsertJobScheduler(
  'outbox-sweep',
  { every: config.OUTBOX_SWEEP_SECONDS * 1000 },
  { name: 'deliver', data: {}, opts: { removeOnComplete: true, removeOnFail: 100 } },
);

/** Old chats on finished claims and advances: on start, then every 6 hours. */
async function cleanChats() {
  try {
    const removed = await purgeOldChats(pool);
    if (removed.vouchers || removed.advances) logger.info(removed, 'Old chat messages deleted');
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Chat cleanup failed');
  }
}
void cleanChats();
const chatTimer = setInterval(() => void cleanChats(), 6 * 60 * 60 * 1000);

async function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down worker');
  clearInterval(chatTimer);
  clearInterval(mailTimer);
  await emailWorker.close();
  await queue.close();
  redis.disconnect();
  await pool.end();
  transport.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
