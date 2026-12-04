import type { ChatMessage } from '@ticketmanager/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetChatKeys } from '../lib/chatKeys';
import { fakeEncryptedChat } from '../test-chat';
import { voucher } from '../test-fixtures';
import { makeUser, mockApi, renderApp, session, type Routes } from '../test-utils';

afterEach(() => {
  vi.unstubAllGlobals();
  resetChatKeys();
});

const rahul = makeUser();
const signedIn: Routes = {
  'POST /auth/refresh': () => ({ status: 200, body: session(rahul) }),
};
const fromNeha: Omit<ChatMessage, 'keyId'> = {
  id: 1,
  author: { id: 'acc1', name: 'Neha Joshi' },
  authorRole: 'accounts',
  body: 'Please share the hotel bill',
  createdAt: '2026-11-27T05:00:00.000Z',
};
const submitted = voucher({
  submittedAt: '2026-11-26T05:00:00.000Z',
  approvalStatus: 'pending_accounts',
});
const claimPage: Routes = {
  ...signedIn,
  'GET /vouchers/v1': () => ({ status: 200, body: submitted }),
  'GET /vouchers/v1/follow-up': () => ({ status: 200, body: { waitingOn: null } }),
};

describe('chat on a claim', () => {
  it('decrypts the conversation and sends an encrypted reply', async () => {
    const chat = fakeEncryptedChat('/vouchers/v1', { messages: [fromNeha] });
    mockApi({ ...claimPage, ...chat.routes });
    renderApp('/expenses/v1');

    const region = await screen.findByRole('region', { name: 'Chat' });
    expect(await within(region).findByText('Please share the hotel bill')).toBeInTheDocument();
    expect(within(region).getByText('Neha Joshi · Accounts')).toBeInTheDocument();
    expect(within(region).getByText('End-to-end encrypted')).toBeInTheDocument();

    await userEvent.type(within(region).getByLabelText('Message'), 'Attached it now{Enter}');
    await waitFor(() => expect(within(region).getByLabelText('Message')).toHaveValue(''));
    expect(within(region).getByText('Attached it now')).toBeInTheDocument();
    // The server only ever sees scrambled text.
    const sent = chat.state.posted[0]!;
    expect(sent.keyId).toBe('k1');
    expect(sent.body).not.toContain('Attached');
    expect(sent.body).toMatch(/^v1\./);
  });

  it('starts the chat key with the first message', async () => {
    const chat = fakeEncryptedChat('/vouchers/v1', { hasKey: false });
    mockApi({ ...claimPage, ...chat.routes });
    renderApp('/expenses/v1');

    const region = await screen.findByRole('region', { name: 'Chat' });
    await userEvent.type(within(region).getByLabelText('Message'), 'Hello{Enter}');
    await waitFor(() => expect(within(region).getByLabelText('Message')).toHaveValue(''));
    expect(within(region).getByText('Hello')).toBeInTheDocument();
    expect(chat.state.created!.device).toBe('dev1');
    expect(chat.state.created!.shares.map((s) => s.deviceId)).toEqual(['dev1']);
    expect(chat.state.posted[0]!.body).not.toContain('Hello');
  });

  it('shows older unencrypted messages as they are', async () => {
    const chat = fakeEncryptedChat('/vouchers/v1', {
      messages: [{ ...fromNeha, keyId: null }],
      hasKey: false,
    });
    mockApi({ ...claimPage, ...chat.routes });
    renderApp('/expenses/v1');
    const region = await screen.findByRole('region', { name: 'Chat' });
    expect(await within(region).findByText('Please share the hotel bill')).toBeInTheDocument();
    expect(within(region).getByText(/sent before encryption/)).toBeInTheDocument();
  });

  it('waits for the key on a device that has no copy yet', async () => {
    mockApi({
      ...claimPage,
      ...fakeEncryptedChat('/vouchers/v1').routes,
      'GET /vouchers/v1/chat': () => ({
        status: 200,
        body: {
          messages: [{ ...fromNeha, keyId: 'k1', body: 'v1.AAAA.BBBB' }],
          canPost: true,
          hasKey: true,
          key: null,
        },
      }),
    });
    renderApp('/expenses/v1');
    const region = await screen.findByRole('region', { name: 'Chat' });
    expect(await within(region).findByRole('status')).toHaveTextContent(
      /doesn't have the key to this chat yet/,
    );
    expect(within(region).getByText('Encrypted message')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: /Send/ })).toBeDisabled();
  });

  it('has no chat on a draft', async () => {
    const calls = mockApi({
      ...signedIn,
      'GET /vouchers/v1': () => ({ status: 200, body: voucher() }),
    });
    renderApp('/expenses/v1');
    expect(
      await screen.findByRole('heading', { name: /EXP-2026-00001/, level: 1 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Chat' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.key === 'GET /vouchers/v1/chat')).toBe(false);
  });
});
