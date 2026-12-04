import {
  CHAT_TEAMS,
  chatDeviceQuerySchema,
  chatSharesSchema,
  createChatTeamSchema,
  registerChatDeviceSchema,
  type ChatKeyAccess,
  type ChatKeyTarget,
  type ChatPendingShares,
  type ChatTeam,
  type ChatTeamKey,
  type Role,
} from '@ticketmanager/shared';
import { and, arrayContains, eq, inArray, or } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import type { DbOrTx } from '../db/client.js';
import {
  advances,
  chatDevices,
  chatKeyShares,
  chatKeys,
  chatTeamShares,
  chatTeams,
  users,
  vouchers,
} from '../db/schema.js';
import { AppError, conflict, forbidden, notFound } from '../http/errors.js';

const badRequest = (message: string) => new AppError('VALIDATION_FAILED', message);
import { parseBody, parseParams, parseQuery } from '../http/validate.js';
import type { Services } from '../services.js';

/*
 * End-to-end encrypted chat: the server keeps public keys and wrapped (encrypted) keys and hands
 * them to the right devices. It can never unwrap them. See CHAT_TEAMS in @ticketmanager/shared.
 */

export interface KeyCaller {
  userId: string;
  roles: Role[];
}

/** The teams a person belongs to through their roles. */
export const teamsOf = (roles: Role[]): ChatTeam[] => CHAT_TEAMS.filter((t) => roles.includes(t));

/** The caller's own device, or null when the id is missing or belongs to someone else. */
export async function ownDevice(db: DbOrTx, userId: string, deviceId: string | undefined) {
  if (!deviceId) return null;
  const [d] = await db
    .select()
    .from(chatDevices)
    .where(and(eq(chatDevices.id, deviceId), eq(chatDevices.userId, userId)));
  return d ?? null;
}

/** How the caller's device opens each of the given chat keys, when it can. */
export async function keyAccess(
  db: DbOrTx,
  caller: KeyCaller,
  deviceId: string | undefined,
  keyIds: string[],
): Promise<Map<string, ChatKeyAccess>> {
  const out = new Map<string, ChatKeyAccess>();
  if (keyIds.length === 0 || !(await ownDevice(db, caller.userId, deviceId))) return out;
  const direct = await db
    .select({ keyId: chatKeyShares.keyId, wrapped: chatKeyShares.wrapped })
    .from(chatKeyShares)
    .where(and(inArray(chatKeyShares.keyId, keyIds), eq(chatKeyShares.deviceId, deviceId!)));
  for (const s of direct) out.set(s.keyId, { keyId: s.keyId, via: 'device', wrapped: s.wrapped });

  const teams = await teamAccess(db, caller, deviceId!);
  if (teams.size > 0) {
    const viaTeam = await db
      .select({
        keyId: chatKeyShares.keyId,
        team: chatKeyShares.team,
        wrapped: chatKeyShares.wrapped,
      })
      .from(chatKeyShares)
      .where(
        and(inArray(chatKeyShares.keyId, keyIds), inArray(chatKeyShares.team, [...teams.keys()])),
      );
    for (const s of viaTeam) {
      if (out.has(s.keyId)) continue;
      out.set(s.keyId, {
        keyId: s.keyId,
        via: 'team',
        team: s.team!,
        teamWrapped: teams.get(s.team!)!,
        wrapped: s.wrapped,
      });
    }
  }
  return out;
}

/** The team keys the caller's device holds, by team. Only teams the caller still belongs to. */
async function teamAccess(db: DbOrTx, caller: KeyCaller, deviceId: string) {
  const mine = teamsOf(caller.roles);
  if (mine.length === 0) return new Map<ChatTeam, string>();
  const rows = await db
    .select({ team: chatTeamShares.team, wrapped: chatTeamShares.wrapped })
    .from(chatTeamShares)
    .where(and(eq(chatTeamShares.deviceId, deviceId), inArray(chatTeamShares.team, mine)));
  return new Map(rows.map((r) => [r.team, r.wrapped]));
}

/** The people in a chat by name, rather than through a team: the employee, manager and typist. */
export async function chatPeople(
  db: DbOrTx,
  parent: { voucherId: string | null; advanceId: string | null },
): Promise<string[]> {
  if (parent.voucherId) {
    const [v] = await db
      .select({ e: vouchers.employeeId, m: vouchers.managerId, t: vouchers.enteredById })
      .from(vouchers)
      .where(eq(vouchers.id, parent.voucherId));
    return v ? [...new Set([v.e, v.m, v.t].filter((x): x is string => !!x))] : [];
  }
  const [a] = await db
    .select({ e: advances.employeeId, m: advances.managerId })
    .from(advances)
    .where(eq(advances.id, parent.advanceId!));
  return a ? [...new Set([a.e, a.m].filter((x): x is string => !!x))] : [];
}

/** Every device and team a chat's key should be wrapped for. */
export async function chatTargets(db: DbOrTx, people: string[]): Promise<ChatKeyTarget[]> {
  const devices =
    people.length === 0
      ? []
      : await db
          .select({ deviceId: chatDevices.id, publicKey: chatDevices.publicKey })
          .from(chatDevices)
          .innerJoin(users, eq(users.id, chatDevices.userId))
          .where(and(inArray(chatDevices.userId, people), eq(users.status, 'active')));
  const teams = await db
    .select({ team: chatTeams.team, publicKey: chatTeams.publicKey })
    .from(chatTeams);
  return [...devices, ...teams];
}

/**
 * Checks that every share goes to a device of someone in the chat or to a team, and stores the
 * ones that are new. Returns how many were added.
 */
export async function storeChatShares(
  db: DbOrTx,
  keyId: string,
  people: string[],
  shares: { deviceId?: string; team?: ChatTeam; wrapped: string }[],
) {
  const targets = await chatTargets(db, people);
  const devices = new Set(targets.map((t) => t.deviceId).filter(Boolean));
  const teams = new Set(targets.map((t) => t.team).filter(Boolean));
  for (const s of shares) {
    if (s.deviceId && !devices.has(s.deviceId))
      throw badRequest('A key went to someone outside the chat');
    if (s.team && !teams.has(s.team)) throw badRequest('A key went to an unknown team');
  }
  if (shares.length === 0) return 0;
  const added = await db
    .insert(chatKeyShares)
    .values(
      shares.map((s) => ({
        keyId,
        deviceId: s.deviceId ?? null,
        team: s.team ?? null,
        wrapped: s.wrapped,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: chatKeyShares.id });
  return added.length;
}

/** Devices of the team's active members that don't hold the team key yet. */
async function teamGaps(db: DbOrTx, team: ChatTeam): Promise<ChatKeyTarget[]> {
  const members = await db
    .select({ deviceId: chatDevices.id, publicKey: chatDevices.publicKey })
    .from(chatDevices)
    .innerJoin(users, eq(users.id, chatDevices.userId))
    .where(and(arrayContains(users.roles, [team]), eq(users.status, 'active')));
  if (members.length === 0) return [];
  const have = await db
    .select({ deviceId: chatTeamShares.deviceId })
    .from(chatTeamShares)
    .where(eq(chatTeamShares.team, team));
  const got = new Set(have.map((h) => h.deviceId));
  return members.filter((m) => !got.has(m.deviceId));
}

/** How many chats one helper run passes keys on for, at most. */
const PENDING_LIMIT = 100;

/** Keys the caller's device holds that other devices or teams in the same chats are missing. */
async function pending(
  db: DbOrTx,
  caller: KeyCaller,
  deviceId: string,
): Promise<ChatPendingShares> {
  const out: ChatPendingShares = { teams: [], chats: [] };
  const teams = await teamAccess(db, caller, deviceId);
  for (const [team, access] of teams) {
    const devices = await teamGaps(db, team);
    if (devices.length > 0) out.teams.push({ team, access, devices });
  }

  const reachable = await db
    .selectDistinct({ keyId: chatKeyShares.keyId })
    .from(chatKeyShares)
    .where(
      or(
        eq(chatKeyShares.deviceId, deviceId),
        teams.size > 0 ? inArray(chatKeyShares.team, [...teams.keys()]) : undefined,
      ),
    );
  if (reachable.length === 0) return out;
  const keyIds = reachable.map((r) => r.keyId);
  const keys = await db.select().from(chatKeys).where(inArray(chatKeys.id, keyIds));
  const shares = await db
    .select({
      keyId: chatKeyShares.keyId,
      deviceId: chatKeyShares.deviceId,
      team: chatKeyShares.team,
    })
    .from(chatKeyShares)
    .where(inArray(chatKeyShares.keyId, keyIds));
  const has = new Set(shares.map((s) => `${s.keyId}:${s.deviceId ?? s.team}`));
  const allTeams = await db
    .select({ team: chatTeams.team, publicKey: chatTeams.publicKey })
    .from(chatTeams);

  // Devices of everyone named in these chats, in one query.
  const people = new Map<string, string[]>();
  for (const k of keys) people.set(k.id, await chatPeople(db, k));
  const everyone = [...new Set([...people.values()].flat())];
  const devices =
    everyone.length === 0
      ? []
      : await db
          .select({
            id: chatDevices.id,
            userId: chatDevices.userId,
            publicKey: chatDevices.publicKey,
          })
          .from(chatDevices)
          .innerJoin(users, eq(users.id, chatDevices.userId))
          .where(and(inArray(chatDevices.userId, everyone), eq(users.status, 'active')));

  const missing: { keyId: string; targets: ChatKeyTarget[] }[] = [];
  for (const k of keys) {
    const named = new Set(people.get(k.id));
    const targets: ChatKeyTarget[] = [
      ...devices
        .filter((d) => named.has(d.userId) && !has.has(`${k.id}:${d.id}`))
        .map((d) => ({ deviceId: d.id, publicKey: d.publicKey })),
      ...allTeams.filter((t) => !has.has(`${k.id}:${t.team}`)),
    ];
    if (targets.length > 0) missing.push({ keyId: k.id, targets });
    if (missing.length >= PENDING_LIMIT) break;
  }
  const access = await keyAccess(
    db,
    caller,
    deviceId,
    missing.map((m) => m.keyId),
  );
  for (const m of missing) {
    const a = access.get(m.keyId);
    if (a) out.chats.push({ access: a, targets: m.targets });
  }
  return out;
}

const deviceParams = z.object({ id: z.uuid() });
const teamParams = z.object({ team: z.enum(CHAT_TEAMS) });

/** /chat-keys: devices, team keys and passing keys on. */
export function chatKeysRouter({ db }: Services) {
  const router = Router();
  router.use(requireAuth);

  /** Registers this browser or app install's public key. */
  router.post('/devices', async (req, res) => {
    const { publicKey, label } = parseBody(registerChatDeviceSchema, req);
    const [d] = await db
      .insert(chatDevices)
      .values({ userId: req.auth!.userId, publicKey, label: label || null })
      .returning({ id: chatDevices.id });
    res.status(201).json({ id: d!.id });
  });

  /** 200 while the device is still registered to the caller; 404 tells the app to make a new one. */
  router.get('/devices/:id', async (req, res) => {
    const { id } = parseParams(deviceParams, req);
    const [d] = await db
      .update(chatDevices)
      .set({ lastSeenAt: new Date() })
      .where(and(eq(chatDevices.id, id), eq(chatDevices.userId, req.auth!.userId)))
      .returning({ id: chatDevices.id });
    if (!d) throw notFound('Device');
    res.json({ id: d.id });
  });

  router.get('/teams', async (req, res) => {
    const { device } = parseQuery(chatDeviceQuerySchema, req);
    const mine = teamsOf(req.auth!.roles);
    const own = await ownDevice(db, req.auth!.userId, device);
    const rows = mine.length
      ? await db.select().from(chatTeams).where(inArray(chatTeams.team, mine))
      : [];
    const shares =
      own && mine.length
        ? await db
            .select()
            .from(chatTeamShares)
            .where(and(eq(chatTeamShares.deviceId, own.id), inArray(chatTeamShares.team, mine)))
        : [];
    const out: ChatTeamKey[] = mine.map((team) => ({
      team,
      publicKey: rows.find((r) => r.team === team)?.publicKey ?? null,
      wrapped: shares.find((s) => s.team === team)?.wrapped ?? null,
    }));
    res.json(out);
  });

  /** The first member's app creates the team key and keeps a wrapped copy for itself. */
  router.post('/teams/:team', async (req, res) => {
    const { team } = parseParams(teamParams, req);
    const body = parseBody(createChatTeamSchema, req);
    if (!req.auth!.roles.includes(team)) throw forbidden();
    if (!(await ownDevice(db, req.auth!.userId, body.device))) throw notFound('Device');
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(chatTeams)
        .values({ team, publicKey: body.publicKey, createdBy: req.auth!.userId })
        .onConflictDoNothing()
        .returning({ team: chatTeams.team });
      if (!row) throw conflict('The team already has a key');
      await tx
        .insert(chatTeamShares)
        .values({ team, deviceId: body.device, wrapped: body.wrapped });
    });
    res.status(201).json({ team });
  });

  router.get('/pending', async (req, res) => {
    const { device } = parseQuery(chatDeviceQuerySchema, req);
    const own = await ownDevice(db, req.auth!.userId, device);
    if (!own) throw notFound('Device');
    res.json(await pending(db, req.auth!, own.id));
  });

  /** Stores keys the caller's app wrapped for devices or teams that were missing them. */
  router.post('/shares', async (req, res) => {
    const body = parseBody(chatSharesSchema, req);
    const caller = req.auth!;
    const own = await ownDevice(db, caller.userId, body.device);
    if (!own) throw notFound('Device');
    let added = 0;
    await db.transaction(async (tx) => {
      const held = await teamAccess(tx, caller, own.id);
      for (const t of body.teams) {
        if (!held.has(t.team)) throw forbidden('You do not hold this team key');
        const gaps = await teamGaps(tx, t.team);
        if (!gaps.some((g) => g.deviceId === t.deviceId)) continue;
        const rows = await tx
          .insert(chatTeamShares)
          .values({ team: t.team, deviceId: t.deviceId, wrapped: t.wrapped })
          .onConflictDoNothing()
          .returning({ team: chatTeamShares.team });
        added += rows.length;
      }

      const byKey = new Map<string, typeof body.chats>();
      for (const c of body.chats) byKey.set(c.keyId, [...(byKey.get(c.keyId) ?? []), c]);
      const access = await keyAccess(tx, caller, own.id, [...byKey.keys()]);
      for (const [keyId, shares] of byKey) {
        if (!access.has(keyId)) throw forbidden('You do not hold this chat key');
        const [k] = await tx.select().from(chatKeys).where(eq(chatKeys.id, keyId));
        added += await storeChatShares(tx, keyId, await chatPeople(tx, k!), shares);
      }
    });
    res.json({ added });
  });

  return router;
}

/** The key of a chat, if it has one. */
export async function chatKeyOf(db: DbOrTx, kind: 'voucher' | 'advance', id: string) {
  const [k] = await db
    .select({ id: chatKeys.id })
    .from(chatKeys)
    .where(eq(kind === 'voucher' ? chatKeys.voucherId : chatKeys.advanceId, id));
  return k?.id ?? null;
}
