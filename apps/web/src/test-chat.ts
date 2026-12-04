import type { ChatMessage, ChatThread } from '@ticketmanager/shared';
import { encryptMessage, newChatKey, wrapFor } from './lib/chatCrypto';
import type { Routes } from './test-utils';

/**
 * A stand-in for the server's side of encrypted chat on one claim or advance: it registers this
 * browser's device and hands it the chat key wrapped for that device, just as the API does.
 * `messages` are written in plain text here and encrypted on the way out.
 */
export function fakeEncryptedChat(
  path: string,
  {
    messages = [],
    hasKey = true,
    canPost = true,
  }: {
    messages?: (Omit<ChatMessage, 'keyId'> & { keyId?: string | null })[];
    hasKey?: boolean;
    canPost?: boolean;
  } = {},
) {
  const state = {
    publicKey: '',
    key: hasKey ? newChatKey() : null,
    /** What the app wrapped for its own device when it started the key. */
    ownShare: null as string | null,
    created: null as { device: string; shares: { deviceId?: string; wrapped: string }[] } | null,
    posted: [] as { keyId: string; body: string }[],
  };
  const keyId = 'k1';

  async function wire(m: (typeof messages)[number]): Promise<ChatMessage> {
    if (m.keyId === null) return { ...m, keyId: null };
    return { ...m, keyId, body: await encryptMessage(state.key!, keyId, m.body) };
  }

  const routes: Routes = {
    'POST /chat-keys/devices': (body) => {
      state.publicKey = (body as { publicKey: string }).publicKey;
      return { status: 201, body: { id: 'dev1' } };
    },
    'GET /chat-keys/devices/dev1': () => ({ status: 200, body: { id: 'dev1' } }),
    'GET /chat-keys/teams': () => ({ status: 200, body: [] }),
    'GET /chat-keys/pending': () => ({ status: 200, body: { teams: [], chats: [] } }),
    [`GET ${path}/chat`]: async () => {
      const key =
        state.ownShare !== null
          ? { keyId, via: 'device', wrapped: state.ownShare }
          : state.key && state.publicKey
            ? { keyId, via: 'device', wrapped: await wrapFor(state.publicKey, state.key) }
            : null;
      const thread: ChatThread = {
        messages: await Promise.all(messages.map(wire)),
        canPost,
        hasKey: !!state.key || state.ownShare !== null,
        key: key as ChatThread['key'],
      };
      return { status: 200, body: thread };
    },
    [`GET ${path}/chat/recipients`]: () => ({ status: 200, body: [] }),
    [`POST ${path}/chat/key`]: (body) => {
      state.created = body as typeof state.created;
      state.ownShare = state.created!.shares.find((s) => s.deviceId === 'dev1')!.wrapped;
      return { status: 201, body: { id: keyId } };
    },
    [`POST ${path}/chat`]: (body) => {
      const b = body as { keyId: string; body: string };
      state.posted.push(b);
      return {
        status: 201,
        body: {
          id: 100 + state.posted.length,
          author: { id: 'u1', name: 'Rahul Das' },
          authorRole: 'employee',
          body: b.body,
          keyId: b.keyId,
          createdAt: '2026-11-27T05:05:00.000Z',
        } satisfies ChatMessage,
      };
    },
  };
  /** The key as the server would hand it to this browser, and a message encrypted with it. */
  const access = async () =>
    ({ keyId, via: 'device', wrapped: await wrapFor(state.publicKey, state.key!) }) as const;
  const encrypt = (text: string) => encryptMessage(state.key!, keyId, text);
  return { routes, state, access, encrypt, keyId };
}
