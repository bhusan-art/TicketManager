import { useEffect, useState } from 'react';

/** How often an open app checks the server for a newer build. */
const CHECK_EVERY_MS = 5 * 60 * 1000;

/** The build the server has now, or null when it can't be reached. */
export async function serverBuild(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { build?: unknown };
    return typeof body.build === 'string' ? body.build : null;
  } catch {
    return null;
  }
}

/**
 * Whether the server has a newer build than the one running. Checked when the app opens,
 * when it comes back to the front (an installed app is often resumed, not reopened), when
 * the network returns, and every few minutes while it is open.
 */
export function useUpdateAvailable(
  current: string = __APP_BUILD__,
  enabled = import.meta.env.PROD,
) {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!enabled || available) return;
    let stopped = false;
    const check = async () => {
      if (document.visibilityState === 'hidden') return;
      const build = await serverBuild();
      if (!stopped && build && build !== current) setAvailable(true);
      // Also let the service worker fetch its newest copy.
      void navigator.serviceWorker
        ?.getRegistration()
        .then((reg) => reg?.update())
        .catch(() => {});
    };
    void check();
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', check);
    };
  }, [current, enabled, available]);
  return available;
}
