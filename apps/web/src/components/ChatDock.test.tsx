import type { ChatConversation, ChatMessage } from '@ticketmanager/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeUser, mockApi, renderApp, session, type Routes } from '../test-utils';

afterEach(() => vi.unstubAllGlobals());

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
    author: { id: 'acc1', name: 'Neha Joshi' },
    createdAt: '2026-11-27T05:00:00.000Z',
  },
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
  unread: false,
  activityAt: '2026-11-26T05:00:00.000Z',
};
const fromNeha: ChatMessage = {
  id: 1,
  author: { id: 'acc1', name: 'Neha Joshi' },
  authorRole: 'accounts',
  body: 'Please share the hotel bill',
  createdAt: '2026-11-27T05:00:00.000Z',
};

describe('corner chat button', () => {
  it('shows unread chats, opens one and sends a reply without leaving the page', async () => {
    const calls = mockApi({
      ...signedIn,
      'GET /chats/unread-count': () => ({ status: 200, body: { unread: 1 } }),
      'GET /chats': () => ({
        status: 200,
        body: { conversations: [claim, advance], unread: 1 },
      }),
      'GET /vouchers/v1/chat': () => ({
        status: 200,
        body: { messages: [fromNeha], canPost: true },
      }),
      'POST /vouchers/v1/chat': (body) => ({
        status: 201,
        body: {
          id: 2,
          author: { id: 'u1', name: 'Rahul Das' },
          authorRole: 'employee',
          body: (body as { body: string }).body,
          createdAt: '2026-11-27T05:05:00.000Z',
        },
      }),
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
    expect(within(chat).getByText('Please share the hotel bill')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Open EXP-2026-00007' })).toHaveAttribute(
      'href',
      '/expenses/v1',
    );

    await userEvent.type(within(chat).getByLabelText('Message'), 'Attached it now{Enter}');
    expect(await within(chat).findByText('Attached it now')).toBeInTheDocument();
    expect(calls.find((c) => c.key === 'POST /vouchers/v1/chat')!.body).toEqual({
      body: 'Attached it now',
    });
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
