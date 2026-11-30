import { useState } from 'react';
import { useUpdateAvailable } from '../lib/update';

/** A notice, on every screen, that a new version is ready, with a button to load it. */
export function UpdateBanner(props: { current?: string; enabled?: boolean }) {
  const available = useUpdateAvailable(props.current, props.enabled);
  const [hidden, setHidden] = useState(false);
  if (!available || hidden) return null;
  return (
    <div className="update-banner" role="status">
      <span>A new version of TicketManager is available.</span>
      <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
        Reload
      </button>
      <button type="button" className="btn btn-secondary" onClick={() => setHidden(true)}>
        Later
      </button>
    </div>
  );
}
