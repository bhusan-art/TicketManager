import {
  emailSchema,
  parseImportEmploymentType,
  parseImportRoles,
  whatsappNumberField,
  CONTRACTUAL_NEEDS_MANAGER,
  type EmploymentType,
  type ImportUsersResult,
  type Role,
  type UserImportAction,
  type UserImportResultRow,
  type importUsersSchema,
} from '@ticketmanager/shared';
import { eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { recordAudit } from '../audit/audit.js';
import type { Db, DbOrTx } from '../db/client.js';
import { departments, users } from '../db/schema.js';
import { AppError } from '../http/errors.js';
import { assertManagerUsable, assertNotLastAdmin, countActiveReports } from './rules.js';

type Input = z.output<typeof importUsersSchema>;
type UserRow = typeof users.$inferSelect;

interface Planned {
  result: UserImportResultRow;
  /** The user this row updates, if any. */
  existing: UserRow | null;
  values: {
    email: string;
    name: string;
    employeeCode: string | null;
    designation: string | null;
    whatsappNumber: string | null;
    employmentType: EmploymentType;
    departmentId: string | null;
    roles: Role[];
  };
  managerEmail: string | null;
  /** Another user who has this row's email today. */
  takenBy: UserRow | null;
  /** Filled in once the row is saved. */
  userId?: string;
}

/** Thrown to roll back a preview, or an import with errors, while keeping its report. */
class Rollback extends Error {
  constructor(readonly result: ImportUsersResult) {
    super('rollback');
  }
}

const sameRoles = (a: readonly Role[], b: readonly Role[]) =>
  a.length === b.length && a.every((r) => b.includes(r));

/**
 * Adds and updates users from CSV rows in one transaction. Every row is checked, including
 * reporting managers named by email in the same file; nothing is saved unless `apply` is set
 * and every row is valid. Returns what happened (or would happen) to each row, and the users
 * who should get a set-password email once the transaction commits.
 */
export async function importUsers(
  db: Db,
  input: Input,
  actor: { userId: string; role: string; req: Request },
): Promise<{ result: ImportUsersResult; inviteIds: string[] }> {
  let inviteIds: string[] = [];
  try {
    const result = await db.transaction(async (tx) => {
      const out = await runImport(tx, input, actor);
      inviteIds = out.inviteIds;
      if (!input.apply || out.result.counts.error > 0) {
        throw new Rollback({ ...out.result, applied: false, invitesSent: 0 });
      }
      return out.result;
    });
    return { result, inviteIds: input.sendInvites ? inviteIds : [] };
  } catch (err) {
    if (err instanceof Rollback) return { result: err.result, inviteIds: [] };
    throw err;
  }
}

async function runImport(
  tx: DbOrTx,
  input: Input,
  actor: { userId: string; role: string; req: Request },
) {
  const everyone = await tx.select().from(users);
  const byEmail = new Map(everyone.map((u) => [u.email, u]));
  const byCode = new Map(
    everyone.filter((u) => u.employeeCode).map((u) => [u.employeeCode!.toLowerCase(), u]),
  );
  const depts = await tx.select().from(departments);
  const findDept = (value: string) => {
    const v = value.trim().toLowerCase();
    return depts.find((d) => d.name.toLowerCase() === v || d.code?.toLowerCase() === v);
  };

  // Which row claims each final email / employee code / existing user, to catch duplicates.
  const emailOwner = new Map<string, number>();
  const codeOwner = new Map<string, number>();
  const userOwner = new Map<string, number>();

  const planned: Planned[] = input.rows.map((row, index) => {
    const line = index + 2;
    const errors: string[] = [];
    const fail = (message: string) => errors.push(message);

    const parseEmail = (value: string, label: string) => {
      if (!value) return null;
      const parsed = emailSchema.safeParse(value);
      if (!parsed.success) {
        fail(`${label} "${value}" is not a valid email address`);
        return null;
      }
      return parsed.data;
    };
    const currentEmail = parseEmail(row.current_email, 'Current email');
    const email = parseEmail(row.email, 'Email');
    const code = row.employee_code || null;

    let existing: UserRow | null = null;
    if (currentEmail) {
      existing = byEmail.get(currentEmail) ?? null;
      if (!existing) fail(`No user has the current email ${currentEmail}`);
    } else if (code && byCode.has(code.toLowerCase())) {
      existing = byCode.get(code.toLowerCase())!;
    } else if (email) {
      existing = byEmail.get(email) ?? null;
    }
    if (!row.email && !existing && !currentEmail) fail('Enter an email');

    const finalEmail = email ?? existing?.email ?? currentEmail ?? '';
    let takenBy: UserRow | null = null;
    if (finalEmail) {
      const holder = byEmail.get(finalEmail);
      // Fine if that user is given another address elsewhere in the file; checked below.
      if (holder && holder.id !== existing?.id) takenBy = holder;
      const other = emailOwner.get(finalEmail);
      if (other) fail(`${finalEmail} is also on line ${other}`);
      else emailOwner.set(finalEmail, line);
    }
    if (existing) {
      const other = userOwner.get(existing.id);
      if (other) fail(`${existing.name} is also updated on line ${other}`);
      else userOwner.set(existing.id, line);
    }
    if (code) {
      const holder = byCode.get(code.toLowerCase());
      if (holder && existing && holder.id !== existing.id) {
        fail(`Employee code ${code} already belongs to ${holder.name}`);
      }
      const other = codeOwner.get(code.toLowerCase());
      if (other) fail(`Employee code ${code} is also on line ${other}`);
      else codeOwner.set(code.toLowerCase(), line);
    }

    const name = row.name || existing?.name || '';
    if (!name) fail('Enter a name');
    if (name.length > 120) fail('The name is longer than 120 characters');

    let whatsappNumber = existing?.whatsappNumber ?? null;
    if (row.whatsapp) {
      const parsed = whatsappNumberField.safeParse(row.whatsapp);
      if (parsed.success) whatsappNumber = parsed.data ?? null;
      else fail(`WhatsApp number "${row.whatsapp}" is not valid`);
    }

    let employmentType: EmploymentType = existing?.employmentType ?? 'regular';
    if (row.employment_type) {
      const parsed = parseImportEmploymentType(row.employment_type);
      if (parsed) employmentType = parsed;
      else fail(`Employment type should be regular or contractual, not "${row.employment_type}"`);
    }

    let departmentId = existing?.departmentId ?? null;
    if (row.department) {
      const dept = findDept(row.department);
      if (!dept) fail(`No department called "${row.department}"`);
      else if (dept.status !== 'active') fail(`The ${dept.name} department is inactive`);
      else departmentId = dept.id;
    }

    let roles: Role[] = existing?.roles ?? ['employee'];
    if (row.roles) {
      const parsed = parseImportRoles(row.roles);
      if (parsed.unknown.length) fail(`Unknown role: ${parsed.unknown.join(', ')}`);
      else if (parsed.roles.length === 0) fail('Pick at least one role');
      else roles = parsed.roles;
    }

    const managerEmail = row.manager_email ? parseEmail(row.manager_email, 'Manager email') : null;
    if (managerEmail && managerEmail === finalEmail) fail('A user cannot report to themselves');

    const values = {
      email: finalEmail,
      name,
      employeeCode: code ?? existing?.employeeCode ?? null,
      designation: row.designation || existing?.designation || null,
      whatsappNumber,
      employmentType,
      departmentId,
      roles,
    };
    return {
      existing,
      values,
      managerEmail,
      takenBy,
      result: {
        line,
        action: errors.length ? 'error' : existing ? 'update' : 'create',
        email: finalEmail,
        name,
        previousEmail: existing && existing.email !== finalEmail ? existing.email : null,
        changes: [],
        errors,
      },
    };
  });

  const movedAway = new Set(
    planned
      .filter((p) => p.existing && p.existing.email !== p.values.email && !p.result.errors.length)
      .map((p) => p.existing!.id),
  );
  for (const p of planned) {
    if (p.takenBy && !movedAway.has(p.takenBy.id)) {
      p.result.errors.push(`${p.values.email} already belongs to ${p.takenBy.name}`);
      p.result.action = 'error';
    }
  }

  const valid = () => planned.filter((p) => p.result.errors.length === 0);

  // Pass 1: add and update everyone (managers come in pass 2, once every email exists).
  // Renames go first through a placeholder, so two people can swap addresses safely.
  for (const p of valid()) {
    if (p.existing && p.existing.email !== p.values.email) {
      await tx
        .update(users)
        .set({ email: `renaming-${p.existing.id}@import.invalid` })
        .where(eq(users.id, p.existing.id));
    }
  }
  for (const p of valid()) {
    const before = p.existing;
    if (!before) {
      const [row] = await tx
        .insert(users)
        .values({ ...p.values, status: 'active' })
        .returning({ id: users.id });
      p.userId = row!.id;
      continue;
    }
    p.userId = before.id;
    const v = p.values;
    const changes: Partial<typeof users.$inferInsert> = {};
    if (v.email !== before.email) {
      changes.email = v.email;
      // Google sign-in is tied to the old address; let the new one link on next sign-in.
      changes.googleSub = null;
    }
    if (v.name !== before.name) changes.name = v.name;
    if (v.employeeCode !== before.employeeCode) changes.employeeCode = v.employeeCode;
    if (v.designation !== before.designation) changes.designation = v.designation;
    if (v.whatsappNumber !== before.whatsappNumber) changes.whatsappNumber = v.whatsappNumber;
    if (v.employmentType !== before.employmentType) changes.employmentType = v.employmentType;
    if (v.departmentId !== before.departmentId) changes.departmentId = v.departmentId;
    if (!sameRoles(v.roles, before.roles)) {
      changes.roles = v.roles;
      // Losing the Manager role is checked after pass 2, once reports may have moved.
      if (
        before.status === 'active' &&
        before.roles.includes('admin') &&
        !v.roles.includes('admin')
      ) {
        try {
          await assertNotLastAdmin(tx, before.id);
        } catch (err) {
          if (err instanceof AppError) p.result.errors.push(err.message);
          else throw err;
        }
      }
    }
    if (Object.keys(changes).length) {
      await tx.update(users).set(changes).where(eq(users.id, before.id));
    }
    p.result.changes = Object.keys(changes).filter((k) => k !== 'googleSub');
  }

  // Pass 2: reporting managers, now that every new and renamed email exists.
  const idByEmail = new Map<string, string>();
  for (const u of await tx.select({ id: users.id, email: users.email }).from(users)) {
    idByEmail.set(u.email, u.id);
  }
  for (const p of valid()) {
    const currentManagerId = p.existing?.managerId ?? null;
    let managerId = currentManagerId;
    if (p.managerEmail) {
      const id = idByEmail.get(p.managerEmail);
      if (!id) {
        p.result.errors.push(`No user has the manager email ${p.managerEmail}`);
        continue;
      }
      managerId = id;
    }
    try {
      if (managerId && managerId !== currentManagerId) {
        await assertManagerUsable(tx, p.userId!, managerId);
        await tx.update(users).set({ managerId }).where(eq(users.id, p.userId!));
        if (p.existing) p.result.changes.push('managerId');
      }
      if (p.values.employmentType === 'contractual' && !managerId) {
        p.result.errors.push(CONTRACTUAL_NEEDS_MANAGER);
      }
    } catch (err) {
      if (err instanceof AppError) p.result.errors.push(err.message);
      else throw err;
    }
  }

  // Anyone who lost the Manager role must have nobody reporting to them by now.
  for (const p of valid()) {
    if (!p.existing?.roles.includes('manager') || p.values.roles.includes('manager')) continue;
    const reports = await countActiveReports(tx, p.existing.id);
    if (reports > 0) {
      p.result.errors.push(
        `${reports} active ${reports === 1 ? 'person reports' : 'people report'} to ${p.existing.name}. Give them another manager first.`,
      );
    }
  }

  const inviteIds: string[] = [];
  for (const p of planned) {
    if (p.result.errors.length) {
      p.result.action = 'error';
      continue;
    }
    if (p.existing && p.result.changes.length === 0) p.result.action = 'unchanged';
    if (p.result.action === 'create') {
      inviteIds.push(p.userId!);
      await recordAudit(tx, {
        action: 'user.created',
        entityType: 'user',
        entityId: p.userId,
        actorId: actor.userId,
        actorRole: actor.role,
        after: { ...p.values, managerEmail: p.managerEmail },
        meta: { source: 'csv_import', line: p.result.line },
        req: actor.req,
      });
    } else if (p.result.action === 'update') {
      if (p.result.previousEmail && !p.existing!.passwordHash && p.existing!.status === 'active') {
        inviteIds.push(p.userId!);
      }
      const { passwordHash: _p, googleSub: _g, ...beforeSafe } = p.existing!;
      await recordAudit(tx, {
        action: 'user.updated',
        entityType: 'user',
        entityId: p.userId,
        actorId: actor.userId,
        actorRole: actor.role,
        before: beforeSafe,
        after: Object.fromEntries(
          p.result.changes.map((k) =>
            k === 'managerId'
              ? [k, idByEmail.get(p.managerEmail ?? '')]
              : [k, p.values[k as keyof Planned['values']]],
          ),
        ),
        meta: { source: 'csv_import', line: p.result.line },
        req: actor.req,
      });
    }
  }

  const counts: Record<UserImportAction, number> = { create: 0, update: 0, unchanged: 0, error: 0 };
  for (const p of planned) counts[p.result.action] += 1;
  const result: ImportUsersResult = {
    applied: true,
    counts,
    rows: planned.map((p) => p.result),
    invitesSent: input.sendInvites ? inviteIds.length : 0,
  };
  return { result, inviteIds };
}
