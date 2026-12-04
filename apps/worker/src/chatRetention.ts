import type pg from 'pg';

/** Days a chat is kept after its claim or advance is finished (bhusan's choice, 2026-11-30). */
export const CHAT_KEEP_DAYS = 90;

/**
 * Deletes the chat on claims and advances that finished more than `days` ago. Finished means:
 * a claim paid, rejected or cancelled (or, when it was settled against an advance, that advance
 * closed); an advance closed, rejected or cancelled. Claims still in progress keep their chat
 * however old it is. The claim, its history and the audit log are never touched.
 */
export async function purgeOldChats(pool: pg.Pool, days = CHAT_KEEP_DAYS, now = new Date()) {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  // Messages first (older ones have no key), then the chat keys and every wrapped copy of them.
  const purge = async (table: 'chat_messages' | 'chat_keys') => {
    const vouchers = await pool.query(
      `delete from ${table} m
         using vouchers v
         left join advances a on a.id = v.advance_id
        where m.voucher_id = v.id
          and coalesce(
                case
                  when v.approval_status = 'cancelled' then v.cancelled_at
                  when v.approval_status in ('manager_rejected', 'accounts_rejected', 'director_rejected')
                    then v.decided_at
                  when v.payment_status = 'paid' then v.paid_at
                  when v.payment_status = 'against_advance' and a.status = 'closed' then a.closed_at
                end,
                'infinity'::timestamptz
              ) < $1`,
      [cutoff],
    );
    const advances = await pool.query(
      `delete from ${table} m
         using advances a
        where m.advance_id = a.id
          and coalesce(
                case
                  when a.status = 'closed' then a.closed_at
                  when a.status in ('manager_rejected', 'accounts_rejected', 'director_rejected')
                    then a.decided_at
                  when a.status = 'cancelled' then a.updated_at
                end,
                'infinity'::timestamptz
              ) < $1`,
      [cutoff],
    );
    return { vouchers: vouchers.rowCount ?? 0, advances: advances.rowCount ?? 0 };
  };
  const removed = await purge('chat_messages');
  await purge('chat_keys');
  return removed;
}
