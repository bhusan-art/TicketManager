import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeUser, mockApi, renderApp, session, type Routes } from '../test-utils';
import { perms, voucher } from '../test-fixtures';

afterEach(() => vi.unstubAllGlobals());

const rahul = makeUser();
const neha = makeUser({
  id: 'a1',
  name: 'Neha Joshi',
  email: 'neha@company.com',
  roles: ['accounts', 'employee'],
  activeRole: 'accounts',
});
const dashboard = {
  month: '2026-12',
  toVerify: { count: 0, amountPaise: 0 },
  awaitingPayment: { count: 1, amountPaise: 720_000 },
  paidThisMonth: { count: 0, amountPaise: 0 },
  paidLastMonth: { count: 1, amountPaise: 5_000_000 },
  claimedThisMonth: { count: 1, amountPaise: 720_000 },
  claimedLastMonth: { count: 1, amountPaise: 5_000_000 },
  openAdvances: { count: 0, amountPaise: 0, overdue: 0 },
  liabilityAging: [],
  monthly: [],
};
const emptyPage = { data: [], meta: { page: 1, pageSize: 5, total: 0, totalPages: 0 } };

/** Rahul's tab. `state.who` is the account the browser's sign-in cookie now belongs to. */
function rahulsTab(state: { who: typeof rahul; counts: Record<string, number> }): Routes {
  return {
    'POST /auth/refresh': () => ({ status: 200, body: session(state.who) }),
    // Rahul's access token stops working once the cookie belongs to someone else.
    'GET /vouchers/counts': () =>
      state.who === rahul
        ? { status: 200, body: state.counts }
        : { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Expired' } } },
    'GET /vouchers': () => ({ status: 200, body: emptyPage }),
    'GET /accounts/dashboard': () => ({ status: 200, body: dashboard }),
    'GET /approvals': () => ({ status: 200, body: emptyPage }),
    'GET /vouchers/v1': () => ({
      status: 200,
      body: voucher({
        approvalStatus: 'approved',
        paymentStatus: 'payment_pending',
        approvedTotalPaise: 720_000,
        outstandingPaise: 720_000,
        waitingOn: null,
        can: perms({ comment: true, pay: state.who !== rahul }),
      }),
    }),
  };
}

const accountMenu = () => screen.getByRole('button', { name: /^Account menu for/ });

describe('one browser, several tabs', () => {
  it("switches the tab to the new account instead of showing Rahul's name with Accounts' buttons", async () => {
    const state = { who: rahul, counts: { all: 1, pending: 1, approved: 0 } };
    mockApi(rahulsTab(state));
    renderApp('/expenses/v1');
    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeInTheDocument();
    expect(accountMenu()).toHaveAccessibleName('Account menu for Rahul Das');
    expect(screen.queryByRole('button', { name: /Record payment/ })).not.toBeInTheDocument();

    // Someone signs in as Neha (Accounts) in another tab of this browser.
    state.who = neha;
    await act(async () => {
      const other = new BroadcastChannel('ticketmanager-auth');
      other.postMessage({ type: 'changed' });
      other.close();
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You are now signed in as Neha Joshi',
    );
    expect(accountMenu()).toHaveAccessibleName('Account menu for Neha Joshi');
    // Back on the dashboard, as Accounts: no screen loaded for Rahul stays up.
    expect(await screen.findByText('Approved, not paid')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Payment' })).not.toBeInTheDocument();
  });

  it('notices the change on the next request even without a message from the other tab', async () => {
    const state = { who: rahul, counts: { all: 1, pending: 1, approved: 0 } };
    mockApi(rahulsTab(state));
    renderApp('/');
    expect(await screen.findByText('Approved', { selector: '.kpi-label' })).toBeInTheDocument();

    state.who = neha;
    // Coming back to the tab re-reads the dashboard; that request finds the new account.
    await act(async () => {
      fireEvent.focus(window);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('Neha Joshi');
    expect(accountMenu()).toHaveAccessibleName('Account menu for Neha Joshi');
  });

  it('signs this tab out when another tab signs out', async () => {
    const state = { who: rahul, counts: { all: 0 } };
    mockApi({
      ...rahulsTab(state),
      'GET /auth/config': () => ({ status: 200, body: { googleEnabled: false } }),
    });
    renderApp('/');
    await screen.findByText('Approved', { selector: '.kpi-label' });

    await act(async () => {
      const other = new BroadcastChannel('ticketmanager-auth');
      other.postMessage({ type: 'signed-out' });
      other.close();
    });

    expect(await screen.findByRole('button', { name: /sign in/i })).toBeInTheDocument();
  });
});

describe('dashboard figures', () => {
  it('go up after approval without reloading the page', async () => {
    const state = { who: rahul, counts: { all: 1, pending: 1, approved: 0 } };
    mockApi(rahulsTab(state));
    renderApp('/');
    const approved = () =>
      (screen.getByText('Approved', { selector: '.kpi-label' }).closest('a') as HTMLElement)!;
    await waitFor(() => expect(within(approved()).getByText('0')).toBeInTheDocument());

    // Accounts gives the final approval elsewhere; Rahul comes back to the app.
    state.counts = { all: 1, pending: 0, approved: 1 };
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(within(approved()).getByText('1')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
