import { useEffect, useState } from 'react';

/** How often an open screen re-reads its figures while it is on show. */
export const AUTO_REFRESH_MS = 30_000;

/**
 * A number that goes up whenever figures on screen may be out of date: every 30 seconds while
 * the page is visible, and each time the person comes back to it (switching back to the tab,
 * or reopening the installed app, which keeps the page in memory). Put it in an effect's
 * dependencies to load again.
 */
export function useAutoRefresh(intervalMs = AUTO_REFRESH_MS): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => {
      if (document.visibilityState === 'hidden') return;
      setTick((t) => t + 1);
    };
    const timer = setInterval(bump, intervalMs);
    document.addEventListener('visibilitychange', bump);
    window.addEventListener('focus', bump);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', bump);
      window.removeEventListener('focus', bump);
    };
  }, [intervalMs]);
  return tick;
}
