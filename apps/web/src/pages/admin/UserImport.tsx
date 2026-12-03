import {
  readUserCsv,
  USER_IMPORT_MAX_ROWS,
  USER_IMPORT_TEMPLATE,
  type ImportUsersResult,
  type UserImportRow,
  type UserImportResultRow,
} from '@ticketmanager/shared';
import { useState, type ChangeEvent } from 'react';
import { Link } from 'react-router';
import { FormError } from '../../components/forms';
import { ApiError, apiGet, apiPost } from '../../lib/api';
import { downloadCsv } from '../../lib/csv';

const FIELD_LABELS: Record<string, string> = {
  email: 'Email',
  name: 'Name',
  employeeCode: 'Employee code',
  designation: 'Designation',
  whatsappNumber: 'WhatsApp',
  employmentType: 'Employment type',
  departmentId: 'Department',
  managerId: 'Manager',
  roles: 'Roles',
};

const ACTION_LABELS: Record<UserImportResultRow['action'], string> = {
  create: 'New user',
  update: 'Update',
  unchanged: 'No change',
  error: 'Problem',
};

const ACTION_PILLS: Record<UserImportResultRow['action'], string> = {
  create: 'up',
  update: 'pending',
  unchanged: 'muted-pill',
  error: 'down',
};

/** Admin > Users > Import from CSV: add people and replace placeholder emails in bulk. */
export function UserImport() {
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<UserImportRow[] | null>(null);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [sendInvites, setSendInvites] = useState(true);
  const [preview, setPreview] = useState<ImportUsersResult | null>(null);
  const [done, setDone] = useState<ImportUsersResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function exportUsers() {
    setError(null);
    try {
      const { csv } = await apiGet<{ csv: string }>('/admin/users/export');
      downloadCsv('users.csv', csv);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not download the users');
    }
  }

  async function run(rowsToSend: UserImportRow[], apply: boolean) {
    setBusy(true);
    setError(null);
    try {
      const result = await apiPost<ImportUsersResult>('/admin/users/import', {
        rows: rowsToSend,
        apply,
        sendInvites,
      });
      if (result.applied) {
        setDone(result);
        setPreview(null);
        setRows(null);
      } else setPreview(result);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDone(null);
    setPreview(null);
    setError(null);
    setFileName(file.name);
    const parsed = readUserCsv(await file.text());
    setIgnored(parsed.ignoredColumns.filter(Boolean));
    if (parsed.error) {
      setRows(null);
      setError(parsed.error);
      return;
    }
    if (parsed.rows.length > USER_IMPORT_MAX_ROWS) {
      setRows(null);
      setError(
        `The file has ${parsed.rows.length} rows; import at most ${USER_IMPORT_MAX_ROWS} at a time.`,
      );
      return;
    }
    setRows(parsed.rows);
    await run(parsed.rows, false);
  }

  const counts = preview?.counts;
  const changes = counts ? counts.create + counts.update : 0;

  return (
    <section>
      <div className="page-head">
        <div>
          <p className="muted small">
            <Link to="/admin/users">Users &amp; roles</Link> /
          </p>
          <h1>Import users from CSV</h1>
          <p className="muted">
            Add your team in one go, or replace placeholder emails with everyone&apos;s real
            address.
          </p>
        </div>
      </div>

      <div className="card">
        <h2>1. Get a file</h2>
        <p>
          To change emails of people already here, download the current list, type each
          person&apos;s real address in the <strong>email</strong> column and leave{' '}
          <strong>current_email</strong> as it is. To add new people, use the template or add rows
          with <strong>current_email</strong> left blank.
        </p>
        <div className="actions">
          <button type="button" className="btn btn-secondary" onClick={exportUsers}>
            Download current users
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => downloadCsv('users-template.csv', USER_IMPORT_TEMPLATE)}
          >
            Download blank template
          </button>
        </div>
        <details>
          <summary>What each column means</summary>
          <ul className="small">
            <li>
              <strong>current_email</strong>: the address the person has in TicketManager today.
              Fill it in only to change someone&apos;s email.
            </li>
            <li>
              <strong>email</strong>: their real address. Sign-in, Google sign-in and every
              notification use it.
            </li>
            <li>
              <strong>name</strong>, <strong>employee_code</strong>, <strong>designation</strong>,{' '}
              <strong>whatsapp</strong>: as on the user form. A row with a known employee code
              updates that person.
            </li>
            <li>
              <strong>employment_type</strong>: regular or contractual (contractual needs a
              manager).
            </li>
            <li>
              <strong>department</strong>: the department&apos;s name or code.
            </li>
            <li>
              <strong>manager_email</strong>: the reporting manager&apos;s email. They need the
              Manager role, and can be a new person further down the same file.
            </li>
            <li>
              <strong>roles</strong>: any of employee, manager, accounts, director, admin, separated
              by ; (for example employee;manager). New people default to employee.
            </li>
            <li>Blank cells leave what&apos;s there today unchanged.</li>
          </ul>
        </details>
      </div>

      <div className="card">
        <h2>2. Upload it</h2>
        <p className="muted small">
          Nothing is saved yet: you&apos;ll see what each row will do first.
        </p>
        <label className="btn btn-primary">
          Choose CSV file
          <input type="file" accept=".csv,text/csv" hidden onChange={onFile} disabled={busy} />
        </label>
        {fileName && <span className="muted small"> {fileName}</span>}
        {ignored.length > 0 && <p className="muted small">Ignored columns: {ignored.join(', ')}</p>}
        <FormError message={error} />
      </div>

      {done && (
        <div className="notice" role="status">
          Imported. {done.counts.create} added, {done.counts.update} updated
          {done.counts.unchanged ? `, ${done.counts.unchanged} unchanged` : ''}.
          {done.invitesSent > 0 &&
            ` Sent ${done.invitesSent} set-password ${done.invitesSent === 1 ? 'email' : 'emails'}.`}{' '}
          <Link to="/admin/users">Back to users</Link>
        </div>
      )}

      {preview && counts && (
        <>
          <div className="card">
            <div>
              <h2>3. Check and import</h2>
              <p className="muted small">
                {counts.create} new · {counts.update} to update · {counts.unchanged} unchanged
                {counts.error > 0 && (
                  <span className="error-text">
                    {' '}
                    · {counts.error} with problems. Fix them in the file and upload it again;
                    nothing is imported until every row is right.
                  </span>
                )}
              </p>
            </div>
            <div className="actions">
              <label className="check">
                <input
                  type="checkbox"
                  checked={sendInvites}
                  onChange={(e) => setSendInvites(e.target.checked)}
                />{' '}
                Email a set-password link to new people, and to anyone whose email changed and who
                hasn&apos;t set a password yet
              </label>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || counts.error > 0 || changes === 0 || !rows}
                onClick={() => rows && run(rows, true)}
              >
                {busy ? 'Importing…' : `Import ${changes} ${changes === 1 ? 'row' : 'rows'}`}
              </button>
            </div>
          </div>
          <div className="card table-card">
            <table className="table">
              <thead>
                <tr>
                  <th>Line</th>
                  <th>Person</th>
                  <th>What happens</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>
                      {r.name || '—'}
                      <div className="muted small">{r.email}</div>
                    </td>
                    <td>
                      <span className={`pill ${ACTION_PILLS[r.action]}`}>
                        {ACTION_LABELS[r.action]}
                      </span>
                    </td>
                    <td>
                      {r.errors.length > 0 ? (
                        <ul className="error-text small">
                          {r.errors.map((m) => (
                            <li key={m}>{m}</li>
                          ))}
                        </ul>
                      ) : (
                        <span className="small">
                          {r.previousEmail && (
                            <div>
                              Email {r.previousEmail} → {r.email}
                            </div>
                          )}
                          {r.action === 'update' &&
                            r.changes.filter((c) => c !== 'email').length > 0 && (
                              <div className="muted">
                                Changes:{' '}
                                {r.changes
                                  .filter((c) => c !== 'email')
                                  .map((c) => FIELD_LABELS[c] ?? c)
                                  .join(', ')}
                              </div>
                            )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
