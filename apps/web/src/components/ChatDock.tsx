import {
  ROLE_LABELS,
  type ChatConversation,
  type ChatInbox,
  type Role,
} from '@ticketmanager/shared';
import { ArrowLeft, ExternalLink, MessageCircle, MessagesSquare, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useUser } from '../auth/AuthContext';
import { apiGet } from '../lib/api';
import { cryptoAvailable, decryptMessage } from '../lib/chatCrypto';
import { chatDevice, openChatKey } from '../lib/chatKeys';
import { ClaimChat } from './ClaimChat';

/** How often the closed button checks for unread chats, in ms. */
export const CHAT_BADGE_POLL_MS = 30_000;

const CHANGED = 'notifications:changed';

/** Where the claim or advance opens for someone working in this role. */
function pageOf(c: ChatConversation, role: Role) {
  if (c.kind === 'advance') return `/advances/${c.id}`;
  if (role === 'manager' || role === 'director') return `/approvals/${c.id}`;
  if (role === 'accounts') return `/verification/${c.id}`;
  return `/expenses/${c.id}`;
}

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return new Intl.DateTimeFormat(
    'en-IN',
    today ? { hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short' },
  ).format(d);
};

/** Opens the last message of each conversation on this device, for the list's previews. */
async function loadConversations(userId: string): Promise<ChatInbox> {
  if (!cryptoAvailable()) return apiGet<ChatInbox>('/chats');
  const device = await chatDevice(userId);
  const inbox = await apiGet<ChatInbox>(`/chats?device=${device.id}`);
  const conversations = await Promise.all(
    inbox.conversations.map(async (c) => {
      const last = c.lastMessage;
      if (!last?.keyId) return c;
      let body = 'Encrypted message';
      if (c.key && c.key.keyId === last.keyId) {
        try {
          body = await decryptMessage(await openChatKey(device, c.key), last.keyId, last.body);
        } catch {
          // Shown as an encrypted message.
        }
      }
      return { ...c, lastMessage: { ...last, body } };
    }),
  );
  return { ...inbox, conversations };
}

const titleOf = (c: ChatConversation) => c.number ?? (c.kind === 'advance' ? 'Advance' : 'Claim');

/**
 * The chat button in the bottom corner of every page. It opens a small panel listing the claims
 * and advances you can chat on; pick one to talk about it without leaving the page you're on.
 * Layout keys it by the active role, so switching role starts it afresh.
 */
export function ChatDock() {
  const user = useUser();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [inbox, setInbox] = useState<ChatConversation[] | null>(null);
  const [current, setCurrent] = useState<ChatConversation | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  const loadBadge = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    apiGet<{ unread: number }>('/chats/unread-count').then(
      (r) => setUnread(r.unread),
      () => {},
    );
  }, []);

  const loadInbox = useCallback(() => {
    loadConversations(user.id).then(
      (r) => {
        setInbox(r.conversations);
        setUnread(r.unread);
      },
      () => setInbox((list) => list ?? []),
    );
  }, [user.id]);

  // The badge: on each page, every 30 seconds, and whenever notifications change.
  useEffect(() => {
    loadBadge();
    const timer = window.setInterval(loadBadge, CHAT_BADGE_POLL_MS);
    window.addEventListener(CHANGED, loadBadge);
    window.addEventListener('focus', loadBadge);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(CHANGED, loadBadge);
      window.removeEventListener('focus', loadBadge);
    };
  }, [loadBadge, pathname]);

  // The list refreshes each time it is shown.
  useEffect(() => {
    if (open && !current) loadInbox();
  }, [open, current, loadInbox]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const path = current && `/${current.kind === 'voucher' ? 'vouchers' : 'advances'}/${current.id}`;

  return (
    <>
      {open && (
        <div className="chat-dock-panel" role="dialog" aria-label="Chats">
          <header className="chat-dock-head">
            {current ? (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Back to all chats"
                  onClick={() => setCurrent(null)}
                >
                  <ArrowLeft size={18} aria-hidden />
                </button>
                <div className="chat-dock-title">
                  <strong>{titleOf(current)}</strong>
                  <span className="muted small">
                    {[current.purpose, current.employee.id !== user.id && current.employee.name]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <Link
                  to={pageOf(current, user.activeRole)}
                  className="icon-btn"
                  aria-label={`Open ${titleOf(current)}`}
                  title="Open the full page"
                  onClick={() => setOpen(false)}
                >
                  <ExternalLink size={17} aria-hidden />
                </Link>
              </>
            ) : (
              <div className="chat-dock-title">
                <strong>
                  <MessagesSquare size={17} aria-hidden /> Chats
                </strong>
                <span className="muted small">
                  Claims and advances · as {ROLE_LABELS[user.activeRole]}
                </span>
              </div>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="Close chats"
              onClick={() => setOpen(false)}
            >
              <X size={18} aria-hidden />
            </button>
          </header>
          {current && path ? (
            <div className="chat-dock-body">
              <ClaimChat
                key={path}
                path={path}
                compact
                label={current.kind === 'voucher' ? 'claim' : 'advance'}
              />
            </div>
          ) : (
            <ConversationList
              list={inbox}
              me={user.id}
              onPick={(c) => {
                setCurrent(c);
                if (c.unread) {
                  setInbox(
                    (l) => l?.map((x) => (x.id === c.id ? { ...x, unread: false } : x)) ?? l,
                  );
                }
              }}
            />
          )}
        </div>
      )}
      <button
        ref={button}
        type="button"
        className={`chat-dock-button${open ? ' open' : ''}`}
        aria-label={unread ? `Chats, ${unread} unread` : 'Chats'}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? <X size={24} aria-hidden /> : <MessageCircle size={24} aria-hidden />}
        {!open && unread > 0 && (
          <span className="chat-dock-badge" aria-hidden>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
    </>
  );
}

function ConversationList({
  list,
  me,
  onPick,
}: {
  list: ChatConversation[] | null;
  me: string;
  onPick: (c: ChatConversation) => void;
}) {
  if (list === null) return <p className="muted chat-dock-note">Loading…</p>;
  if (list.length === 0) {
    return (
      <p className="muted chat-dock-note">
        No conversations yet. Once a claim or advance is submitted, you can chat about it here.
      </p>
    );
  }
  return (
    <ul className="chat-dock-list">
      {list.map((c) => {
        const last = c.lastMessage;
        const who = last && (last.author.id === me ? 'You' : last.author.name.split(' ')[0]);
        return (
          <li key={`${c.kind}-${c.id}`}>
            <button
              type="button"
              className={`chat-dock-item${c.unread ? ' unread' : ''}`}
              onClick={() => onPick(c)}
            >
              <span className={`chat-dock-avatar ${c.kind}`} aria-hidden>
                {c.kind === 'voucher' ? 'EXP' : 'ADV'}
              </span>
              <span className="chat-dock-item-main">
                <span className="chat-dock-item-top">
                  <strong>{titleOf(c)}</strong>
                  <span className="muted small">{when(c.activityAt)}</span>
                </span>
                <span className="chat-dock-item-sub">
                  {[c.employee.id !== me && c.employee.name, c.purpose].filter(Boolean).join(' · ')}
                </span>
                <span className="chat-dock-item-last muted">
                  {last ? `${who}: ${last.body}` : 'No messages yet. Start the chat.'}
                </span>
              </span>
              {c.unread && <span className="chat-dock-dot" aria-label="Unread" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
