import {
  CONTRACTUAL_NEEDS_MANAGER,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  ROLE_LABELS,
  ROLES,
  type CreatedUser,
  type EmploymentType,
  type FirstSignInMethod,
  type TemporaryPasswordResponse,
  formatWhatsApp,
  type DepartmentSummary,
  type Paginated,
  type Role,
  type UserSummary,
} from '@ticketmanager/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Field, FormError, PasswordChecklist, passwordOk } from '../../components/forms';
import { MailDeliveryWarning, useMailDelivery } from '../../components/MailDelivery';
import { ApiError, apiGet, apiPatch, apiPost } from '../../lib/api';

interface FormState {
  name: string;
  email: string;
  employeeCode: string;
  designation: string;
  whatsappNumber: string;
  employmentType: EmploymentType;
  departmentId: string;
  managerId: string;
  roles: Role[];
  status: 'active' | 'inactive';
  /** Null until the admin picks: then it follows whether email reaches real inboxes. */
  firstSignIn: FirstSignInMethod | null;
  /** Empty: the server makes one up. */
  temporaryPassword: string;
}

const empty: FormState = {
  name: '',
  email: '',
  employeeCode: '',
  designation: '',
  whatsappNumber: '',
  employmentType: 'regular',
  departmentId: '',
  managerId: '',
  roles: ['employee'],
  status: 'active',
  firstSignIn: null,
  temporaryPassword: '',
};

const ROLE_HELP: Record<Role, string> = {
  employee: 'Submits own expense claims and advances',
  manager: 'Approves claims from people who report to them',
  accounts: 'Verifies approved claims and records payments',
  director: 'Gives final approval on claims from Accounts staff',
  admin: 'Manages users, departments and settings',
};

export function UserForm() {
  const { id } = useParams();
  const editing = Boolean(id);
  const navigate = useNavigate();
  const [form, setForm] = useState<FormState>(empty);
  const [original, setOriginal] = useState<UserSummary | null>(null);
  const [departments, setDepartments] = useState<DepartmentSummary[]>([]);
  const [managers, setManagers] = useState<UserSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** A temporary password just made, shown once with who it is for. */
  const [handOver, setHandOver] = useState<{
    name: string;
    email: string;
    password: string;
  } | null>(null);
  const [confirmTemporary, setConfirmTemporary] = useState(false);
  const delivery = useMailDelivery();
  const mailIsTestOnly = delivery?.mode === 'catcher';
  // While email only reaches the test catcher, an invite would never arrive: until the admin
  // picks, the temporary password is selected instead.
  const firstSignIn: FirstSignInMethod =
    form.firstSignIn ?? (mailIsTestOnly ? 'temporary_password' : 'invite');

  useEffect(() => {
    apiGet<{ data: DepartmentSummary[] }>('/admin/departments').then((r) => setDepartments(r.data));
    apiGet<Paginated<UserSummary>>('/admin/users?role=manager&status=active&pageSize=100').then(
      (r) => setManagers(r.data),
    );
  }, []);

  useEffect(() => {
    if (!id) return;
    apiGet<UserSummary>(`/admin/users/${id}`).then(
      (u) => {
        setOriginal(u);
        setForm({
          name: u.name,
          email: u.email,
          employeeCode: u.employeeCode ?? '',
          designation: u.designation ?? '',
          whatsappNumber: u.whatsappNumber ? formatWhatsApp(u.whatsappNumber) : '',
          employmentType: u.employmentType,
          departmentId: u.department?.id ?? '',
          managerId: u.manager?.id ?? '',
          roles: u.roles,
          status: u.status,
          firstSignIn: 'none',
          temporaryPassword: '',
        });
      },
      (e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the user'),
    );
  }, [id]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  function toggleRole(role: Role) {
    set(
      'roles',
      form.roles.includes(role) ? form.roles.filter((r) => r !== role) : [...form.roles, role],
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldErrors({});
    const body = {
      name: form.name,
      email: form.email,
      employeeCode: form.employeeCode,
      designation: form.designation,
      whatsappNumber: form.whatsappNumber.trim() || null,
      employmentType: form.employmentType,
      departmentId: form.departmentId || null,
      managerId: form.managerId || null,
      roles: ROLES.filter((r) => form.roles.includes(r)),
      ...(editing
        ? { status: form.status }
        : {
            firstSignIn,
            ...(firstSignIn === 'temporary_password' &&
              form.temporaryPassword && { temporaryPassword: form.temporaryPassword }),
          }),
    };
    try {
      if (editing) {
        await apiPatch(`/admin/users/${id}`, body);
        navigate('/admin/users');
        return;
      }
      const created = await apiPost<CreatedUser>('/admin/users', body);
      if (created.temporaryPassword) {
        setHandOver({
          name: created.name,
          email: created.email,
          password: created.temporaryPassword,
        });
      } else navigate('/admin/users');
    } catch (err) {
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors);
        setError(err.message);
      } else setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resendInvite() {
    setNotice(null);
    try {
      await apiPost(`/admin/users/${id}/invite`);
      setNotice(`Sent ${form.email} a link to set their password.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the email');
    }
  }

  async function makeTemporaryPassword() {
    setNotice(null);
    setError(null);
    setConfirmTemporary(false);
    try {
      const r = await apiPost<TemporaryPasswordResponse>(
        `/admin/users/${id}/temporary-password`,
        {},
      );
      setHandOver({ name: form.name, email: form.email, password: r.temporaryPassword });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not make a temporary password');
    }
  }

  const managerOptions = managers.filter((m) => m.id !== id);

  if (handOver) {
    return (
      <TemporaryPasswordHandOver
        {...handOver}
        onAnother={
          editing
            ? undefined
            : () => {
                setHandOver(null);
                setForm({ ...empty, firstSignIn: form.firstSignIn });
              }
        }
      />
    );
  }

  const temporaryPasswordWeak =
    firstSignIn === 'temporary_password' &&
    form.temporaryPassword !== '' &&
    !passwordOk(form.temporaryPassword);

  return (
    <section>
      <Link to="/admin/users" className="back-link">
        ← Users
      </Link>
      <h1>{editing ? `Edit ${original?.name ?? 'user'}` : 'Add user'}</h1>
      <MailDeliveryWarning delivery={delivery} />
      <form onSubmit={onSubmit} noValidate className="card form-grid cols-auto">
        <FormError message={error} />
        {notice && <p className="notice">{notice}</p>}
        <Field label="Full name" error={fieldErrors.name}>
          <input value={form.name} onChange={(e) => set('name', e.target.value)} required />
        </Field>
        <Field label="Email" error={fieldErrors.email}>
          <input
            type="email"
            value={form.email}
            onChange={(e) => set('email', e.target.value)}
            required
          />
        </Field>
        <Field label="Employee ID" error={fieldErrors.employeeCode}>
          <input value={form.employeeCode} onChange={(e) => set('employeeCode', e.target.value)} />
        </Field>
        <Field label="Designation" error={fieldErrors.designation}>
          <input value={form.designation} onChange={(e) => set('designation', e.target.value)} />
        </Field>
        <Field
          label="WhatsApp number"
          error={fieldErrors.whatsappNumber}
          hint="Optional. A 10-digit Indian mobile, or with the country code (+44…). Used for “Send on WhatsApp”."
        >
          <input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="98765 43210"
            value={form.whatsappNumber}
            onChange={(e) => set('whatsappNumber', e.target.value)}
          />
        </Field>
        <Field label="Department" error={fieldErrors.departmentId}>
          <select value={form.departmentId} onChange={(e) => set('departmentId', e.target.value)}>
            <option value="">No department</option>
            {departments
              .filter((d) => d.status === 'active' || d.id === form.departmentId)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        </Field>
        <Field
          label="Employment type"
          error={fieldErrors.employmentType}
          hint="Contractual employees must have a reporting manager."
        >
          <select
            value={form.employmentType}
            onChange={(e) => set('employmentType', e.target.value as EmploymentType)}
          >
            {EMPLOYMENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {EMPLOYMENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={
            form.employmentType === 'contractual'
              ? 'Reporting manager (required)'
              : 'Reporting manager'
          }
          error={
            fieldErrors.managerId ??
            (form.employmentType === 'contractual' && !form.managerId
              ? CONTRACTUAL_NEEDS_MANAGER
              : undefined)
          }
          hint={
            form.employmentType === 'regular'
              ? 'Their claims go to this person first. With no manager, claims go straight to Accounts. Only users with the Manager role are listed.'
              : 'Their claims go to this person first. Only users with the Manager role are listed.'
          }
        >
          <select value={form.managerId} onChange={(e) => set('managerId', e.target.value)}>
            <option value="">No manager</option>
            {managerOptions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.department ? ` (${m.department.name})` : ''}
              </option>
            ))}
          </select>
        </Field>

        <fieldset className="roles full">
          <legend>Roles</legend>
          {fieldErrors.roles && <span className="field-error">{fieldErrors.roles}</span>}
          {ROLES.map((role) => (
            <label key={role} className="check">
              <input
                type="checkbox"
                checked={form.roles.includes(role)}
                onChange={() => toggleRole(role)}
              />
              <span>
                <strong>{ROLE_LABELS[role]}</strong>
                <span className="muted small"> · {ROLE_HELP[role]}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {editing ? (
          <label className="check full">
            <input
              type="checkbox"
              checked={form.status === 'active'}
              onChange={(e) => set('status', e.target.checked ? 'active' : 'inactive')}
            />
            <span>Active (inactive users cannot sign in and are signed out at once)</span>
          </label>
        ) : (
          <fieldset className="first-sign-in full">
            <legend>First sign-in</legend>
            <label className="check">
              <input
                type="radio"
                name="firstSignIn"
                checked={firstSignIn === 'temporary_password'}
                onChange={() => set('firstSignIn', 'temporary_password')}
              />
              <span>
                <strong>Give them a temporary password</strong>
                <span className="muted small">
                  {' '}
                  · No email needed. You hand it over; they choose their own password the first time
                  they sign in.
                </span>
              </span>
            </label>
            {firstSignIn === 'temporary_password' && (
              <Field
                label="Temporary password"
                error={fieldErrors.temporaryPassword}
                hint="Leave empty and one is made up for you (like Kp7m-Xw4q-Rt9z). You see it once, after saving."
              >
                <input
                  autoComplete="off"
                  value={form.temporaryPassword}
                  placeholder="Make one up for me"
                  onChange={(e) => set('temporaryPassword', e.target.value)}
                />
              </Field>
            )}
            {temporaryPasswordWeak && <PasswordChecklist password={form.temporaryPassword} />}
            <label className="check">
              <input
                type="radio"
                name="firstSignIn"
                checked={firstSignIn === 'invite'}
                onChange={() => set('firstSignIn', 'invite')}
              />
              <span>
                <strong>Email them a link to set their password</strong>
                <span className="muted small">
                  {mailIsTestOnly
                    ? ' · Email only reaches the test mail catcher right now, so they would not get it.'
                    : ' · The link works for 7 days.'}
                </span>
              </span>
            </label>
            <label className="check">
              <input
                type="radio"
                name="firstSignIn"
                checked={firstSignIn === 'none'}
                onChange={() => set('firstSignIn', 'none')}
              />
              <span>
                <strong>Nothing for now</strong>
                <span className="muted small"> · e.g. they sign in with Google</span>
              </span>
            </label>
          </fieldset>
        )}

        {editing && original?.status === 'active' && confirmTemporary && (
          <div className="card callout warn full" role="alert">
            <strong>Give {original.name} a temporary password?</strong>
            <span className="small">
              It replaces their current password and signs them out on every device. They choose a
              new password the next time they sign in.
            </span>
            <div className="confirm-row">
              <button type="button" className="btn btn-primary" onClick={makeTemporaryPassword}>
                Yes, make a temporary password
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmTemporary(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="actions full">
          {editing && original?.status === 'active' && (
            <>
              <button type="button" className="btn btn-secondary" onClick={resendInvite}>
                {original.hasPassword ? 'Send password reset link' : 'Resend invite'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmTemporary(true)}
              >
                Give a temporary password
              </button>
            </>
          )}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              busy ||
              form.roles.length === 0 ||
              temporaryPasswordWeak ||
              (form.employmentType === 'contractual' && !form.managerId)
            }
          >
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Create user'}
          </button>
        </div>
      </form>
    </section>
  );
}

/** Shown once after a temporary password is made: the admin copies it and hands it over. */
function TemporaryPasswordHandOver({
  name,
  email,
  password,
  onAnother,
}: {
  name: string;
  email: string;
  password: string;
  onAnother?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <section>
      <Link to="/admin/users" className="back-link">
        ← Users
      </Link>
      <h1>Temporary password for {name}</h1>
      <div className="card form-grid">
        <p>
          Give {name} this password, in person or by phone or WhatsApp. They sign in with{' '}
          <strong>{email}</strong> and this password, and must then choose their own.
        </p>
        <div className="temp-password">
          <code aria-label="Temporary password">{password}</code>
          <button type="button" className="btn btn-secondary" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="notice">
          This is the only time it is shown. If it gets lost, open the user and choose “Give a
          temporary password” again.
        </p>
        <div className="actions">
          {onAnother && (
            <button type="button" className="btn btn-secondary" onClick={onAnother}>
              Add another user
            </button>
          )}
          <Link to="/admin/users" className="btn btn-primary">
            Done
          </Link>
        </div>
      </div>
    </section>
  );
}
