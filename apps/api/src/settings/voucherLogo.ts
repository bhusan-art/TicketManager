import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { VoucherLogoInfo } from '@ticketmanager/shared';
import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { recordAudit } from '../audit/audit.js';
import { requireRole } from '../auth/middleware.js';
import type { DbOrTx } from '../db/client.js';
import { settings } from '../db/schema.js';
import { AppError } from '../http/errors.js';
import { singleFileUpload, sniffContentType } from '../http/upload.js';
import type { Services } from '../services.js';
import { deleteFile, readFile, saveFile } from '../storage/files.js';
import { voucherLogoPath } from '../vouchers/pdf.js';

/**
 * The logo in the Record Voucher's top-left corner, on screen and in the PDF. An admin can upload
 * the company's own; until then (or after a reset) the logo bundled with the app is used.
 * The upload is a row in `files`; the `settings` row `voucher_logo` points at it.
 */
export const VOUCHER_LOGO_KEY = 'voucher_logo';
/** PDFKit draws PNG and JPEG only, so those are the formats accepted. */
const LOGO_TYPES = ['image/png', 'image/jpeg'];
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

interface LogoSetting {
  fileId: string;
  updatedAt: string;
}

export interface VoucherLogo {
  data: Buffer;
  contentType: string;
  etag: string;
  custom: boolean;
  updatedAt: string | null;
}

let bundled: VoucherLogo | null | undefined;
function bundledLogo(): VoucherLogo | null {
  if (bundled !== undefined) return bundled;
  const path = voucherLogoPath();
  if (!path) return (bundled = null);
  const data = readFileSync(path);
  bundled = {
    data,
    contentType: /\.png$/i.test(path) ? 'image/png' : 'image/jpeg',
    etag: createHash('sha256').update(data).digest('hex').slice(0, 32),
    custom: false,
    updatedAt: null,
  };
  return bundled;
}

async function logoSetting(db: DbOrTx): Promise<LogoSetting | null> {
  const [row] = await db.select().from(settings).where(eq(settings.key, VOUCHER_LOGO_KEY));
  const value = row?.value as Partial<LogoSetting> | undefined;
  return value?.fileId ? { fileId: value.fileId, updatedAt: value.updatedAt ?? '' } : null;
}

/** The uploaded logo, or the bundled one, or null when there is neither. */
export async function getVoucherLogo(db: DbOrTx): Promise<VoucherLogo | null> {
  const setting = await logoSetting(db);
  if (setting) {
    const file = await readFile(db, setting.fileId);
    if (file) {
      return {
        data: file.data,
        contentType: file.contentType,
        etag: file.sha256.slice(0, 32),
        custom: true,
        updatedAt: setting.updatedAt || null,
      };
    }
  }
  return bundledLogo();
}

const info = (logo: VoucherLogo | null): VoucherLogoInfo => ({
  custom: logo?.custom ?? false,
  hasLogo: !!logo,
  updatedAt: logo?.updatedAt ?? null,
  version: logo?.etag ?? null,
});

/** GET /voucher-logo: the image itself, for anyone who can see a voucher. */
export function voucherLogoRouter({ db }: Services) {
  const router = Router();
  router.get('/', async (req, res) => {
    const logo = await getVoucherLogo(db);
    if (!logo) {
      res.status(404).end();
      return;
    }
    const etag = `"${logo.etag}"`;
    res.set({ ETag: etag, 'Cache-Control': 'no-cache' });
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.type(logo.contentType).send(logo.data);
  });
  router.get('/info', async (_req, res) => {
    res.json(info(await getVoucherLogo(db)));
  });
  return router;
}

/** PUT (multipart `file`) and DELETE /admin/settings/voucher-logo. Admin only. */
export function voucherLogoAdminRouter({ db }: Services) {
  const router = Router();
  router.use(requireRole('admin'));

  router.put('/', singleFileUpload(), async (req, res) => {
    const upload = req.file!;
    const contentType = sniffContentType(upload.buffer);
    if (!contentType || !LOGO_TYPES.includes(contentType)) {
      const message = 'Upload the logo as a PNG or JPG image';
      throw new AppError('VALIDATION_FAILED', message, [{ path: 'file', message }]);
    }
    if (upload.buffer.length > MAX_LOGO_BYTES) {
      const message = 'The logo must be 2 MB or smaller';
      throw new AppError('VALIDATION_FAILED', message, [{ path: 'file', message }]);
    }
    await db.transaction(async (tx) => {
      const before = await logoSetting(tx);
      const file = await saveFile(tx, {
        filename: `voucher-logo.${contentType === 'image/png' ? 'png' : 'jpg'}`,
        contentType,
        data: upload.buffer,
        uploadedBy: req.auth!.userId,
      });
      const value: LogoSetting = { fileId: file.id, updatedAt: new Date().toISOString() };
      await tx
        .insert(settings)
        .values({ key: VOUCHER_LOGO_KEY, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } });
      if (before) await deleteFile(tx, before.fileId);
      await recordAudit(tx, {
        action: 'settings.voucher_logo_updated',
        entityType: 'settings',
        entityId: null,
        actorId: req.auth!.userId,
        actorRole: req.auth!.activeRole,
        before,
        after: value,
        req,
      });
    });
    res.json(info(await getVoucherLogo(db)));
  });

  /** Goes back to the logo that came with the app. */
  router.delete('/', async (req, res) => {
    await db.transaction(async (tx) => {
      const before = await logoSetting(tx);
      if (!before) return;
      await tx.delete(settings).where(eq(settings.key, VOUCHER_LOGO_KEY));
      await deleteFile(tx, before.fileId);
      await recordAudit(tx, {
        action: 'settings.voucher_logo_reset',
        entityType: 'settings',
        entityId: null,
        actorId: req.auth!.userId,
        actorRole: req.auth!.activeRole,
        before,
        after: null,
        req,
      });
    });
    res.json(info(await getVoucherLogo(db)));
  });
  return router;
}
