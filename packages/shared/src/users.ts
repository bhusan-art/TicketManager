import { z } from 'zod';
import { emailSchema, passwordSchema, type Ref } from './auth.js';
import { ROLES, type Role } from './roles.js';
import { whatsappNumberField } from './whatsapp.js';

export const USER_STATUSES = ['active', 'inactive'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/**
 * Regular employees may have no reporting manager; their claims and advances then go straight
 * to Accounts. Contractual employees must have one.
 */
export const EMPLOYMENT_TYPES = ['regular', 'contractual'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  regular: 'Regular',
  contractual: 'Contractual',
};
export const CONTRACTUAL_NEEDS_MANAGER = 'Contractual employees need a reporting manager';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const optionalId = z.uuid().nullable().optional();

/**
 * - invite: email a link to set a password (needs a real mailbox).
 * - temporary_password: the admin hands over a one-time password; the user must choose their
 *   own at first sign-in. No email needed.
 * - none: nothing now (e.g. Google sign-in only).
 */
export const FIRST_SIGN_IN_METHODS = ['invite', 'temporary_password', 'none'] as const;
export type FirstSignInMethod = (typeof FIRST_SIGN_IN_METHODS)[number];

export const createUserSchema = z.object({
  email: emailSchema,
  name: z.string().trim().min(1, 'Enter a name').max(120),
  employeeCode: optionalText(40),
  designation: optionalText(120),
  /** Mobile number linked to WhatsApp, for click-to-chat messages. */
  whatsappNumber: whatsappNumberField,
  /** Regular when left out. */
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  departmentId: optionalId,
  managerId: optionalId,
  roles: z.array(z.enum(ROLES)).min(1, 'Pick at least one role'),
  /** Email the user a link to set their password. Ignored when `firstSignIn` is given. */
  sendInvite: z.boolean().default(true),
  /** How the user signs in the first time. Defaults from `sendInvite`. */
  firstSignIn: z.enum(FIRST_SIGN_IN_METHODS).optional(),
  /** With `temporary_password`: the admin's own choice. Left out, the server makes one up. */
  temporaryPassword: passwordSchema.optional(),
});
export type CreateUserInput = z.input<typeof createUserSchema>;

/** POST /admin/users/:id/temporary-password. Left out, the server makes one up. */
export const temporaryPasswordSchema = z.object({ password: passwordSchema.optional() });

/** A temporary password, shown to the admin once. */
export interface TemporaryPasswordResponse {
  temporaryPassword: string;
}

/** POST /admin/users answers with the user, plus the temporary password when one was made. */
export type CreatedUser = UserSummary & { temporaryPassword?: string };

export const updateUserSchema = createUserSchema
  .omit({ sendInvite: true, firstSignIn: true, temporaryPassword: true })
  .partial()
  .extend({ status: z.enum(USER_STATUSES).optional() });
export type UpdateUserInput = z.input<typeof updateUserSchema>;

export const listUsersQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  role: z.enum(ROLES).optional(),
  departmentId: z.uuid().optional(),
  status: z.enum(USER_STATUSES).optional(),
});

export interface UserSummary {
  id: string;
  email: string;
  name: string;
  employeeCode: string | null;
  designation: string | null;
  /** International digits, e.g. 919876543210. */
  whatsappNumber: string | null;
  employmentType: EmploymentType;
  roles: Role[];
  status: UserStatus;
  department: Ref | null;
  manager: Ref | null;
  hasPassword: boolean;
  /** Still on a temporary password from an admin; must choose a new one at sign-in. */
  mustChangePassword: boolean;
  googleLinked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export const departmentSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(80),
  code: optionalText(20),
  headId: optionalId,
  status: z.enum(USER_STATUSES).optional(),
});
export const updateDepartmentSchema = departmentSchema.partial();

export interface DepartmentSummary {
  id: string;
  name: string;
  code: string | null;
  head: Ref | null;
  status: UserStatus;
  activeMembers: number;
}
