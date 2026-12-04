import {
  CHAT_INBOX_LIMIT,
  chatDeviceQuerySchema,
  type ChatConversation,
  type ChatInbox,
  type Role,
} from '@ticketmanager/shared';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { Router } from 'express';
import { requireAuth } from '../auth/middleware.js';
import type { DbOrTx } from '../db/client.js';
import { advances, chatKeys, chatMessages, notifications, users, vouchers } from '../db/schema.js';
import { parseQuery } from '../http/validate.js';
import { keyAccess } from './keys.js';
import { canViewAdvance } from '../advances/workflow.js';
import { canView } from '../vouchers/workflow.js';
import type { Services } from '../services.js';

type Kind = ChatConversation['kind'];
interface Caller {
  userId: string;
  activeRole: Role;
  roles: Role[];
}

/** The review stage that waits on each reviewer role. */
const STAGE_FOR: Partial<
  Record<Role, 'pending_manager' | 'pending_accounts' | 'pending_director'>
> = {
  manager: 'pending_manager',
  accounts: 'pending_accounts',
  director: 'pending_director',
};

/** Claims or advances the caller wrote on, or was told about, in a chat. */
async function touched(db: DbOrTx, kind: Kind, userId: string) {
  const col = kind === 'voucher' ? chatMessages.voucherId : chatMessages.advanceId;
  const wrote = await db
    .selectDistinct({ id: col })
    .from(chatMessages)
    .where(and(eq(chatMessages.authorId, userId), isNotNull(col)));
  const told = await db
    .selectDistinct({ id: notifications.entityId })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.eventType, 'chat'),
        eq(notifications.entityType, kind),
      ),
    );
  return [...wrote, ...told].map((r) => r.id).filter((id): id is string => !!id);
}

/** The newest message on each of the given claims or advances. */
async function lastMessages(db: DbOrTx, kind: Kind, ids: string[]) {
  const col = kind === 'voucher' ? chatMessages.voucherId : chatMessages.advanceId;
  if (ids.length === 0) return new Map<string, ChatConversation['lastMessage']>();
  const rows = await db
    .selectDistinctOn([col], {
      parent: col,
      body: chatMessages.body,
      keyId: chatMessages.keyId,
      authorId: chatMessages.authorId,
      name: users.name,
      createdAt: chatMessages.createdAt,
    })
    .from(chatMessages)
    .innerJoin(users, eq(users.id, chatMessages.authorId))
    .where(inArray(col, ids))
    .orderBy(col, desc(chatMessages.id));
  return new Map(
    rows.map((r) => [
      r.parent!,
      {
        body: r.body,
        keyId: r.keyId,
        author: { id: r.authorId, name: r.name },
        createdAt: r.createdAt.toISOString(),
      },
    ]),
  );
}

async function unreadIds(db: DbOrTx, userId: string) {
  const rows = await db
    .selectDistinct({ id: notifications.entityId })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.eventType, 'chat'),
        isNull(notifications.readAt),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * Which claims belong in the caller's chat panel: their own submitted ones, the ones waiting on
 * them in the role they're working in, and any chat they've written in or been told about.
 */
async function voucherCandidates(db: DbOrTx, caller: Caller) {
  const ids = await touched(db, 'voucher', caller.userId);
  const mine: SQL[] = [];
  if (caller.activeRole === 'employee') mine.push(eq(vouchers.employeeId, caller.userId));
  const stage = STAGE_FOR[caller.activeRole];
  if (stage === 'pending_manager') {
    mine.push(and(eq(vouchers.approvalStatus, stage), eq(vouchers.managerId, caller.userId))!);
  } else if (stage) {
    mine.push(eq(vouchers.approvalStatus, stage));
  }
  if (ids.length > 0) mine.push(inArray(vouchers.id, ids));
  if (mine.length === 0) return [];
  return db
    .select({
      id: vouchers.id,
      number: vouchers.number,
      purpose: vouchers.purpose,
      employeeId: vouchers.employeeId,
      employeeName: users.name,
      managerId: vouchers.managerId,
      enteredById: vouchers.enteredById,
      approvalStatus: vouchers.approvalStatus,
      accountsReviewStartedAt: vouchers.accountsReviewStartedAt,
      submittedAt: vouchers.submittedAt,
    })
    .from(vouchers)
    .innerJoin(users, eq(users.id, vouchers.employeeId))
    .where(and(isNotNull(vouchers.submittedAt), or(...mine)))
    .orderBy(desc(vouchers.submittedAt))
    .limit(CHAT_INBOX_LIMIT * 3);
}

async function advanceCandidates(db: DbOrTx, caller: Caller) {
  const ids = await touched(db, 'advance', caller.userId);
  const mine: SQL[] = [];
  if (caller.activeRole === 'employee') mine.push(eq(advances.employeeId, caller.userId));
  const stage = STAGE_FOR[caller.activeRole];
  if (stage === 'pending_manager') {
    mine.push(and(eq(advances.status, stage), eq(advances.managerId, caller.userId))!);
  } else if (stage) {
    mine.push(eq(advances.status, stage));
  }
  if (ids.length > 0) mine.push(inArray(advances.id, ids));
  if (mine.length === 0) return [];
  return db
    .select({
      id: advances.id,
      number: advances.number,
      purpose: advances.purpose,
      employeeId: advances.employeeId,
      employeeName: users.name,
      managerId: advances.managerId,
      status: advances.status,
      submittedAt: advances.submittedAt,
    })
    .from(advances)
    .innerJoin(users, eq(users.id, advances.employeeId))
    .where(and(isNotNull(advances.submittedAt), or(...mine)))
    .orderBy(desc(advances.submittedAt))
    .limit(CHAT_INBOX_LIMIT * 3);
}

/** The key of each listed chat, by claim or advance id. */
async function keysOf(db: DbOrTx, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db
    .select()
    .from(chatKeys)
    .where(or(inArray(chatKeys.voucherId, ids), inArray(chatKeys.advanceId, ids)));
  return new Map(rows.map((r) => [(r.voucherId ?? r.advanceId)!, r.id]));
}

export async function chatInbox(db: DbOrTx, caller: Caller, deviceId?: string): Promise<ChatInbox> {
  const vs = (await voucherCandidates(db, caller)).filter((v) => canView(caller, v));
  const as = (await advanceCandidates(db, caller)).filter((a) => canViewAdvance(caller, a));
  const [vLast, aLast, unread] = await Promise.all([
    lastMessages(
      db,
      'voucher',
      vs.map((v) => v.id),
    ),
    lastMessages(
      db,
      'advance',
      as.map((a) => a.id),
    ),
    unreadIds(db, caller.userId),
  ]);
  const keys = await keysOf(db, [...vs.map((v) => v.id), ...as.map((a) => a.id)]);
  const access = await keyAccess(db, caller, deviceId, [...keys.values()]);

  const row = (
    kind: Kind,
    p: (typeof vs)[number] | (typeof as)[number],
    last: ChatConversation['lastMessage'] | undefined,
  ): ChatConversation => ({
    kind,
    id: p.id,
    number: p.number,
    purpose: p.purpose,
    employee: { id: p.employeeId, name: p.employeeName },
    lastMessage: last ?? null,
    key: access.get(keys.get(p.id) ?? '') ?? null,
    unread: unread.has(p.id),
    activityAt: last?.createdAt ?? p.submittedAt!.toISOString(),
  });
  const conversations = [
    ...vs.map((v) => row('voucher', v, vLast.get(v.id))),
    ...as.map((a) => row('advance', a, aLast.get(a.id))),
  ]
    // Unread first, then the latest activity.
    .sort((x, y) => Number(y.unread) - Number(x.unread) || y.activityAt.localeCompare(x.activityAt))
    .slice(0, CHAT_INBOX_LIMIT);
  return { conversations, unread: conversations.filter((c) => c.unread).length };
}

/** GET /chats: the conversations in the chat panel. GET /chats/unread-count: for its badge. */
export function chatInboxRouter({ db }: Services) {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const { device } = parseQuery(chatDeviceQuerySchema, req);
    res.json(await chatInbox(db, req.auth!, device));
  });

  router.get('/unread-count', async (req, res) => {
    const [row] = await db
      .select({ n: sql<number>`count(distinct ${notifications.entityId})::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, req.auth!.userId),
          eq(notifications.eventType, 'chat'),
          isNull(notifications.readAt),
        ),
      );
    res.json({ unread: row?.n ?? 0 });
  });

  return router;
}
