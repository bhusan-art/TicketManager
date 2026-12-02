import {
  APPROVAL_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  formatAmount,
  recordVoucherView,
  type Signatory,
  type VoucherDetail,
} from '@ticketmanager/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthContext';

/**
 * The claim drawn as the company's paper "Record Voucher", the same layout as the PDF:
 * logo, voucher number and date, the form's dotted lines, the Amount box, and
 * Prepared / Checked / Approved By. It stays paper-white in dark mode, like a printed form.
 */
export function RecordVoucher({ voucher }: { voucher: VoucherDetail }) {
  const rv = recordVoucherView(voucher);
  const { user } = useAuth();
  const split = (paise: number) => {
    const [rupees, ps] = formatAmount(paise).split('.');
    return [rupees ?? '0', ps ?? '00'] as const;
  };
  const [totalRs, totalPs] = split(rv.totalPaise);
  const sig = rv.signatories;

  return (
    <article className="record-voucher" aria-label={`Record Voucher ${rv.number}`}>
      <header className="rv-head">
        <div className="rv-logo-cell">
          <VoucherLogo />
          {user?.activeRole === 'admin' && (
            <Link className="rv-logo-change" to="/admin/settings#voucher-logo">
              Change logo
            </Link>
          )}
        </div>
        <div className="rv-title">
          <h2>RECORD VOUCHER</h2>
          <span>
            {APPROVAL_STATUS_LABELS[voucher.approvalStatus]} ·{' '}
            {PAYMENT_STATUS_LABELS[voucher.paymentStatus]}
          </span>
        </div>
        <dl className="rv-meta">
          <dt>Voucher No:</dt>
          <dd data-testid="rv-number">{rv.number}</dd>
          <dt>Date:</dt>
          <dd>{rv.date}</dd>
        </dl>
      </header>

      <div className="rv-body">
        <div className="rv-fields">
          <div className="rv-row">
            <RvField label="Category:" value={rv.categories} narrow />
            <RvField label="Particulars:" value={rv.particulars} />
          </div>
          <div className="rv-row">
            <RvField label="Cash/Cheque:" value={rv.payment.mode} narrow />
            <RvField label="(Cheque No. with Date & Bank):" value={rv.payment.detail} />
          </div>
          <div className="rv-row">
            <RvField label="To" value={rv.payee} />
          </div>
          <div className="rv-row">
            <RvField label="At:" value={rv.location} narrow />
            <RvField label="Purpose:" value={rv.purpose} />
          </div>
          <div className="rv-row">
            <RvField label="Rupees" value={rv.rupeesWords} />
          </div>
        </div>

        <table className="rv-amount">
          <thead>
            <tr>
              <th colSpan={2}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {rv.amounts.map((a) => {
              const [rs, ps] = split(a.paise);
              return (
                <tr key={a.name}>
                  <td>
                    <span className="rv-cat">{a.name}</span>
                    {rs}
                  </td>
                  <td>{ps}</td>
                </tr>
              );
            })}
            <tr className="rv-spacer">
              <td />
              <td />
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>{totalRs}</td>
              <td>{totalPs}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <footer className="rv-signs">
        <RvSign label="Prepared By" who={sig.prepared} />
        <RvSign label="Checked By" who={sig.checked} />
        <RvSign label="Approved By" who={sig.approved} />
      </footer>
    </article>
  );
}

/**
 * The company logo an admin set in Settings (or the one that came with the app). `version`
 * changes the URL right after an upload, so the new image shows without a reload.
 */
export function VoucherLogo({ version }: { version?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="rv-logo rv-logo-empty">Company logo</span>;
  return (
    <img
      className="rv-logo"
      src={`/api/v1/voucher-logo${version ? `?v=${version}` : ''}`}
      alt="Company logo"
      onError={() => setFailed(true)}
    />
  );
}

function RvField({ label, value, narrow }: { label: string; value: string; narrow?: boolean }) {
  return (
    <div className={narrow ? 'rv-field narrow' : 'rv-field'}>
      <span className="rv-label">{label}</span>
      <span className="rv-value">{value || ' '}</span>
    </div>
  );
}

function RvSign({ label, who }: { label: string; who: Signatory | null }) {
  return (
    <div className="rv-sign">
      <span className="rv-who">{who ? (who.at ? `${who.name}, ${who.at}` : who.name) : ' '}</span>
      <strong>{label}</strong>
    </div>
  );
}
