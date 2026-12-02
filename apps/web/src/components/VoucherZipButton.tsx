import { FileArchive } from 'lucide-react';
import { useState } from 'react';
import { ApiError, fetchFile } from '../lib/api';

/**
 * Downloads one claim's voucher PDF and every bill attached to it, as one ZIP. Sits in a table
 * row, so it stops the click from opening the row.
 */
export function VoucherZipButton({
  id,
  number,
  onError,
}: {
  id: string;
  number: string | null;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm nowrap"
      disabled={busy}
      title="The voucher PDF and every bill, in one ZIP"
      aria-label={`Download ${number ?? 'this claim'} with its bills`}
      onClick={(e) => {
        e.stopPropagation();
        setBusy(true);
        fetchFile(`/vouchers/${id}/zip`, 'save', `${number ?? 'voucher'}.zip`)
          .catch((err: unknown) =>
            onError(err instanceof ApiError ? err.message : 'Could not download the ZIP'),
          )
          .finally(() => setBusy(false));
      }}
    >
      <FileArchive size={14} aria-hidden /> {busy ? 'Preparing…' : 'PDF + bills'}
    </button>
  );
}
