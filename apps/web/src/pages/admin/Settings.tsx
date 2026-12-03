import {
  formatRupees,
  paiseToInput,
  parseRupees,
  type AdvanceSettings,
  type NotificationSettings,
  type VoucherLogoInfo,
} from '@ticketmanager/shared';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Field, FormError } from '../../components/forms';
import { EmailDeliveryCard } from '../../components/MailDelivery';
import { VoucherLogo } from '../../components/voucher/RecordVoucher';
import { ApiError, api, apiGet } from '../../lib/api';

/** Company policies: the advance limit, email delivery, workflow emails and the follow-up cooldown. */
export function Settings() {
  const [current, setCurrent] = useState<AdvanceSettings | null>(null);
  const [limit, setLimit] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<AdvanceSettings>('/advances/settings').then(
      (s) => {
        setCurrent(s);
        setLimit(s.maxAdvancePaise === null ? '' : paiseToInput(s.maxAdvancePaise));
      },
      (e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load settings'),
    );
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldError(undefined);
    setNotice(null);
    const paise = limit.trim() === '' ? null : parseRupees(limit);
    if (limit.trim() !== '' && (paise === null || paise <= 0)) {
      setFieldError('Enter an amount like 50000, or leave it empty for no limit');
      return;
    }
    setBusy(true);
    try {
      const saved = await api<AdvanceSettings>('PUT', '/admin/settings/advances', {
        maxAdvancePaise: paise,
      });
      setCurrent(saved);
      setNotice(
        saved.maxAdvancePaise === null
          ? 'Saved. There is no limit on advances.'
          : `Saved. Advances are limited to ${formatRupees(saved.maxAdvancePaise)}.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">Company-wide policies.</p>
        </div>
      </div>
      <div className="card-grid">
        <form className="card form-grid" onSubmit={save} noValidate>
          <h2>Advances</h2>
          {notice && (
            <div className="notice" role="status">
              {notice}
            </div>
          )}
          <FormError message={error} />
          <Field
            label="Largest advance (₹)"
            error={fieldError}
            hint="Leave empty for no limit. Each person can have one active advance, settled within 30 days of the expected expense date."
          >
            <input
              inputMode="decimal"
              value={limit}
              disabled={!current}
              onChange={(e) => setLimit(e.target.value)}
            />
          </Field>
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={busy || !current}>
              Save
            </button>
          </div>
        </form>
        <EmailDeliveryCard />
        <VoucherLogoForm />
        <NotificationSettingsForm />
      </div>
    </section>
  );
}

function NotificationSettingsForm() {
  const [current, setCurrent] = useState<NotificationSettings | null>(null);
  const [emailEnabled, setEmailEnabled] = useState(true);
  const [hours, setHours] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<NotificationSettings>('/notifications/settings').then(
      (s) => {
        setCurrent(s);
        setEmailEnabled(s.emailEnabled);
        setHours(String(s.followUpCooldownHours));
      },
      (e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load settings'),
    );
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldError(undefined);
    setNotice(null);
    const cooldown = Number(hours);
    if (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 720) {
      setFieldError('Enter whole hours from 1 to 720');
      return;
    }
    setBusy(true);
    try {
      const saved = await api<NotificationSettings>('PUT', '/admin/settings/notifications', {
        emailEnabled,
        followUpCooldownHours: cooldown,
      });
      setCurrent(saved);
      setNotice(
        `Saved. Workflow emails are ${saved.emailEnabled ? 'on' : 'off'}; reminders can be sent every ${saved.followUpCooldownHours} hours.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card form-grid" onSubmit={save} noValidate>
      <h2>Notifications</h2>
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <FormError message={error} />
      <label className="check full">
        <input
          type="checkbox"
          checked={emailEnabled}
          disabled={!current}
          onChange={(e) => setEmailEnabled(e.target.checked)}
        />
        Email people about workflow steps
      </label>
      <p className="muted small full">
        In-app notifications are always on. Invitations and password resets are always emailed.
      </p>
      <Field
        label="Hours between follow-up reminders"
        error={fieldError}
        hint="How long an employee waits before reminding whoever holds their claim or advance, counted from when it reached them or from the last reminder."
      >
        <input
          inputMode="numeric"
          value={hours}
          disabled={!current}
          onChange={(e) => setHours(e.target.value)}
        />
      </Field>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy || !current}>
          Save
        </button>
      </div>
    </form>
  );
}

/** The logo printed on every Record Voucher, on screen and in the PDF. */
function VoucherLogoForm() {
  const [logo, setLogo] = useState<VoucherLogoInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Opened from a voucher's "Change logo" link: bring this card into view.
  useEffect(() => {
    if (logo && window.location.hash === '#voucher-logo') {
      document.getElementById('voucher-logo')?.scrollIntoView?.({ block: 'center' });
    }
  }, [logo]);

  useEffect(() => {
    apiGet<VoucherLogoInfo>('/voucher-logo/info').then(setLogo, (e: unknown) =>
      setError(e instanceof ApiError ? e.message : 'Could not load the logo'),
    );
  }, []);

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      // Sent as it is (not shrunk like bill photos) so a transparent PNG stays transparent.
      const form = new FormData();
      form.append('file', file);
      setLogo(await api<VoucherLogoInfo>('PUT', '/admin/settings/voucher-logo', form));
      setNotice('Saved. Every Record Voucher and voucher PDF now shows this logo.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload the logo');
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      setLogo(await api<VoucherLogoInfo>('DELETE', '/admin/settings/voucher-logo'));
      setNotice('Back to the logo that came with the app.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reset the logo');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card form-grid" id="voucher-logo">
      <h2>Record Voucher logo</h2>
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <FormError message={error} />
      <div className="logo-setting full">
        <div className="logo-preview" aria-label="Current logo">
          {logo && <VoucherLogo key={logo.version ?? 'none'} version={logo.version} />}
        </div>
        <div>
          <p className="muted small">
            Printed in the top-left corner of every Record Voucher, on screen and in the PDF. PNG or
            JPG, up to 2 MB. A wide logo on a white or transparent background works best.
          </p>
          <div className="actions">
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg"
              hidden
              aria-label="Logo file"
              onChange={(e) => void upload(e)}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              {logo?.custom ? 'Change logo' : 'Upload logo'}
            </button>
            {logo?.custom && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void reset()}
              >
                Use the original logo
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
