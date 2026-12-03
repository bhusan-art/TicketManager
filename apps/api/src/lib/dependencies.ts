import { WORKER_HEARTBEAT_KEY, WORKER_MAIL_KEY, type MailDelivery } from '@ticketmanager/shared';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import type { Db } from '../db/client.js';

export function createRedis(url: string) {
  return new Redis(url, { maxRetriesPerRequest: null });
}

export const checks = {
  database: (db: Db) => async () => {
    await db.execute(sql`select 1`);
    return true;
  },
  redis: (redis: Redis) => async () => (await redis.ping()) === 'PONG',
  /** Up while the worker keeps refreshing its heartbeat (it expires two minutes after the last). */
  worker: (redis: Redis) => async () => (await redis.exists(WORKER_HEARTBEAT_KEY)) === 1,
};

export const workerLastSeen = (redis: Redis) => () => redis.get(WORKER_HEARTBEAT_KEY);

/** Where the worker last said it sends email, or null if it hasn't said (yet). */
export const mailDelivery = (redis: Redis) => async (): Promise<MailDelivery | null> => {
  const raw = await redis.get(WORKER_MAIL_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MailDelivery;
  } catch {
    return null;
  }
};
