import { FileDownload } from '@mui/icons-material';
import { Button } from '@mui/material';
import { useState } from 'react';

import { errMsg } from '../api';
import { CsvColumn, downloadCsv, EXPORT_ROW_CAP } from '../lib/exportCsv';

/**
 * "Ekspor CSV" button for a list. Pass ``rows`` for a list the page already holds in full, or
 * ``load`` for a server-paged list (it fetches every page with the current filters).
 */
export function ExportCsvButton<T>({
  name,
  columns,
  rows,
  load,
  disabled,
}: {
  name: string;
  columns: CsvColumn<T>[];
  rows?: T[];
  load?: () => Promise<{ rows: T[]; truncated: boolean }>;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const data = load ? await load() : { rows: rows ?? [], truncated: false };
      downloadCsv(name, columns, data.rows);
      if (data.truncated) window.alert(`Hanya ${EXPORT_ROW_CAP.toLocaleString('id-ID')} baris pertama yang diekspor. Persempit filter tanggal untuk sisanya.`);
    } catch (e) {
      window.alert('Ekspor gagal: ' + errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outlined" size="small" startIcon={<FileDownload />} onClick={run} disabled={busy || disabled} sx={{ whiteSpace: 'nowrap' }}>
      {busy ? 'Mengekspor…' : 'Ekspor CSV'}
    </Button>
  );
}
