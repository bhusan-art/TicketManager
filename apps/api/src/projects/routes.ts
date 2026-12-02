import {
  projectSchema,
  suggestProjectSchema,
  updateProjectSchema,
  type Project,
} from '@ticketmanager/shared';
import { asc, count, eq, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { recordAudit } from '../audit/audit.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { projects, users, vouchers } from '../db/schema.js';
import { conflict, notFound } from '../http/errors.js';
import { parseBody, parseParams, parseQuery } from '../http/validate.js';
import type { Services } from '../services.js';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ all: z.enum(['true', 'false']).optional() });

export const toProject = (
  row: typeof projects.$inferSelect,
  addedByName: string | null = null,
  claims?: number,
): Project => ({
  id: row.id,
  name: row.name,
  code: row.code,
  description: row.description,
  status: row.status,
  addedBy: row.addedById ? { id: row.addedById, name: addedByName ?? 'Someone' } : null,
  ...(claims !== undefined && { claims }),
});

/** Admins and Accounts look after the project list. */
const MANAGERS = ['admin', 'accounts'] as const;

/** Company projects. Everyone reads the active ones (to book a voucher); admins manage them. */
export function projectsRouter({ db }: Services) {
  const router = Router();
  router.use(requireAuth);

  /** Active projects, or all of them with ?all=true (admin, accounts and director: for filters). */
  router.get('/', async (req, res) => {
    const { all } = parseQuery(listQuery, req);
    const everything =
      all === 'true' && ['admin', 'accounts', 'director'].includes(req.auth!.activeRole);
    const rows = await db
      .select({ p: projects, addedByName: users.name })
      .from(projects)
      .leftJoin(users, eq(users.id, projects.addedById))
      .where(everything ? undefined : eq(projects.status, 'active'))
      .orderBy(asc(projects.name));
    // Those who look after the list also see how many claims use each project.
    const counts = (MANAGERS as readonly string[]).includes(req.auth!.activeRole)
      ? new Map(
          (
            await db
              .select({ id: vouchers.projectId, n: count() })
              .from(vouchers)
              .where(sql`${vouchers.projectId} is not null`)
              .groupBy(vouchers.projectId)
          ).map((c) => [c.id, c.n]),
        )
      : null;
    res.json({
      data: rows.map((r) =>
        toProject(r.p, r.addedByName, counts ? (counts.get(r.p.id) ?? 0) : undefined),
      ),
    });
  });

  async function assertFree(input: { name?: string; code?: string | null }, exceptId?: string) {
    if (input.name) {
      const [taken] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(sql`lower(${projects.name}) = lower(${input.name})`);
      if (taken && taken.id !== exceptId) throw conflict('A project with this name already exists');
    }
    if (input.code) {
      const [taken] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.code, input.code));
      if (taken && taken.id !== exceptId) throw conflict('A project with this code already exists');
    }
  }

  router.post('/', requireRole(...MANAGERS), async (req, res) => {
    const input = parseBody(projectSchema, req);
    await assertFree(input);
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(projects)
        .values({
          name: input.name,
          code: input.code ?? null,
          description: input.description ?? null,
          status: input.status ?? 'active',
        })
        .returning();
      await recordAudit(tx, {
        action: 'project.created',
        entityType: 'project',
        entityId: created!.id,
        actorId: req.auth!.userId,
        actorRole: req.auth!.activeRole,
        after: input,
        req,
      });
      return created!;
    });
    res.status(201).json(toProject(row));
  });

  /**
   * Anyone filling in a claim can add a project that isn't listed. It is ready to use at once and
   * marked with who added it, so Accounts can check, rename or close it. Adding a name that
   * already exists returns that project instead (reopening it is left to Accounts).
   */
  router.post('/suggest', async (req, res) => {
    const { name } = parseBody(suggestProjectSchema, req);
    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(projects)
        .where(sql`lower(${projects.name}) = lower(${name})`);
      if (existing) {
        if (existing.status !== 'active') {
          throw conflict(
            `"${existing.name}" is closed. Ask Accounts to reopen it, or pick another project.`,
          );
        }
        return { row: existing, created: false };
      }
      const [created] = await tx
        .insert(projects)
        .values({ name, status: 'active', addedById: req.auth!.userId })
        .returning();
      await recordAudit(tx, {
        action: 'project.created',
        entityType: 'project',
        entityId: created!.id,
        actorId: req.auth!.userId,
        actorRole: req.auth!.activeRole,
        after: { name, addedFromClaim: true },
        req,
      });
      return { row: created!, created: true };
    });
    const [adder] = result.row.addedById
      ? await db.select({ name: users.name }).from(users).where(eq(users.id, result.row.addedById))
      : [];
    res.status(result.created ? 201 : 200).json(toProject(result.row, adder?.name ?? null));
  });

  router.patch('/:id', requireRole(...MANAGERS), async (req, res) => {
    const { id } = parseParams(idParams, req);
    const input = parseBody(updateProjectSchema, req);
    await assertFree(input, id);
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(projects).where(eq(projects.id, id));
      if (!before) throw notFound('Project');
      const [updated] = await tx
        .update(projects)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.code !== undefined && { code: input.code }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.status !== undefined && { status: input.status }),
        })
        .where(eq(projects.id, id))
        .returning();
      await recordAudit(tx, {
        action: 'project.updated',
        entityType: 'project',
        entityId: id,
        actorId: req.auth!.userId,
        actorRole: req.auth!.activeRole,
        before,
        after: input,
        req,
      });
      return updated!;
    });
    res.json(toProject(row));
  });

  /**
   * Deletes a project nobody has used, such as one added by mistake. A project with claims keeps
   * them on record, so it can only be closed.
   */
  router.delete('/:id', requireRole(...MANAGERS), async (req, res) => {
    const { id } = parseParams(idParams, req);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(projects).where(eq(projects.id, id)).for('update');
      if (!before) throw notFound('Project');
      const [used] = await tx
        .select({ n: count() })
        .from(vouchers)
        .where(eq(vouchers.projectId, id));
      if (used!.n > 0) {
        throw conflict(
          `${used!.n} ${used!.n === 1 ? 'claim uses' : 'claims use'} "${before.name}", so it can't be deleted. Close it instead: old claims keep it and new ones can't pick it.`,
        );
      }
      await tx.delete(projects).where(eq(projects.id, id));
      await recordAudit(tx, {
        action: 'project.deleted',
        entityType: 'project',
        entityId: id,
        actorId: req.auth!.userId,
        actorRole: req.auth!.activeRole,
        before,
        req,
      });
    });
    res.status(204).end();
  });

  return router;
}
