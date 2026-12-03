import {
  isPasswordChangeRequired,
  ROLE_LABELS,
  type AuthUser,
  type LoginResponse,
  type Role,
  type SessionResponse,
} from '@ticketmanager/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  apiPost,
  refreshSession,
  setAccessToken,
  setSessionHandler,
  setSignedOutHandler,
} from '../lib/api';

/** `offline`: the server couldn't be reached to restore the sign-in; retried when back online. */
type Status = 'loading' | 'signed-in' | 'signed-out' | 'offline';

interface AuthState {
  status: Status;
  user: AuthUser | null;
  /** `remember` keeps the sign-in for 30 days; otherwise it ends when the browser closes. */
  /**
   * Signs in. When the account still has a temporary password from an admin, nothing is signed
   * in: the answer carries the token for choosing a new password first.
   */
  signIn(
    email: string,
    password: string,
    remember?: boolean,
  ): Promise<{ passwordChangeToken: string } | undefined>;
  signOut(): Promise<void>;
  switchRole(role: Role): Promise<void>;
  /** Re-reads the user after a change (e.g. password set). */
  reload(): Promise<void>;
  /**
   * Set when the account or role changed underneath this tab (a sign-in, sign-out or role switch
   * in another tab of the same browser). The screen then starts again from the dashboard.
   */
  notice: string | null;
  clearNotice(): void;
}

/** Tabs of one browser share one sign-in (the refresh cookie), so they tell each other. */
const CHANNEL = 'ticketmanager-auth';
type AuthMessage = { type: 'changed' | 'signed-out' };

function openChannel(): BroadcastChannel | null {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const restored = useRef(false);
  const current = useRef<AuthUser | null>(null);
  // One channel for this tab: a message posted on it reaches every other tab, never this one.
  const channel = useRef<BroadcastChannel | null>(null);
  const tellOtherTabs = useCallback((message: AuthMessage) => {
    channel.current?.postMessage(message);
  }, []);

  const apply = useCallback((session: SessionResponse | null) => {
    setAccessToken(session?.accessToken ?? null);
    current.current = session?.user ?? null;
    setUser(session?.user ?? null);
    setStatus(session ? 'signed-in' : 'signed-out');
  }, []);

  // A refresh that comes back as another account or role (changed in another tab) replaces
  // what this tab shows. Without this the tab kept one person's name and screens while every
  // request ran as someone else: an employee's tab could show Accounts' "Record payment".
  useEffect(() => {
    setSessionHandler((session) => {
      const was = current.current;
      if (!was) return;
      const next = session.user;
      if (next.id === was.id && next.activeRole === was.activeRole) return;
      apply(session);
      setNotice(
        next.id !== was.id
          ? `You are now signed in as ${next.name}, because that account was signed in on another tab of this browser.`
          : `You are now working as ${ROLE_LABELS[next.activeRole]}, because the role was changed on another tab.`,
      );
    });
    return () => setSessionHandler(() => {});
  }, [apply]);

  // Hear about sign-ins, sign-outs and role switches in other tabs straight away.
  useEffect(() => {
    const opened = openChannel();
    if (!opened) return;
    channel.current = opened;
    opened.onmessage = (e: MessageEvent<AuthMessage>) => {
      if (!current.current) return;
      if (e.data?.type === 'signed-out') apply(null);
      else if (e.data?.type === 'changed') void refreshSession().catch(() => {});
    };
    return () => {
      channel.current = null;
      opened.close();
    };
  }, [apply]);

  useEffect(() => {
    setSignedOutHandler(() => apply(null));
    // Restore the session from the refresh cookie, unless the user signs in first. With no
    // network (the installed app opened offline) that says nothing about being signed out:
    // wait, and try again when the connection is back.
    let settled = false;
    const restore = () =>
      refreshSession().then(
        (session) => {
          if (!settled && !restored.current) apply(session);
        },
        () => {
          if (settled || restored.current) return;
          setStatus('offline');
          window.addEventListener('online', restore, { once: true });
        },
      );
    void restore();
    return () => {
      settled = true;
      window.removeEventListener('online', restore);
    };
  }, [apply]);

  // Refresh a minute before the access token expires.
  useEffect(() => {
    if (status !== 'signed-in') return;
    const timer = setInterval(
      // A failed request (offline) keeps the session; the next tick or request tries again.
      () =>
        refreshSession().then(
          (s) => s ?? apply(null),
          () => {},
        ),
      13 * 60 * 1000,
    );
    return () => clearInterval(timer);
  }, [status, apply]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      user,
      async signIn(email, password, remember = false) {
        const answer = await apiPost<LoginResponse>('/auth/login', {
          email,
          password,
          remember,
        });
        if (isPasswordChangeRequired(answer)) return { passwordChangeToken: answer.token };
        const session = answer;
        restored.current = true;
        apply(session);
        setNotice(null);
        tellOtherTabs({ type: 'changed' });
        return undefined;
      },
      async signOut() {
        try {
          await apiPost('/auth/logout');
        } finally {
          apply(null);
          setNotice(null);
          tellOtherTabs({ type: 'signed-out' });
        }
      },
      async switchRole(role) {
        apply(await apiPost<SessionResponse>('/auth/switch-role', { role }));
        setNotice(null);
        tellOtherTabs({ type: 'changed' });
      },
      async reload() {
        apply(await refreshSession());
      },
      notice,
      clearNotice: () => setNotice(null),
    }),
    [status, user, notice, apply, tellOtherTabs],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** The signed-in user. Only use under a route that requires sign-in. */
export function useUser() {
  const { user } = useAuth();
  if (!user) throw new Error('useUser needs a signed-in user');
  return user;
}
