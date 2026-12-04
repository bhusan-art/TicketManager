import type { ChatConversation, ChatMessage } from '@ticketmanager/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetChatKeys } from '../lib/chatKeys';
import { fakeEncryptedChat } from '../test-chat';
import { makeUser, mockApi, renderApp, session, type Routes } from '../test-utils';

afterEach(() => {
  vi.unstubAllGlobals();
  resetChatKeys();
});

const rahul = makeUser();
const signedIn: Routes = {
  'POST /auth/refresh': () => ({ status: 200, body: session(rahul) }),
  'GET /vouchers/counts': () => ({ status: 200, body: { all: 0 } }),
};
const claim: ChatConversation = {
  kind: 'voucher',
  id: 'v1',
  number: 'EXP-2026-00007',
  purpose: 'Pune trip',
  employee: { id: 'u1', name: 'Rahul Das' },
  lastMessage: {
    body: 'Please share the hotel bill',
    keyId: 'k1',
    author: { id: 'acc1', name: 'Neha Joshi' },
    createdAt: '2026-11-27T05:00:00.000Z',
  },
  key: null,
  unread: true,
  activityAt: '2026-11-27T05:00:00.000Z',
};
const advance: ChatConversation = {
  kind: 'advance',
  id: 'a1',
  number: 'ADV-2026-00002',
  purpose: 'Site visit',
  employee: { id: 'u1', name: 'Rahul Das' },
  lastMessage: null,
  key: null,
  unread: false,
  activityAt: '2026-11-26T05:00:00.000Z',
};
const fromNeha: Omit<ChatMessage, 'keyId'> = {
  id: 1,
  author: { id: 'acc1', name: 'Neha Joshi' },
  authorRole: 'accounts',
  body: 'Please share the hotel bill',
  createdAt: '2026-11-27T05:00:00.000Z',
};

describe('corner chat button', () => {
  it('shows unread chats, opens one and sends a reply without leaving the page', async () => {
    const fake = fakeEncryptedChat('/vouchers/v1', { messages: [fromNeha] });
    const calls = mockApi({
      ...signedIn,
      ...fake.routes,
      'GET /chats/unread-count': () => ({ status: 200, body: { unread: 1 } }),
      'GET /chats': async () => {
        const encrypted: ChatConversation = {
          ...claim,
          key: await fake.access(),
          lastMessage: {
            ...claim.lastMessage!,
            body: await fake.encrypt('Please share the hotel bill'),
          },
        };
        return { status: 200, body: { conversations: [encrypted, advance], unread: 1 } };
      },
    });
    renderApp('/');

    const button = await screen.findByRole('button', { name: 'Chats, 1 unread' });
    await userEvent.click(button);
    const panel = await screen.findByRole('dialog', { name: 'Chats' });
    expect(await within(panel).findByText('EXP-2026-00007')).toBeInTheDocument();
    expect(within(panel).getByText('Neha: Please share the hotel bill')).toBeInTheDocument();
    expect(within(panel).getByText('No messages yet. Start the chat.')).toBeInTheDocument();
    expect(within(panel).getByLabelText('Unread')).toBeInTheDocument();

    await userEvent.click(within(panel).getByText('EXP-2026-00007'));
    const chat = await within(panel).findByRole('region', { name: 'Chat' });
    expect(await within(chat).findByText('Please share the hotel bill')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Open EXP-2026-00007' })).toHaveAttribute(
      'href',
      '/expenses/v1',
    );

    await userEvent.type(within(chat).getByLabelText('Message'), 'Attached it now{Enter}');
    await waitFor(() => expect(within(chat).getByLabelText('Message')).toHaveValue(''));
    expect(within(chat).getByText('Attached it now')).toBeInTheDocument();
    expect(fake.state.posted[0]!.body).not.toContain('Attached');
    expect(calls.find((c) => c.key === 'GET /chats')!.query).toBe('device=dev1');
    // Still on the dashboard.
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole('button', { name: 'Back to all chats' }));
    expect(await within(panel).findByText('ADV-2026-00002')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Chats' })).not.toBeInTheDocument();
  });

  it('says so when there is nothing to chat about yet', async () => {
    mockApi({
      ...signedIn,
      'GET /chats/unread-count': () => ({ status: 200, body: { unread: 0 } }),
      'GET /chats': () => ({ status: 200, body: { conversations: [], unread: 0 } }),
    });
    renderApp('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Chats' }));
    expect(await screen.findByText(/No conversations yet/)).toBeInTheDocument();
  });
});
