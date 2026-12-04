import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeOldChats } from '../src/chatRetention.js';

const url = process.env.DATABASE_URL_TEST;

describe.skipIf(!url)('deleting old chats', () => {
  let pool: pg.Pool;
  let userId: string;
  const now = new Date('2026-11-30T00:00:00Z');
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url });
    await pool.query('drop schema if exists public cascade');
    await pool.query('drop schema if exists drizzle cascade');
    await pool.query('create schema public');
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL('../../api/drizzle', import.meta.url)),
    });
  });
  beforeEach(async () => {
    await pool.query('truncate chat_messages, vouchers, advances, users cascade');
    const { rows } = await pool.query<{ id: string }>(
      `insert into users (email, name, roles) values ('r@x.com', 'Rahul', '{employee}') returning id`,
    );
    userId = rows[0]!.id;
  });
  afterAll(async () => {
    await pool?.end();
  });

  async function insert(table: string, fields: Record<string, unknown>) {
    const cols = Object.keys(fields);
    const marks = cols.map((_, i) => `$${i + 1}`).join(', ');
    const { rows } = await pool.query<{ id: string }>(
      `insert into ${table} (${cols.join(', ')}) values (${marks}) returning id`,
      Object.values(fields),
    );
    return rows[0]!.id;
  }
  /** One message from before encryption, and one encrypted with the chat's key. */
  async function say(col: string, id: string) {
    await pool.query(
      `insert into chat_messages (${col}, author_id, author_role, body)
       values ($1, $2, 'employee', 'hi')`,
      [id, userId],
    );
    const keyId = await insert('chat_keys', { [col]: id, created_by: userId });
    await pool.query(
      `insert into chat_messages (${col}, author_id, author_role, body, key_id)
       values ($1, $2, 'employee', 'v1.iv.ct', $3)`,
      [id, userId, keyId],
    );
  }
  async function claim(fields: Record<string, unknown>) {
    const id = await insert('vouchers', {
      employee_id: userId,
      submitted_at: daysAgo(200),
      ...fields,
    });
    await say('voucher_id', id);
    return id;
  }
  async function advance(fields: Record<string, unknown>) {
    const id = await insert('advances', {
      employee_id: userId,
      purpose: 'Trip',
      requested_paise: 100,
      expected_date: '2026-01-01',
      ...fields,
    });
    await say('advance_id', id);
    return id;
  }
  const left = async () =>
    (
      await pool.query<{ id: string }>(
        'select distinct coalesce(voucher_id, advance_id) as id from chat_messages',
      )
    ).rows
      .map((r) => r.id)
      .sort();

  it('deletes chats 90 days after a claim or advance finished, and keeps the rest', async () => {
    const approved = { approval_status: 'approved' };
    await claim({ ...approved, payment_status: 'paid', paid_at: daysAgo(91) });
    const paidRecently = await claim({ ...approved, payment_status: 'paid', paid_at: daysAgo(30) });
    await claim({ approval_status: 'accounts_rejected', decided_at: daysAgo(120) });
    await claim({ approval_status: 'cancelled', cancelled_at: daysAgo(100) });
    const unpaid = await claim({
      ...approved,
      payment_status: 'payment_pending',
      decided_at: daysAgo(300),
    });
    const inReview = await claim({ approval_status: 'pending_accounts' });
    const closedAdv = await advance({ status: 'closed', closed_at: daysAgo(95) });
    const openAdv = await advance({ status: 'open' });
    await claim({ ...approved, payment_status: 'against_advance', advance_id: closedAdv });
    const taggedOpen = await claim({
      ...approved,
      payment_status: 'against_advance',
      advance_id: openAdv,
    });

    // Two messages per chat: one from before encryption, one encrypted.
    expect(await purgeOldChats(pool, 90, now)).toEqual({ vouchers: 8, advances: 2 });
    expect(await left()).toEqual([paidRecently, unpaid, inReview, openAdv, taggedOpen].sort());
    // The chat keys go with them.
    const keys = await pool.query<{ id: string }>(
      'select coalesce(voucher_id, advance_id) as id from chat_keys',
    );
    expect(keys.rows.map((r) => r.id).sort()).toEqual(await left());
    // The claims themselves stay.
    const { rows } = await pool.query<{ n: number }>('select count(*)::int as n from vouchers');
    expect(rows[0]!.n).toBe(8);
  });
});
