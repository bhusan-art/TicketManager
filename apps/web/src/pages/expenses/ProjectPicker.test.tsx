import type { Project } from '@ticketmanager/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeUser, mockApi, renderApp, session } from '../../test-utils';

afterEach(() => vi.unstubAllGlobals());

const metro: Project = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Mumbai Metro',
  code: 'PRJ-104',
  description: null,
  status: 'active',
  addedBy: null,
};
const nashik: Project = {
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Nashik survey',
  code: null,
  description: null,
  status: 'active',
  addedBy: { id: 'u1', name: 'Rahul Das' },
};

describe('project on a claim', () => {
  it('lets the employee add a project that is not in the list', async () => {
    const calls = mockApi({
      'POST /auth/refresh': () => ({ status: 200, body: session(makeUser()) }),
      'GET /projects': () => ({ status: 200, body: { data: [metro] } }),
      'POST /projects/suggest': () => ({ status: 201, body: nashik }),
    });
    renderApp('/expenses/new');
    await userEvent.click(await screen.findByRole('radio', { name: 'Project expense' }));
    await screen.findByRole('option', { name: 'PRJ-104 · Mumbai Metro' });
    await userEvent.selectOptions(screen.getByLabelText('Project'), '＋ Add a new project…');
    const add = screen.getByRole('button', { name: 'Add project' });
    expect(add).toBeDisabled();
    await userEvent.type(screen.getByLabelText('New project name'), 'Nashik survey');
    await userEvent.click(add);

    expect(await screen.findByRole('option', { name: 'Nashik survey' })).toBeInTheDocument();
    expect(screen.getByLabelText('Project')).toHaveValue(nashik.id);
    expect(screen.queryByLabelText('New project name')).not.toBeInTheDocument();
    expect(calls.find((c) => c.key === 'POST /projects/suggest')!.body).toEqual({
      name: 'Nashik survey',
    });

    // Switching to an office expense hides the project list.
    await userEvent.click(screen.getByRole('radio', { name: 'Office expense' }));
    expect(screen.queryByLabelText('Project')).not.toBeInTheDocument();
  });

  it('shows why a project cannot be added', async () => {
    mockApi({
      'POST /auth/refresh': () => ({ status: 200, body: session(makeUser()) }),
      'GET /projects': () => ({ status: 200, body: { data: [metro] } }),
      'POST /projects/suggest': () => ({
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message: '"Old site" is closed. Ask Accounts to reopen it, or pick another project.',
          },
        },
      }),
    });
    renderApp('/expenses/new');
    await userEvent.click(await screen.findByRole('radio', { name: 'Project expense' }));
    await userEvent.selectOptions(screen.getByLabelText('Project'), '＋ Add a new project…');
    await userEvent.type(screen.getByLabelText('New project name'), 'Old site{Enter}');
    expect(await screen.findByText(/"Old site" is closed/)).toBeInTheDocument();
  });
});
