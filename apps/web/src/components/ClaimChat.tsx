import '@chatscope/chat-ui-kit-styles/dist/default/styles.min.css';
import {
  Message,
  MessageList,
  MessageSeparator,
  type MessageModel,
} from '@chatscope/chat-ui-kit-react';
import {
  CHAT_MESSAGE_MAX,
  ROLE_LABELS,
  type ChatMessage,
  type ChatThread,
} from '@ticketmanager/shared';
import { Lock, MessagesSquare, Send } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useUser } from '../auth/AuthContext';
import { ApiError, apiGet, apiPost } from '../lib/api';
import { cryptoAvailable, decryptMessage, encryptMessage } from '../lib/chatCrypto';
import { chatDevice, createChatKey, openChatKey, type ChatDevice } from '../lib/chatKeys';
import { notificationsChanged } from '../lib/notifications';
import { FormError } from './forms';

/** How often an open chat checks for new messages, in ms. */
export const CHAT_POLL_MS = 5000;

const timeFormat = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** Where a message sits in a run from the same author, for the bubble shape. */
function position(list: ChatMessage[], i: number): MessageModel['position'] {
  const same = (j: number) =>
    list[j] !== undefined &&
    list[j]!.author.id === list[i]!.author.id &&
    dayFormat.format(new Date(list[j]!.createdAt)) ===
      dayFormat.format(new Date(list[i]!.createdAt));
  const prev = same(i - 1);
  const next = same(i + 1);
  if (prev && next) return 'normal';
  if (prev) return 'last';
  if (next) return 'first';
  return 'single';
}

/**
 * The chat on a claim or advance: the employee and whoever reviews or pays it talk here. It
 * appears once the claim is submitted, and checks for new messages while it is on screen.
 * `path` is /vouchers/:id or /advances/:id.
 */
export function ClaimChat({
  path,
  label = 'claim',
  compact = false,
}: {
  path: string;
  label?: string;
  /** Inside the corner chat panel: no card or heading, and it fills the panel. */
  compact?: boolean;
}) {
  const user = useUser();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [canPost, setCanPost] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The chat key, once this device has opened it. */
  const [key, setKey] = useState<{ id: string; bytes: Uint8Array<ArrayBuffer> } | null>(null);
  /** The chat has a key, but this device has no copy yet. */
  const [locked, setLocked] = useState(false);
  /** Decrypted text by message id; null when it could not be opened. */
  const [texts, setTexts] = useState<Map<number, string | null>>(new Map());
  const lastId = useRef<number | undefined>(undefined);
  const device = useRef<ChatDevice | null>(null);
  const supported = cryptoAvailable();

  const add = useCallback((more: ChatMessage[]) => {
    if (more.length === 0) return;
    setMessages((list) => {
      const seen = new Set(list.map((m) => m.id));
      const next = [...list, ...more.filter((m) => !seen.has(m.id))];
      lastId.current = next[next.length - 1]?.id;
      return next;
    });
  }, []);

  const load = useCallback(async () => {
    const d = device.current ?? (device.current = await chatDevice(user.id));
    const after = lastId.current;
    const query = new URLSearchParams({ device: d.id });
    if (after !== undefined) query.set('after', String(after));
    const t = await apiGet<ChatThread>(`${path}/chat?${query}`);
    setCanPost(t.canPost);
    if (t.messages.length > 0) notificationsChanged();
    add(t.messages);
    setLocked(t.hasKey && !t.key);
    if (t.key) {
      const bytes = await openChatKey(d, t.key);
      const id = t.key.keyId;
      setKey((k) => (k?.id === id ? k : { id, bytes }));
    }
    setLoaded(true);
  }, [path, user.id, add]);

  useEffect(() => {
    if (!supported) return;
    let active = true;
    const tick = () => {
      if (document.visibilityState === 'hidden' || !active) return;
      // A missed check is retried on the next tick.
      load().catch(() => {});
    };
    tick();
    const timer = window.setInterval(tick, CHAT_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [load, supported]);

  // Decrypt messages as they arrive, once the key is open.
  useEffect(() => {
    const todo = messages.filter((m) => m.keyId && !texts.has(m.id) && key?.id === m.keyId);
    if (todo.length === 0 || !key) return;
    let active = true;
    void Promise.all(
      todo.map(async (m) => {
        try {
          return [m.id, await decryptMessage(key.bytes, key.id, m.body)] as const;
        } catch {
          return [m.id, null] as const;
        }
      }),
    ).then((done) => {
      if (active) setTexts((t) => new Map([...t, ...done]));
    });
    return () => {
      active = false;
    };
  }, [messages, key, texts]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy || locked) return;
    setBusy(true);
    setError(null);
    try {
      let k = key;
      if (!k) {
        // The first message starts the chat's key, wrapped for everyone in it.
        const d = device.current ?? (device.current = await chatDevice(user.id));
        await createChatKey(path, d);
        const t = await apiGet<ChatThread>(
          `${path}/chat?device=${d.id}&after=${lastId.current ?? 0}`,
        );
        if (!t.key) throw new Error('no key');
        k = { id: t.key.keyId, bytes: await openChatKey(d, t.key) };
        setKey(k);
      }
      const body = await encryptMessage(k.bytes, k.id, text);
      const sent = await apiPost<ChatMessage>(`${path}/chat`, { keyId: k.id, body });
      setTexts((t) => new Map(t).set(sent.id, text));
      add([sent]);
      setDraft('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the message');
    } finally {
      setBusy(false);
    }
  }

  if (!supported) {
    return (
      <p className={compact ? 'muted chat-dock-note' : 'card wide muted'}>
        <Lock size={14} aria-hidden /> Chat is end-to-end encrypted and needs a secure (https)
        connection. Open the app through its https address to use it.
      </p>
    );
  }
  if (compact && !loaded) return <p className="muted chat-dock-note">Loading…</p>;
  if (!loaded || !canPost) return null;

  return (
    <section className={compact ? 'claim-chat compact' : 'card wide claim-chat'} aria-label="Chat">
      {!compact && (
        <div className="claim-chat-head">
          <h2>
            <MessagesSquare size={18} aria-hidden /> Chat
          </h2>
          <span className="muted small">
            Ask or answer questions about this {label}. Everyone working on it can read along.{' '}
            <span className="claim-chat-e2e">
              <Lock size={12} aria-hidden /> End-to-end encrypted
            </span>
          </span>
        </div>
      )}
      <div className="claim-chat-list">
        <MessageList autoScrollToBottomOnMount autoScrollToBottom scrollBehavior="auto">
          {messages.length === 0 && (
            <MessageList.Content className="claim-chat-empty">
              No messages yet. Start the conversation below.
            </MessageList.Content>
          )}
          {messages.map((m, i) => {
            const mine = m.author.id === user.id;
            const pos = position(messages, i);
            const day = dayFormat.format(new Date(m.createdAt));
            const newDay =
              i === 0 || dayFormat.format(new Date(messages[i - 1]!.createdAt)) !== day;
            return (
              <Fragment key={m.id}>
                {newDay && <MessageSeparator content={day} />}
                <Message
                  model={{
                    type: 'custom',
                    direction: mine ? 'outgoing' : 'incoming',
                    position: pos,
                    sender: m.author.name,
                    sentTime: m.createdAt,
                  }}
                >
                  {!mine && (pos === 'single' || pos === 'first') && (
                    <Message.Header sender={`${m.author.name} · ${ROLE_LABELS[m.authorRole]}`} />
                  )}
                  <Message.CustomContent>
                    <MessageText message={m} text={texts.get(m.id)} />
                  </Message.CustomContent>
                  <Message.Footer sentTime={timeFormat.format(new Date(m.createdAt))} />
                </Message>
              </Fragment>
            );
          })}
        </MessageList>
      </div>
      {locked && (
        <p className="muted small claim-chat-locked" role="status">
          <Lock size={14} aria-hidden /> This device doesn&apos;t have the key to this chat yet. It
          arrives automatically as soon as someone else in the chat has the app open.
        </p>
      )}
      <form className="claim-chat-compose" onSubmit={send} noValidate>
        <textarea
          aria-label="Message"
          placeholder="Write a message…"
          rows={2}
          maxLength={CHAT_MESSAGE_MAX}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || locked || !draft.trim()}
        >
          <Send size={16} aria-hidden /> Send
        </button>
      </form>
      <FormError message={error} />
    </section>
  );
}

/** One message's text: decrypted, still locked, or an old message from before encryption. */
function MessageText({ message, text }: { message: ChatMessage; text: string | null | undefined }) {
  if (!message.keyId) {
    return (
      <span className="claim-chat-text">
        {message.body}
        <span className="claim-chat-plain muted small"> · sent before encryption</span>
      </span>
    );
  }
  if (typeof text === 'string') return <span className="claim-chat-text">{text}</span>;
  return (
    <span className="claim-chat-text muted">
      <Lock size={12} aria-hidden />{' '}
      {text === null ? 'Could not decrypt this message' : 'Encrypted message'}
    </span>
  );
}
