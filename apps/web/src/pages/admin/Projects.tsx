import type { Project } from '@ticketmanager/shared';
import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Field, FormError } from '../../components/forms';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '../../lib/api';

interface Draft {
  id?: string;
  name: string;
  code: string;
  description: string;
  status: Project['status'];
}

const blank: Draft = { name: '', code: '', description: '', status: 'active' };

/** Company projects that vouchers are booked to. Admins and Accounts look after them. */
export function Projects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  /** The project waiting for a second click on Delete. */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    apiGet<{ data: Project[] }>('/projects?all=true').then(
      (r) => setProjects(r.data),
      (e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load projects'),
    );
  }, []);
  useEffect(load, [load]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setError(null);
    setFieldErrors({});
    const body = {
      name: draft.name,
      code: draft.code,
      description: draft.description,
      status: draft.status,
    };
    try {
      if (draft.id) await apiPatch(`/projects/${draft.id}`, body);
      else await apiPost('/projects', body);
      setDraft(null);
      load();
    } catch (err) {
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors);
        setError(err.message);
      } else setError('Could not reach the server. Try again.');
    }
  }

  async function setStatus(p: Project, status: Project['status']) {
    setError(null);
    setNotice(null);
    setBusy(p.id);
    try {
      await apiPatch(`/projects/${p.id}`, { status });
      setNotice(
        status === 'active'
          ? `"${p.name}" is open again for new claims.`
          : `"${p.name}" is closed. It no longer shows in the project list on new claims.`,
      );
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
    } finally {
      setBusy(null);
    }
  }

  async function remove(p: Project) {
    if (confirmDelete !== p.id) {
      setConfirmDelete(p.id);
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(p.id);
    try {
      await apiDelete(`/projects/${p.id}`);
      setNotice(`"${p.name}" is deleted.`);
      if (draft?.id === p.id) setDraft(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
    } finally {
      setConfirmDelete(null);
      setBusy(null);
    }
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="muted">
            Employees book each project expense to a project, so you can see the spend per project
            under Reports. Employees can add a project that isn&apos;t listed while filling in a
            claim; those show who added them, so you can check the name. Close a finished project:
            old claims keep it, and new ones can&apos;t pick it. A project no claim uses can be
            deleted.
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setDraft({ ...blank })}>
          + Add project
        </button>
      </div>

      <FormError message={error} />
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      {draft && (
        <form className="card form-grid" onSubmit={onSubmit} noValidate>
          <h2 className="full">{draft.id ? 'Edit project' : 'New project'}</h2>
          <Field label="Name" error={fieldErrors.name}>
            <input
              value={draft.name}
              maxLength={100}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              autoFocus
            />
          </Field>
          <Field label="Code" error={fieldErrors.code} hint="Optional, e.g. PRJ-104">
            <input
              value={draft.code}
              maxLength={30}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
            />
          </Field>
          <Field label="Status">
            <select
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value as Draft['status'] })}
            >
              <option value="active">Active</option>
              <option value="inactive">Closed</option>
            </select>
          </Field>
          <div className="full">
            <Field label="Description" error={fieldErrors.description} hint="Optional">
              <input
                value={draft.description}
                maxLength={200}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </Field>
          </div>
          <div className="actions full">
            <button type="button" className="btn btn-secondary" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!draft.name.trim()}>
              Save
            </button>
          </div>
        </form>
      )}

      <div className="card table-card">
        <table className="table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Code</th>
              <th>Description</th>
              <th className="num">Claims</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {projects.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.name}
                  {c.addedBy && (
                    <div className="muted small">Added by {c.addedBy.name} from a claim</div>
                  )}
                </td>
                <td>{c.code ?? '—'}</td>
                <td>{c.description ?? '—'}</td>
                <td className="num">{c.claims ?? '—'}</td>
                <td>
                  <span className={`pill ${c.status === 'active' ? 'up' : 'muted-pill'}`}>
                    {c.status === 'active' ? 'Active' : 'Closed'}
                  </span>
                </td>
                <td>
                  <div className="row-actions">
                    <button
                      className="btn btn-link"
                      aria-label={`Edit ${c.name}`}
                      onClick={() =>
                        setDraft({
                          id: c.id,
                          name: c.name,
                          code: c.code ?? '',
                          description: c.description ?? '',
                          status: c.status,
                        })
                      }
                    >
                      Edit
                    </button>
                    <button
                      className="btn btn-link"
                      disabled={busy === c.id}
                      aria-label={`${c.status === 'active' ? 'Close' : 'Reopen'} ${c.name}`}
                      onClick={() =>
                        void setStatus(c, c.status === 'active' ? 'inactive' : 'active')
                      }
                    >
                      {c.status === 'active' ? 'Close' : 'Reopen'}
                    </button>
                    {c.claims === 0 && (
                      <button
                        className="btn btn-link danger"
                        disabled={busy === c.id}
                        aria-label={
                          confirmDelete === c.id ? `Yes, delete ${c.name}` : `Delete ${c.name}`
                        }
                        onClick={() => void remove(c)}
                        onBlur={() => setConfirmDelete((id) => (id === c.id ? null : id))}
                      >
                        <Trash2 size={14} aria-hidden />{' '}
                        {confirmDelete === c.id ? 'Yes, delete' : 'Delete'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {projects.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No projects yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
