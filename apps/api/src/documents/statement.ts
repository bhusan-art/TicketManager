import {
  APP_TIME_ZONE,
  APPROVAL_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  formatAmount,
  type ExportFilters,
  type VoucherDetail,
} from '@ticketmanager/shared';
import PDFDocument from 'pdfkit';

// Same look as the voucher and advance PDFs.
const GREEN = '#0B7F5B';
const INK = '#1F2933';
const MUTED = '#6B7280';
const RULE = '#D9DEE3';
const SHADE = '#F3F6F5';

// The built-in PDF fonts have no ₹ glyph.
const rs = (paise: number | null) => (paise === null ? '-' : formatAmount(paise));
const dateFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: APP_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});
/** "2026-11-24" → "24 Nov 2026". */
export const statementDay = (isoDate: string) =>
  dateFormat.format(new Date(`${isoDate.slice(0, 10)}T12:00:00+05:30`));
const stamp = () =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: APP_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date());

/** "24 Nov 2026 to 30 Nov 2026", "From 24 Nov 2026", or "All dates". */
export function statementPeriod(f: Pick<ExportFilters, 'from' | 'to'>): string {
  if (f.from && f.to) return `${statementDay(f.from)} to ${statementDay(f.to)}`;
  if (f.from) return `From ${statementDay(f.from)}`;
  if (f.to) return `Up to ${statementDay(f.to)}`;
  return 'All dates';
}

/** Where a claim stands, in one short phrase. */
function standing(v: VoucherDetail): string {
  if (v.approvalStatus === 'approved' || v.approvalStatus === 'partially_approved') {
    return PAYMENT_STATUS_LABELS[v.paymentStatus];
  }
  return APPROVAL_STATUS_LABELS[v.approvalStatus];
}

export interface StatementOptions {
  /** "Weekly expense statement" or "Expense statement". */
  title: string;
  filters: ExportFilters;
  /** Who downloaded it; printed under "Prepared by". */
  preparedBy: string;
  /** Says the bills are in the ZIP next to it. */
  withProofs: boolean;
}

interface Column {
  label: string;
  width: number;
  align?: 'right';
  value: (v: VoucherDetail, i: number) => string;
}

/**
 * One table listing every claim in an export: who claimed what, for which project, what was
 * approved and paid, with totals and space to sign. A4 landscape so the columns fit.
 */
export function renderStatementPdf(list: VoucherDetail[], o: StatementOptions): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 36,
    bufferPages: true,
    info: { Title: `${o.title}, ${statementPeriod(o.filters)}`, Creator: 'TicketManager' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 24;

  // Header.
  doc.rect(left, 36, width, 4).fill(GREEN);
  doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(16).text('TicketManager', left, 50);
  doc.fillColor(INK).fontSize(13).text(o.title, left, 70);
  doc
    .font('Helvetica-Bold')
    .fontSize(12)
    .text(statementPeriod(o.filters), left, 50, { width, align: 'right' });
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(MUTED)
    .text('By date submitted, Indian time. Amounts in Rs.', left, 68, { width, align: 'right' });

  // Summary.
  const sum = (pick: (v: VoucherDetail) => number | null) =>
    list.reduce((n, v) => n + (pick(v) ?? 0), 0);
  const claimed = sum((v) => v.totalPaise);
  const approved = sum((v) => v.approvedTotalPaise);
  const paid = sum((v) => v.paidPaise);
  const outstanding = sum((v) => v.outstandingPaise);
  const people = new Set(list.map((v) => v.employee.id)).size;
  const bills = list.reduce((n, v) => n + v.lines.reduce((m, l) => m + l.attachments.length, 0), 0);
  const facts: [string, string][] = [
    ['Claims', String(list.length)],
    ['Employees', String(people)],
    ['Claimed', `Rs. ${rs(claimed)}`],
    ['Approved', `Rs. ${rs(approved)}`],
    ['Paid', `Rs. ${rs(paid)}`],
    ['Still to pay', `Rs. ${rs(outstanding)}`],
  ];
  const boxTop = 92;
  doc.rect(left, boxTop, width, 38).fill(SHADE);
  const factW = width / facts.length;
  facts.forEach(([label, value], i) => {
    const x = left + 10 + i * factW;
    doc
      .fillColor(MUTED)
      .font('Helvetica')
      .fontSize(8)
      .text(label, x, boxTop + 8);
    doc
      .fillColor(INK)
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(value, x, boxTop + 19, { width: factW - 16, lineBreak: false });
  });
  doc.y = boxTop + 50;

  // The table.
  const fixed: Column[] = [
    { label: '#', width: 22, value: (_, i) => String(i + 1) },
    { label: 'Voucher', width: 84, value: (v) => v.number ?? '-' },
    {
      label: 'Submitted',
      width: 62,
      value: (v) => (v.submittedAt ? dateFormat.format(new Date(v.submittedAt)) : '-'),
    },
    { label: 'Employee', width: 110, value: (v) => v.employee.name },
    {
      label: 'Project / office',
      width: 110,
      value: (v) => v.project?.name ?? (v.expenseKind === 'office' ? 'Office' : '-'),
    },
    { label: 'Claimed', width: 66, align: 'right', value: (v) => rs(v.totalPaise) },
    { label: 'Approved', width: 66, align: 'right', value: (v) => rs(v.approvedTotalPaise) },
    { label: 'Paid', width: 66, align: 'right', value: (v) => rs(v.paidPaise) },
    { label: 'Status', width: 92, value: standing },
  ];
  const purposeWidth = width - fixed.reduce((n, c) => n + c.width, 0);
  const columns: Column[] = [
    ...fixed.slice(0, 5),
    { label: 'Purpose', width: purposeWidth, value: (v) => v.purpose ?? '-' },
    ...fixed.slice(5),
  ];
  const PAD = 4;
  /** Cuts text to one line of the given width, ending in "...". */
  const clip = (text: string, w: number) => {
    const one = text.replace(/\s+/g, ' ');
    if (doc.widthOfString(one) <= w) return one;
    let cut = one;
    while (cut.length > 1 && doc.widthOfString(`${cut}...`) > w) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}...`;
  };

  const drawHead = () => {
    const y = doc.y;
    doc.rect(left, y, width, 18).fill(GREEN);
    let x = left;
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
    for (const c of columns) {
      doc.text(c.label, x + PAD, y + 5, {
        width: c.width - PAD * 2,
        align: c.align ?? 'left',
        lineBreak: false,
      });
      x += c.width;
    }
    doc.y = y + 18;
  };

  const ROW = 16;
  drawHead();
  list.forEach((v, i) => {
    if (doc.y + ROW > bottom() - 20) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      drawHead();
    }
    const y = doc.y;
    if (i % 2 === 1) doc.rect(left, y, width, ROW).fill(SHADE);
    let x = left;
    doc.fillColor(INK).font('Helvetica').fontSize(8);
    for (const c of columns) {
      doc.text(clip(c.value(v, i), c.width - PAD * 2), x + PAD, y + 4, {
        width: c.width - PAD * 2,
        align: c.align ?? 'left',
        lineBreak: false,
      });
      x += c.width;
    }
    doc.y = y + ROW;
  });

  // Totals row.
  if (doc.y + ROW > bottom()) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
  const ty = doc.y;
  doc
    .moveTo(left, ty)
    .lineTo(left + width, ty)
    .strokeColor(INK)
    .lineWidth(0.8)
    .stroke();
  let tx = left;
  doc.font('Helvetica-Bold').fontSize(8).fillColor(INK);
  for (const c of columns) {
    const text =
      c.label === 'Purpose'
        ? `Total (${list.length} ${list.length === 1 ? 'claim' : 'claims'})`
        : c.label === 'Claimed'
          ? rs(claimed)
          : c.label === 'Approved'
            ? rs(approved)
            : c.label === 'Paid'
              ? rs(paid)
              : '';
    if (text) {
      doc.text(text, tx + PAD, ty + 4, {
        width: c.width - PAD * 2,
        align: c.align ?? 'left',
        lineBreak: false,
      });
    }
    tx += c.width;
  }
  doc.y = ty + ROW + 6;
  doc
    .moveTo(left, doc.y - 6)
    .lineTo(left + width, doc.y - 6)
    .strokeColor(RULE)
    .lineWidth(0.5)
    .stroke();

  if (o.withProofs) {
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(MUTED)
      .text(
        `Each claim's voucher PDF and its ${bills} uploaded ${bills === 1 ? 'bill is' : 'bills are'} in the folder named after the voucher number in this ZIP.`,
        left,
        doc.y,
        { width },
      );
  }

  // Signatures: Accounts prepares and checks the statement; it is approved above them.
  if (doc.y + 60 > bottom()) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
  const sy = Math.max(doc.y + 16, bottom() - 46);
  const labels: [string, string][] = [
    ['Prepared by', o.preparedBy],
    ['Checked by', ''],
    ['Approved by', ''],
  ];
  const boxW = (width - 40) / labels.length;
  labels.forEach(([label, name], i) => {
    const x = left + i * (boxW + 20);
    if (name) {
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor(INK)
        .text(name, x, sy + 14, { width: boxW, lineBreak: false });
    }
    doc
      .moveTo(x, sy + 28)
      .lineTo(x + boxW, sy + 28)
      .strokeColor(MUTED)
      .lineWidth(0.5)
      .stroke();
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(MUTED)
      .text(`${label}: name, signature and date`, x, sy + 32, { width: boxW });
  });

  // Footer on every page.
  const range = doc.bufferedPageRange();
  const note = `Generated ${stamp()} by TicketManager`;
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    const y = doc.page.height - doc.page.margins.bottom - 8;
    // Writing below the bottom margin would start a new page.
    doc.page.margins.bottom = 0;
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(MUTED)
      .text(note, left, y, { width, lineBreak: false })
      .text(`Page ${p - range.start + 1} of ${range.count}`, left, y, {
        width,
        align: 'right',
        lineBreak: false,
      });
  }
  doc.end();
  return done;
}
