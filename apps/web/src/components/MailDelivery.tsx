import type { MailDelivery, TestEmailResult } from '@ticketmanager/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, apiGet, apiPost } from '../lib/api';
import { Field, FormError } from './forms';
import { formatWhen } from './VoucherStatus';

/** Where the worker sends email. `undefined` while loading, null when it hasn't reported. */
export function useMailDelivery() {
  const [delivery, setDelivery] = useState<MailDelivery | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    apiGet<{ delivery: MailDelivery | null }>('/admin/system/email').then(
      (r) => active && setDelivery(r.delivery),
      () => active && setDelivery(null),
    );
    return () => {
      active = false;
    };
  }, []);
  return delivery;
}

const SECURITY_LABELS: Record<MailDelivery['security'], string> = {
  tls: 'TLS',
  starttls: 'STARTTLS',
  none: 'no encryption',
};

/**
 * A warning wherever an admin relies on email, shown only while email is not reaching real
 * inboxes: the test mail catcher is in use, or the mail server refuses the worker.
 */
export function MailDeliveryWarning({
  delivery,
  context = 'invites',
}: {
  delivery: MailDelivery | null | undefined;
  context?: 'invites' | 'general';
}) {
  if (!delivery) return null;
  if (delivery.mode === 'catcher') {
    return (
      <div className="card callout warn" role="status">
        <strong>Emails are not reaching real inboxes yet</strong>
        <span className="small">
          They go to the test mail catcher (Mailpit) on the server, so nobody receives them.
          {context === 'invites'
            ? ' Give people a temporary password instead, or set up a real mailbox.'
            : ' Set up a real mailbox to send them for real.'}{' '}
          <Link to="/admin/settings#email-delivery">Email settings</Link>
        </span>
      </div>
    );
  }
  if (!delivery.connected) {
    return (
      <div className="card callout bad" role="alert">
        <strong>The mail server is refusing email</strong>
        <span className="small">
          {delivery.error ?? 'The worker could not sign in to the mail server.'}{' '}
          <Link to="/admin/settings#email-delivery">Email settings</Link>
        </span>
      </div>
    );
  }
  return null;
}

/** Admin > Settings: where email goes, whether it works, and a test email. */
export function EmailDeliveryCard() {
  const delivery = useMailDelivery();
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function sendTest(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSentTo(null);
    try {
      const r = await apiPost<TestEmailResult>(
        '/admin/system/test-email',
        to.trim() ? { to: to.trim() } : {},
      );
      setSentTo(r.to);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  }

  let status: { label: string; tone: 'up' | 'down' | 'pending' };
  if (delivery === undefined) status = { label: 'Checking…', tone: 'pending' };
  else if (!delivery) status = { label: 'Worker not reporting', tone: 'down' };
  else if (delivery.mode === 'catcher') status = { label: 'Test catcher only', tone: 'pending' };
  else if (delivery.connected) status = { label: 'Working', tone: 'up' };
  else status = { label: 'Failing', tone: 'down' };

  return (
    <form className="card email-delivery" id="email-delivery" onSubmit={sendTest} noValidate>
      <div className="card-head-row">
        <h2>Email delivery</h2>
        <span className={`pill ${status.tone}`}>{status.label}</span>
      </div>
      {delivery?.mode === 'catcher' && (
        <p className="small">
          Emails go to the <strong>test mail catcher (Mailpit)</strong>, not to anyone&rsquo;s
          inbox. To send real email, put a mailbox&rsquo;s SMTP details in the server&rsquo;s{' '}
          <code>.env</code> (<code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_USER</code>,{' '}
          <code>SMTP_PASSWORD</code>, <code>MAIL_FROM</code>) and restart the worker. The guide is
          in <code>docs/EMAIL.md</code>.
        </p>
      )}
      {delivery && (
        <dl className="kv small">
          <dt>Mail server</dt>
          <dd>
            {delivery.host}:{delivery.port} · {SECURITY_LABELS[delivery.security]}
          </dd>
          <dt>Signs in as</dt>
          <dd>{delivery.user ?? 'nobody (no username)'}</dd>
          <dt>Sent from</dt>
          <dd>{delivery.from}</dd>
          <dt>Last checked</dt>
          <dd>{formatWhen(delivery.checkedAt)}</dd>
        </dl>
      )}
      {delivery === null && (
        <p className="small muted">
          The email worker has not reported its mail server. Check that the worker is running
          (Dashboard → System status).
        </p>
      )}
      {delivery && !delivery.connected && delivery.error && (
        <div className="form-error" role="alert">
          {delivery.error}
        </div>
      )}
      <FormError message={error} />
      {sentTo && (
        <div className="notice" role="status">
          Test email queued for {sentTo}.{' '}
          {delivery?.mode === 'catcher'
            ? 'It will only show up in the mail catcher, not in that inbox.'
            : 'It should arrive within a minute; check the spam folder too.'}{' '}
          <Link to="/admin/emails">See the Email log</Link>
        </div>
      )}
      <Field label="Send a test email to" hint="Leave empty to send it to yourself.">
        <input
          type="email"
          value={to}
          placeholder="name@example.com"
          onChange={(e) => setTo(e.target.value)}
        />
      </Field>
      <div className="actions">
        <button type="submit" className="btn btn-secondary" disabled={busy}>
          {busy ? 'Sending…' : 'Send test email'}
        </button>
      </div>
    </form>
  );
}
