import {
  APP_TIME_ZONE,
  APPROVAL_STATUS_LABELS,
  EXPENSE_KIND_LABELS,
  PAYMENT_MODE_LABELS,
  PAYMENT_STATUS_LABELS,
  formatAmount,
  rupeesInWords,
  type VoucherDetail,
} from '@ticketmanager/shared';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const GREEN = '#0B7F5B';
const INK = '#1F2933';
const MUTED = '#6B7280';
const RULE = '#D9DEE3';
const SHADE = '#F3F6F5';

// The built-in PDF fonts have no ₹ glyph, so amounts read "Rs. 1,234.50".
const rs = (paise: number) => `Rs. ${formatAmount(paise)}`;

const dateFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: APP_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});
const dateTimeFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: APP_TIME_ZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
/** "2026-11-18" → "18 Nov 2026" without time-zone shifts. */
const day = (iso: string | null) =>
  iso ? dateFormat.format(new Date(`${iso}T12:00:00+05:30`)) : '-';
const when = (iso: string | null) => (iso ? dateTimeFormat.format(new Date(iso)) : '-');
/** A timestamp as just its Indian date, "18 Nov 2026". */
const dateOf = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : '');

/**
 * The company logo printed in the voucher's top-left corner. Drop a PNG or JPEG at
 * apps/api/assets/voucher-logo.png (or .jpg) and it is used; without one the corner shows an
 * empty logo box.
 */
const ASSETS = fileURLToPath(new URL('../../assets/', import.meta.url));
export function voucherLogoPath(): string | null {
  for (const name of ['voucher-logo.png', 'voucher-logo.jpg', 'voucher-logo.jpeg']) {
    if (existsSync(ASSETS + name)) return ASSETS + name;
  }
  return null;
}

type Doc = InstanceType<typeof PDFDocument>;

/** Splits text into at most `widths.length` lines, each fitting its width, ellipsis on the last. */
function fitLines(doc: Doc, text: string, widths: number[]): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const w of widths) {
    let line = '';
    while (words.length && doc.widthOfString(line ? `${line} ${words[0]}` : words[0]!) <= w) {
      line = line ? `${line} ${words.shift()}` : words.shift()!;
    }
    if (!line && words.length) line = words.shift()!; // one word longer than the line
    out.push(line);
  }
  if (words.length && out.length) {
    // Make room for the ellipsis on the last line.
    const last = out.length - 1;
    let line = out[last]!.replace(/[,;:]$/, '');
    while (line.includes(' ') && doc.widthOfString(`${line} …`) > widths[last]!) {
      line = line.slice(0, line.lastIndexOf(' ')).replace(/[,;:]$/, '');
    }
    out[last] = `${line} …`;
  }
  return out.filter((l, i) => l || i === 0);
}

/** "Cheque · No. 104233 · 28 Nov 2026", from the latest payment that wasn't reversed. */
export function paymentText(v: VoucherDetail): { mode: string; detail: string } {
  const paid = v.payments.filter((p) => !p.reversedAt);
  const last = paid[paid.length - 1];
  if (!last) return { mode: '', detail: '' };
  const parts = [
    last.reference ? (last.mode === 'cheque' ? `No. ${last.reference}` : last.reference) : '',
    day(last.paidOn),
    last.note ?? '',
  ].filter(Boolean);
  const mode =
    paid.length > 1
      ? `${PAYMENT_MODE_LABELS[last.mode]} (${paid.length} instalments)`
      : PAYMENT_MODE_LABELS[last.mode];
  return { mode, detail: parts.join(', ') };
}

/** Who checked (the manager) and who approved (Accounts or the Director), from the timeline. */
export function signatories(v: VoucherDetail) {
  const approvals = v.events.filter((e) => e.type === 'approved' && e.actor);
  const checked = [...approvals].reverse().find((e) => e.actorRole === 'manager');
  const approvedEvent = [...approvals]
    .reverse()
    .find((e) => e.actorRole === 'accounts' || e.actorRole === 'director');
  const isApproved = v.approvalStatus === 'approved' || v.approvalStatus === 'partially_approved';
  return {
    prepared: v.enteredBy
      ? { name: v.enteredBy.name, at: dateOf(v.submittedAt ?? v.createdAt) }
      : { name: v.employee.name, at: dateOf(v.submittedAt) },
    checked: checked ? { name: checked.actor!.name, at: dateOf(checked.at) } : null,
    approved:
      isApproved && approvedEvent
        ? { name: approvedEvent.actor!.name, at: dateOf(approvedEvent.at) }
        : null,
  };
}

/**
 * The company's paper "Record Voucher", filled from the claim: logo, voucher number and date,
 * Category / Particulars, Cash/Cheque, To, At / Purpose, Rupees in words, the Amount box, and
 * Prepared / Checked / Approved By. Drawn in the top half of the first page; returns its bottom.
 */
function drawRecordVoucher(doc: Doc, v: VoucherDetail, left: number, top: number, width: number) {
  const H = 330;
  const isApproved = v.approvedTotalPaise !== null && !v.approvalStatus.endsWith('_rejected');
  const lineAmount = (l: VoucherDetail['lines'][number]) =>
    isApproved && l.approvedPaise !== null ? l.approvedPaise : l.amountPaise;
  const total = isApproved ? v.approvedTotalPaise! : v.totalPaise;

  doc.lineWidth(1).strokeColor(INK).rect(left, top, width, H).stroke();

  // Header: logo, title, voucher number and date.
  const rightX = left + width - 165;
  const logo = voucherLogoPath();
  if (logo) {
    doc.image(logo, left + 14, top + 12, { fit: [120, 44], valign: 'center' });
  } else {
    doc
      .save()
      .dash(3, { space: 3 })
      .lineWidth(0.6)
      .strokeColor(MUTED)
      .rect(left + 14, top + 12, 120, 44)
      .stroke()
      .undash()
      .restore();
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(MUTED)
      .text('Company logo', left + 14, top + 31, { width: 120, align: 'center' });
  }
  doc.font('Times-Bold').fontSize(18).fillColor(INK);
  const title = 'RECORD VOUCHER';
  const titleW = doc.widthOfString(title);
  const titleX = (left + 134 + rightX - titleW) / 2;
  doc.text(title, titleX, top + 18, { lineBreak: false });
  doc
    .lineWidth(1)
    .moveTo(titleX, top + 39)
    .lineTo(titleX + titleW, top + 39)
    .stroke();
  doc
    .font('Helvetica')
    .fontSize(7.5)
    .fillColor(MUTED)
    .text(
      `${APPROVAL_STATUS_LABELS[v.approvalStatus]} · ${PAYMENT_STATUS_LABELS[v.paymentStatus]}`,
      titleX,
      top + 45,
      { width: titleW, align: 'center' },
    );

  const headerField = (label: string, value: string, y: number) => {
    doc.font('Times-Bold').fontSize(10).fillColor(INK).text(label, rightX, y, { lineBreak: false });
    const lx = rightX + 62;
    doc
      .lineWidth(0.6)
      .moveTo(lx, y + 11)
      .lineTo(left + width - 14, y + 11)
      .stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(value, lx + 2, y + 1, {
        width: left + width - 16 - lx,
        lineBreak: false,
        ellipsis: true,
      });
  };
  headerField('Voucher No:', v.number ?? 'DRAFT', top + 16);
  headerField('Date:', dateOf(v.submittedAt), top + 36);

  // Body frame and the signature strip under it.
  const bodyTop = top + 66;
  const sigTop = top + H - 56;
  doc
    .lineWidth(0.8)
    .moveTo(left, bodyTop)
    .lineTo(left + width, bodyTop)
    .stroke();
  doc
    .moveTo(left, sigTop)
    .lineTo(left + width, sigTop)
    .stroke();

  // Amount box on the right: header, Rs. | Ps. columns, a row per category, then the total.
  const boxW = 118;
  const boxX = left + width - 14 - boxW;
  const boxTop = bodyTop + 12;
  const boxBottom = sigTop - 12;
  const psW = 30;
  const totalH = 20;
  doc
    .lineWidth(0.8)
    .rect(boxX, boxTop, boxW, boxBottom - boxTop)
    .stroke();
  doc
    .moveTo(boxX, boxTop + 18)
    .lineTo(boxX + boxW, boxTop + 18)
    .stroke();
  doc
    .moveTo(boxX, boxBottom - totalH)
    .lineTo(boxX + boxW, boxBottom - totalH)
    .stroke();
  doc
    .moveTo(boxX + boxW - psW, boxTop + 18)
    .lineTo(boxX + boxW - psW, boxBottom)
    .stroke();
  doc
    .font('Times-Bold')
    .fontSize(10)
    .fillColor(INK)
    .text('Amount', boxX, boxTop + 5, { width: boxW, align: 'center' });
  const split = (paise: number) => {
    const [rupees, ps] = formatAmount(paise).split('.');
    return [rupees ?? '0', ps ?? '00'] as const;
  };
  const amountRow = (paise: number, y: number, bold: boolean) => {
    const [rupees, ps] = split(paise);
    doc
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(bold ? 10 : 8.5)
      .fillColor(INK);
    doc.text(rupees, boxX + 4, y, { width: boxW - psW - 8, align: 'right', lineBreak: false });
    doc.text(ps, boxX + boxW - psW, y, { width: psW, align: 'center', lineBreak: false });
  };
  const byCategory = new Map<string, number>();
  for (const l of v.lines) {
    const name = l.category?.name ?? 'Other';
    byCategory.set(name, (byCategory.get(name) ?? 0) + lineAmount(l));
  }
  const cats = [...byCategory.entries()];
  const maxRows = Math.floor((boxBottom - totalH - boxTop - 24) / 22);
  if (cats.length > 1) {
    const shown = cats.length > maxRows ? cats.slice(0, maxRows - 1) : cats;
    shown.forEach(([name, paise], i) => {
      const y = boxTop + 24 + i * 22;
      doc
        .font('Helvetica')
        .fontSize(6.5)
        .fillColor(MUTED)
        .text(name, boxX + 4, y, { width: boxW - psW - 8, lineBreak: false, ellipsis: true });
      amountRow(paise, y + 8, false);
    });
    if (shown.length < cats.length) {
      const rest = cats.slice(shown.length).reduce((s, [, p]) => s + p, 0);
      const y = boxTop + 24 + shown.length * 22;
      doc
        .font('Helvetica')
        .fontSize(6.5)
        .fillColor(MUTED)
        .text('Others', boxX + 4, y);
      amountRow(rest, y + 8, false);
    }
  }
  amountRow(total, boxBottom - totalH + 5, true);

  // The lines of the form.
  const x0 = left + 14;
  const x1 = boxX - 14;
  const field = (label: string, value: string, x: number, y: number, end: number) => {
    doc.font('Times-Roman').fontSize(10).fillColor(INK);
    const lw = doc.widthOfString(label) + 4;
    doc.text(label, x, y, { lineBreak: false });
    doc
      .save()
      .dash(1, { space: 2 })
      .lineWidth(0.6)
      .strokeColor(MUTED)
      .moveTo(x + lw, y + 10)
      .lineTo(end, y + 10)
      .stroke()
      .undash()
      .restore();
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor(INK)
      .text(fitLines(doc, value, [Math.max(10, end - x - lw - 4)])[0] ?? '', x + lw + 2, y, {
        width: Math.max(10, end - x - lw - 4),
        lineBreak: false,
        ellipsis: true,
      });
  };
  const rowGap = (sigTop - bodyTop - 24) / 8;
  const row = (i: number) => bodyTop + 16 + i * rowGap;
  const mid = x0 + (x1 - x0) * 0.36;
  const midPay = x0 + (x1 - x0) * 0.3;

  /** A field whose value carries on along a full-width dotted line under it. */
  const wrapped = (label: string, value: string, x: number, y: number, contY: number) => {
    doc.font('Times-Roman').fontSize(10);
    const labelW = doc.widthOfString(label) + 4;
    doc.font('Helvetica-Bold').fontSize(9);
    const [first, rest] = fitLines(doc, value, [x1 - x - labelW - 6, x1 - x0 - 6]);
    field(label, first ?? '', x, y, x1);
    field('', rest ?? '', x0, contY, x1);
  };

  const categories = cats.map(([name]) => name).join(', ');
  const particulars = [
    v.project ? `${v.project.name}` : '',
    ...v.lines.map((l) => l.description ?? '').filter(Boolean),
  ]
    .filter(Boolean)
    .join('; ');
  const pay = paymentText(v);
  const payee = v.employee.employeeCode
    ? `${v.employee.name} (${v.employee.employeeCode})`
    : v.employee.name;

  field('Category:', categories, x0, row(0), mid - 6);
  wrapped('Particulars:', particulars, mid, row(0), row(1));
  field('Cash/Cheque:', pay.mode, x0, row(2), midPay - 6);
  wrapped('(Cheque No. with Date & Bank):', pay.detail, midPay, row(2), row(3));
  field('To', payee, x0, row(4), x1);
  field('At:', v.location ?? '', x0, row(5), mid - 6);
  field('Purpose:', v.purpose ?? '', mid, row(5), x1);
  // Rupees, in words, over two lines.
  wrapped('Rupees', rupeesInWords(total).replace(/^Rupees\s+/, ''), x0, row(6), row(7));

  // Prepared / Checked / Approved By, with who did it and when.
  const sig = signatories(v);
  const sigW = (width - 28) / 3;
  const people = [
    ['Prepared By', sig.prepared],
    ['Checked By', sig.checked],
    ['Approved By', sig.approved],
  ] as const;
  people.forEach(([label, who], i) => {
    const align = i === 0 ? 'left' : i === 1 ? 'center' : 'right';
    const x = left + 14 + i * sigW;
    if (who) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(INK)
        .text(who.at ? `${who.name}, ${who.at}` : who.name, x, sigTop + 14, {
          width: sigW,
          align,
          lineBreak: false,
          ellipsis: true,
        });
    }
    doc
      .font('Times-Bold')
      .fontSize(10.5)
      .fillColor(INK)
      .text(label, x, sigTop + 34, { width: sigW, align });
  });

  return top + H;
}

/** The printable voucher: header, claimant, lines, GST summary, proofs and signature boxes. */
export function renderVoucherPdf(v: VoucherDetail): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    bufferPages: true,
    info: {
      Title: `Expense voucher ${v.number ?? '(draft)'}`,
      Author: v.employee.name,
      Creator: 'TicketManager',
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 30;
  const ensure = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };

  // ---- The paper Record Voucher, then the claim's details under it ----
  const voucherBottom = drawRecordVoucher(doc, v, left, 40, width);
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor(GREEN)
    .text('Claim details', left, voucherBottom + 18);
  doc.y = voucherBottom + 36;

  // ---- Claimant ----
  const facts: [string, string][] = [
    ['Employee', v.employee.name],
    ['Employee code', v.employee.employeeCode ?? '-'],
    ['Designation', v.employee.designation ?? '-'],
    ['Department', v.department?.name ?? '-'],
    ['Reporting manager', v.manager?.name ?? '-'],
    ['Submitted', when(v.submittedAt)],
    ['Expense type', v.expenseKind ? EXPENSE_KIND_LABELS[v.expenseKind] : '-'],
    ['Project', v.project?.name ?? '-'],
    ['Location', v.location ?? '-'],
  ];
  const col = width / 2;
  const top = doc.y;
  doc.fillColor(INK);
  const boxHeight = Math.ceil(facts.length / 2) * 20 + 10;
  doc.rect(left, top, width, boxHeight).fill(SHADE);
  facts.forEach(([label, value], i) => {
    const x = left + 10 + (i % 2) * col;
    const y = top + 8 + Math.floor(i / 2) * 20;
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(label, x, y);
    doc
      .fillColor(INK)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(value, x, y + 9, { width: col - 20, lineBreak: false, ellipsis: true });
  });
  doc.y = top + boxHeight + 10;
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('Purpose', left);
  doc
    .fillColor(INK)
    .font('Helvetica')
    .fontSize(10)
    .text(v.purpose ?? '-', left, doc.y + 2, { width });
  doc.moveDown(0.8);

  // ---- Lines ----
  const cols = [
    { title: '#', w: 22, align: 'left' as const },
    { title: 'Date', w: 66, align: 'left' as const },
    { title: 'Category', w: 90, align: 'left' as const },
    { title: 'Description', w: 0, align: 'left' as const },
    { title: 'GST', w: 92, align: 'left' as const },
    { title: 'Amount', w: 78, align: 'right' as const },
  ];
  cols[3]!.w = width - cols.reduce((s, c) => s + c.w, 0);
  const pad = 4;

  const header = () => {
    const y = doc.y;
    doc.rect(left, y, width, 18).fill(GREEN);
    let x = left;
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
    for (const c of cols) {
      doc.text(c.title, x + pad, y + 5, { width: c.w - pad * 2, align: c.align });
      x += c.w;
    }
    doc.y = y + 18;
  };
  ensure(40);
  header();

  v.lines.forEach((line, i) => {
    const description = [
      line.description ?? '-',
      line.vendorName ? `Vendor: ${line.vendorName}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const gst = line.isGst
      ? [
          line.gstin ?? '',
          line.invoiceNumber ? `Inv ${line.invoiceNumber}` : '',
          line.igstPaise
            ? `IGST ${formatAmount(line.igstPaise)}`
            : `CGST ${formatAmount(line.cgstPaise)} / SGST ${formatAmount(line.sgstPaise)}`,
        ]
          .filter(Boolean)
          .join('\n')
      : 'Non-GST';
    const cells = [
      String(i + 1),
      day(line.expenseDate),
      line.category?.name ?? '-',
      description,
      gst,
      formatAmount(line.amountPaise),
    ];
    doc.font('Helvetica').fontSize(8);
    const height =
      Math.max(
        ...cells.map((text, c) => doc.heightOfString(text, { width: cols[c]!.w - pad * 2 })),
      ) +
      pad * 2;
    if (doc.y + height > bottom()) {
      doc.addPage();
      header();
    }
    const y = doc.y;
    if (i % 2 === 1) doc.rect(left, y, width, height).fill(SHADE);
    let x = left;
    doc.fillColor(INK);
    cells.forEach((text, c) => {
      doc.text(text, x + pad, y + pad, { width: cols[c]!.w - pad * 2, align: cols[c]!.align });
      x += cols[c]!.w;
    });
    doc.y = y + height;
    doc
      .moveTo(left, doc.y)
      .lineTo(left + width, doc.y)
      .strokeColor(RULE)
      .lineWidth(0.5)
      .stroke();
  });

  // ---- Totals ----
  ensure(60);
  doc.moveDown(0.5);
  const totalsY = doc.y;
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor(INK)
    .text(`Total claimed: ${rs(v.totalPaise)}`, left, totalsY, { width, align: 'right' });
  doc
    .font('Helvetica-Oblique')
    .fontSize(8)
    .fillColor(MUTED)
    .text(rupeesInWords(v.totalPaise), left, doc.y + 2, { width, align: 'right' });
  if (v.approvedTotalPaise !== null) {
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor(GREEN)
      .text(`Approved: ${rs(v.approvedTotalPaise)}`, left, doc.y + 4, { width, align: 'right' });
  }
  doc.moveDown(1);

  const reduced = v.lines
    .map((l, i) => ({ n: i + 1, l }))
    .filter(({ l }) => l.approvedPaise !== null && l.approvedPaise < l.amountPaise);
  if (reduced.length) {
    ensure(40);
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor(INK)
      .text('Approved for less than claimed', left);
    doc.font('Helvetica').fontSize(8);
    for (const { n, l } of reduced) {
      doc.text(
        `Line ${n}: ${rs(l.approvedPaise!)} of ${rs(l.amountPaise)}${l.reviewNote ? ` (${l.reviewNote})` : ''}`,
        left,
        doc.y + 2,
        { width },
      );
    }
    doc.moveDown(0.8);
  }

  const gstLines = v.lines.filter((l) => l.isGst);
  if (gstLines.length) {
    const sum = (k: 'cgstPaise' | 'sgstPaise' | 'igstPaise') =>
      gstLines.reduce((s, l) => s + l[k], 0);
    const tax = sum('cgstPaise') + sum('sgstPaise') + sum('igstPaise');
    const gross = gstLines.reduce((s, l) => s + l.amountPaise, 0);
    ensure(50);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('GST summary', left);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(INK)
      .text(
        `Taxable value ${rs(gross - tax)}   CGST ${rs(sum('cgstPaise'))}   SGST ${rs(sum('sgstPaise'))}   IGST ${rs(sum('igstPaise'))}   Total GST ${rs(tax)}`,
        left,
        doc.y + 2,
        { width },
      );
    doc.moveDown(0.8);
  }

  const missing = v.lines
    .map((l, i) => ({ n: i + 1, reason: l.missingProofReason, files: l.attachments.length }))
    .filter((l) => l.files === 0 && l.reason);
  if (missing.length) {
    ensure(40);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('Lines without a bill', left);
    doc.font('Helvetica').fontSize(8);
    for (const m of missing) doc.text(`Line ${m.n}: ${m.reason}`, left, doc.y + 2, { width });
    doc.moveDown(0.8);
  }

  const proofs = v.lines.flatMap((l, i) =>
    l.attachments.map((a) => `Line ${i + 1}: ${a.filename}`),
  );
  ensure(30);
  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor(INK)
    .text(`Proofs attached (${proofs.length})`, left);
  doc
    .font('Helvetica')
    .fontSize(8)
    .text(proofs.length ? proofs.join('\n') : 'None', left, doc.y + 2, { width });
  doc.moveDown(1);

  if (v.cancelledAt) {
    ensure(30);
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor('#B42318')
      .text(`Cancelled on ${when(v.cancelledAt)}: ${v.cancelReason ?? ''}`, left, doc.y, { width });
    doc.moveDown(1);
  }

  // ---- Footer and draft mark on every page ----
  const range = doc.bufferedPageRange();
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    if (!v.number) {
      doc.save();
      doc
        .rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] })
        .font('Helvetica-Bold')
        .fontSize(90)
        .fillColor('#B42318')
        .opacity(0.08)
        .text('DRAFT', 0, doc.page.height / 2 - 50, { width: doc.page.width, align: 'center' });
      doc.restore();
    }
    const footerY = doc.page.height - doc.page.margins.bottom - 10;
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(MUTED)
      .text(`Generated ${when(new Date().toISOString())} by TicketManager`, left, footerY, {
        width,
        lineBreak: false,
      })
      .text(`Page ${p - range.start + 1} of ${range.count}`, left, footerY, {
        width,
        align: 'right',
        lineBreak: false,
      });
  }
  doc.end();
  return done;
}
