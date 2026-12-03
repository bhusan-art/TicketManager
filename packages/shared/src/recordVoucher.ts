import { rupeesInWords } from './money.js';
import { PAYMENT_MODE_LABELS } from './payments.js';
import { APP_TIME_ZONE, type VoucherDetail } from './vouchers.js';

/**
 * What the company's paper "Record Voucher" shows for a claim. The PDF and the claim's screen
 * both draw from this, so the two always agree.
 */

const dateFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: APP_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});
/** A timestamp as just its Indian date, "18 Nov 2026". */
const dateOf = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : '');
/** "2026-11-18" → "18 Nov 2026" without time-zone shifts. */
const day = (iso: string | null) =>
  iso ? dateFormat.format(new Date(`${iso}T12:00:00+05:30`)) : '-';

/**
 * "Cash/Cheque" and "Cheque No. with Date & Bank": from the latest payment that wasn't reversed,
 * e.g. { mode: "Cheque", detail: "No. 104233, 28 Nov 2026, HDFC Bank" }. Before any payment,
 * the mode the employee asked for and no detail. The payment's free-text note is not printed.
 */
export function paymentText(v: VoucherDetail): { mode: string; detail: string } {
  const paid = v.payments.filter((p) => !p.reversedAt);
  const last = paid[paid.length - 1];
  if (!last) {
    return {
      mode: v.preferredPaymentMode ? PAYMENT_MODE_LABELS[v.preferredPaymentMode] : '',
      detail: '',
    };
  }
  const parts = [
    last.reference ? (last.mode === 'cheque' ? `No. ${last.reference}` : last.reference) : '',
    day(last.paidOn),
    last.bank ?? '',
  ].filter(Boolean);
  const mode =
    paid.length > 1
      ? `${PAYMENT_MODE_LABELS[last.mode]} (${paid.length} instalments)`
      : PAYMENT_MODE_LABELS[last.mode];
  return { mode, detail: parts.join(', ') };
}

export interface Signatory {
  name: string;
  at: string;
}

/**
 * The voucher's signatures. Prepared By is always the employee whose claim it is (even when
 * Accounts typed in a paper claim). Checked By and Approved By are Accounts: Checked By is the
 * Accounts user who approved the claim, Approved By the Director where one approved (an Accounts
 * user's own claim), otherwise the Accounts user who recorded the payment.
 */
export function signatories(v: VoucherDetail): {
  prepared: Signatory;
  checked: Signatory | null;
  approved: Signatory | null;
} {
  const approvals = v.events.filter((e) => e.type === 'approved' && e.actor);
  const checkedEvent = [...approvals].reverse().find((e) => e.actorRole === 'accounts');
  const directorEvent = [...approvals].reverse().find((e) => e.actorRole === 'director');
  const isApproved = v.approvalStatus === 'approved' || v.approvalStatus === 'partially_approved';
  const paid = v.payments.filter((p) => !p.reversedAt && p.recordedBy);
  const payment = paid[paid.length - 1];
  const approved: Signatory | null = !isApproved
    ? null
    : directorEvent
      ? { name: directorEvent.actor!.name, at: dateOf(directorEvent.at) }
      : payment
        ? { name: payment.recordedBy!.name, at: day(payment.paidOn) }
        : null;
  return {
    prepared: { name: v.employee.name, at: dateOf(v.submittedAt ?? v.createdAt) },
    checked: checkedEvent ? { name: checkedEvent.actor!.name, at: dateOf(checkedEvent.at) } : null,
    approved,
  };
}

export interface RecordVoucherView {
  /** EXP-2026-00042. Every claim has one from the moment it is first saved. */
  number: string;
  /** The submission date, or the date the draft was created. */
  date: string;
  /** Amounts by category, in the order they first appear. Approved amounts once approved. */
  amounts: { name: string; paise: number }[];
  totalPaise: number;
  /** "Nine Hundred and Fifty Paise Only", without the leading "Rupees". */
  rupeesWords: string;
  categories: string;
  particulars: string;
  payment: { mode: string; detail: string };
  payee: string;
  location: string;
  purpose: string;
  signatories: ReturnType<typeof signatories>;
}

export function recordVoucherView(v: VoucherDetail): RecordVoucherView {
  const isApproved = v.approvedTotalPaise !== null && !v.approvalStatus.endsWith('_rejected');
  const lineAmount = (l: VoucherDetail['lines'][number]) =>
    isApproved && l.approvedPaise !== null ? l.approvedPaise : l.amountPaise;
  const total = isApproved ? v.approvedTotalPaise! : v.totalPaise;

  const byCategory = new Map<string, number>();
  for (const l of v.lines) {
    const name = l.category?.name ?? 'Other';
    byCategory.set(name, (byCategory.get(name) ?? 0) + lineAmount(l));
  }
  const amounts = [...byCategory.entries()].map(([name, paise]) => ({ name, paise }));

  return {
    number: v.number ?? 'DRAFT',
    date: dateOf(v.submittedAt ?? v.createdAt),
    amounts,
    totalPaise: total,
    rupeesWords: rupeesInWords(total).replace(/^Rupees\s+/, ''),
    categories: amounts.map((a) => a.name).join(', '),
    particulars:
      v.particulars ||
      [v.project?.name ?? '', ...v.lines.map((l) => l.description ?? '')]
        .filter(Boolean)
        .join('; '),
    payment: paymentText(v),
    payee: v.employee.employeeCode
      ? `${v.employee.name} (${v.employee.employeeCode})`
      : v.employee.name,
    location: v.location ?? '',
    purpose: v.purpose ?? '',
    signatories: signatories(v),
  };
}
