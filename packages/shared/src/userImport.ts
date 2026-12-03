import { z } from 'zod';
import { EMPLOYMENT_TYPES, type EmploymentType } from './users.js';
import { ROLES, type Role } from './roles.js';

/**
 * Bulk import of users from a CSV file (Admin > Users > Import from CSV).
 *
 * Each row either updates an existing user or adds a new one. A row matches an existing user by
 * `current_email` first, then `employee_code`, then `email`, so the same file can both add
 * people and replace placeholder addresses with real ones. Blank cells leave existing values
 * alone; they never wipe a field.
 */
export const USER_IMPORT_COLUMNS = [
  'current_email',
  'email',
  'name',
  'employee_code',
  'designation',
  'whatsapp',
  'employment_type',
  'department',
  'manager_email',
  'roles',
] as const;
export type UserImportColumn = (typeof USER_IMPORT_COLUMNS)[number];

/** Other header spellings people commonly use, mapped to our column names. */
const HEADER_ALIASES: Record<string, UserImportColumn> = {
  old_email: 'current_email',
  existing_email: 'current_email',
  new_email: 'email',
  email_address: 'email',
  full_name: 'name',
  employee_name: 'name',
  employee_id: 'employee_code',
  emp_code: 'employee_code',
  emp_id: 'employee_code',
  whatsapp_number: 'whatsapp',
  mobile: 'whatsapp',
  phone: 'whatsapp',
  type: 'employment_type',
  dept: 'department',
  manager: 'manager_email',
  reporting_manager: 'manager_email',
  reporting_manager_email: 'manager_email',
  role: 'roles',
};

export const USER_IMPORT_MAX_ROWS = 1000;

const cell = z.string().trim().max(200).optional().default('');

export const userImportRowSchema = z.object({
  current_email: cell,
  email: cell,
  name: cell,
  employee_code: cell,
  designation: cell,
  whatsapp: cell,
  employment_type: cell,
  department: cell,
  manager_email: cell,
  roles: cell,
});
export type UserImportRow = z.input<typeof userImportRowSchema>;

export const importUsersSchema = z.object({
  rows: z
    .array(userImportRowSchema)
    .min(1, 'The file has no rows')
    .max(USER_IMPORT_MAX_ROWS, `Import at most ${USER_IMPORT_MAX_ROWS} rows at a time`),
  /** false checks the rows and reports what would happen without saving anything. */
  apply: z.boolean().default(false),
  /** Email a set-password link to new users and to people whose email changed. */
  sendInvites: z.boolean().default(true),
});
export type ImportUsersInput = z.input<typeof importUsersSchema>;

export type UserImportAction = 'create' | 'update' | 'unchanged' | 'error';

export interface UserImportResultRow {
  /** 1-based line number in the file, counting the header as line 1. */
  line: number;
  action: UserImportAction;
  email: string;
  name: string;
  /** Set when the row changes an existing user's email. */
  previousEmail: string | null;
  /** Field names that change, for updates. */
  changes: string[];
  errors: string[];
}

export interface ImportUsersResult {
  applied: boolean;
  counts: Record<UserImportAction, number>;
  rows: UserImportResultRow[];
  invitesSent: number;
}

/** Turns a header cell like "Employee Code" or "employee-code" into our column name. */
export function normalizeImportHeader(header: string): UserImportColumn | null {
  const key = header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  if ((USER_IMPORT_COLUMNS as readonly string[]).includes(key)) return key as UserImportColumn;
  return HEADER_ALIASES[key] ?? null;
}

/** RFC 4180 CSV: quoted cells, doubled quotes, commas and newlines inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          value += '"';
          i++;
        } else quoted = false;
      } else value += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(value);
      value = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
    } else value += ch;
  }
  if (value !== '' || row.length > 0) {
    row.push(value);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Quotes a cell when it needs it. */
function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export interface ParsedUserCsv {
  rows: UserImportRow[];
  /** Header cells we didn't recognise; their columns are ignored. */
  ignoredColumns: string[];
  error: string | null;
}

/** Reads a CSV file's text into import rows keyed by our column names. */
export function readUserCsv(text: string): ParsedUserCsv {
  const [header, ...body] = parseCsv(text);
  if (!header) return { rows: [], ignoredColumns: [], error: 'The file is empty' };
  const columns = header.map(normalizeImportHeader);
  const ignoredColumns = header.filter((_, i) => !columns[i]).map((h) => h.trim());
  if (!columns.includes('email') && !columns.includes('current_email')) {
    return { rows: [], ignoredColumns, error: 'The file needs an "email" column' };
  }
  const rows = body.map((cells) => {
    const row: Record<string, string> = {};
    columns.forEach((col, i) => {
      if (col) row[col] = (cells[i] ?? '').trim();
    });
    return row as UserImportRow;
  });
  if (rows.length === 0) return { rows, ignoredColumns, error: 'The file has no rows' };
  return { rows, ignoredColumns, error: null };
}

/** "employee; manager", "Employee|Accounts" or "employee manager" → known roles. */
export function parseImportRoles(value: string): { roles: Role[]; unknown: string[] } {
  const parts = value
    .toLowerCase()
    .split(/[;|,/\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const roles: Role[] = [];
  const unknown: string[] = [];
  for (const p of parts) {
    if ((ROLES as readonly string[]).includes(p)) {
      if (!roles.includes(p as Role)) roles.push(p as Role);
    } else unknown.push(p);
  }
  return { roles: ROLES.filter((r) => roles.includes(r)), unknown };
}

export function parseImportEmploymentType(value: string): EmploymentType | null {
  const v = value.trim().toLowerCase();
  return (EMPLOYMENT_TYPES as readonly string[]).includes(v) ? (v as EmploymentType) : null;
}

export const USER_IMPORT_TEMPLATE = toCsv([
  [...USER_IMPORT_COLUMNS],
  [
    '',
    'neha.joshi@yourcompany.com',
    'Neha Joshi',
    'EMP-1024',
    'Site Engineer',
    '98765 43210',
    'regular',
    'Operations',
    'rahul.mehta@yourcompany.com',
    'employee',
  ],
  [
    'rahul@example.com',
    'rahul.mehta@yourcompany.com',
    'Rahul Mehta',
    'EMP-1001',
    'Project Manager',
    '',
    'regular',
    'Operations',
    '',
    'employee;manager',
  ],
]);
