import { Alert, Box, Button, Chip, Paper, Tab, Table, TableBody, TableCell, TableHead, TableRow, Tabs, Typography } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isOtomaxExport, readOtomaxExport } from 'pulsa-juan-common';
import { useState } from 'react';

import { api, errMsg, fmtRp } from '../api';
import { readCsv } from '../lib/csv';
import { readXlsx } from '../lib/xlsx';
import { ConfirmDialog } from './common';
import { FileDropZone } from './DropZone';

/** Status of a Harga Modal row, as POST /admin/product-updater/otomax-harga-modal/preview sends it. */
type HargaModalStatus = 'CHANGED' | 'UNCHANGED' | 'SKIPPED' | 'BILLER';
interface HargaModalRow { code: string; packageCode: string | null; name: string; status: HargaModalStatus; oldCost: number | null; cost: number; hargaAgen: number | null; archived: boolean; warnings: string[] }
interface HargaModalPreview {
  rejected: boolean;
  unknown: { code: string; name: string; group: string }[];
  duplicates: string[];
  rows: HargaModalRow[];
  missing: { code: string; packageCode: string; name: string; hargaBeli: number }[];
  summary: { changed: number; unchanged: number; skipped: number; billers: number; missing: number };
}
interface TsvRow { code: string; name: string; group: string; hargaBeli: number }

const TSV_ACCEPT = { 'text/tab-separated-values': ['.tsv'], 'text/plain': ['.txt'], 'text/csv': ['.csv'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] };
const STATUS: Record<HargaModalStatus, { label: string; color: 'default' | 'warning' | 'info' }> = {
  CHANGED: { label: 'Berubah', color: 'warning' },
  UNCHANGED: { label: 'Tetap', color: 'default' },
  SKIPPED: { label: 'Dilewati', color: 'default' },
  BILLER: { label: 'Tagihan', color: 'info' },
};

/**
 * Card for the raw OtomaX "Produk" TSV export: it sets only Harga Modal (Hrg Beli) for each Kode.
 * A TSV with a Kode the app does not know is refused whole; app products the TSV lacks are listed
 * as a warning and keep their Harga Modal.
 */
export function OtomaxHargaModalCard() {
  const qc = useQueryClient();
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<TsvRow[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'CHANGED' | 'ALL'>('CHANGED');
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<HargaModalPreview['summary'] | null>(null);

  const preview = useMutation({
    mutationFn: async (body: { fileName: string; rows: TsvRow[] }) => (await api.post<HargaModalPreview>('/admin/product-updater/otomax-harga-modal/preview', body)).data,
  });
  const apply = useMutation({
    mutationFn: async () => (await api.post<HargaModalPreview>('/admin/product-updater/otomax-harga-modal/apply', { fileName, rows })).data,
    onSuccess: (data) => {
      setDone(data.summary);
      setConfirm(false);
      setRows(null);
      preview.reset();
      qc.invalidateQueries({ queryKey: ['product-updater'] });
      qc.invalidateQueries({ queryKey: ['admin-packages'] });
      qc.invalidateQueries({ queryKey: ['admin-pricing'] });
    },
  });

  const onFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setReadError(null);
    setDone(null);
    preview.reset();
    try {
      const raw = /\.(csv|tsv|txt)$/i.test(f.name) ? await readCsv(f) : await readXlsx(f);
      const sheet = raw.find((s) => s.rows.some(isOtomaxExport));
      if (!sheet) throw new Error('Bukan ekspor Produk OtomaX (kolom Kode / Nama / Provider / Hrg Beli tidak ditemukan). CSV Detail Produk diunggah di kartu sebelah.');
      const parsed = readOtomaxExport(sheet.rows).map((r) => ({ code: r.code, name: r.name, group: r.group, hargaBeli: r.hargaBeli }));
      setFileName(f.name);
      setRows(parsed);
      preview.mutate({ fileName: f.name, rows: parsed });
    } catch (e) {
      setRows(null);
      setReadError((e as Error).message || 'File tidak bisa dibaca');
    }
  };

  const p = preview.data;
  const shown = (p?.rows ?? []).filter((r) => filter === 'ALL' || r.status === 'CHANGED');

  return (
    <Paper sx={{ p: 2, mb: 2 }}>
      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>Harga Modal dari TSV OtomaX</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        Tarik file ekspor Produk dari OtomaX apa adanya (mis. Produk-20261205.tsv). Hanya <b>Harga Modal = Hrg Beli</b> per Kode yang diubah; nama, harga agen, komisi dan
        status aktif tidak disentuh. File ditolak bila ada Kode yang belum ada di app.
      </Typography>
      <FileDropZone accept={TSV_ACCEPT} onFiles={onFile} label={fileName && rows ? `${fileName} — klik atau tarik file lain untuk mengganti` : 'Tarik & letakkan ekspor Produk OtomaX (.tsv), atau klik untuk pilih'} />
      {readError && <Alert severity="error" sx={{ mt: 1 }}>{readError}</Alert>}
      {preview.isPending && <Typography variant="body2" sx={{ mt: 1 }}>Mencocokkan kode…</Typography>}
      {preview.isError && <Alert severity="error" sx={{ mt: 1 }}>{errMsg(preview.error)}</Alert>}
      {done && <Alert severity="success" sx={{ mt: 1 }}>Diterapkan: {done.changed} Harga Modal berubah, {done.unchanged} tetap, {done.skipped} dilewati.</Alert>}

      {p?.rejected && (
        <Alert severity="error" sx={{ mt: 1.5 }} data-testid="otomax-rejected">
          {p.unknown.length > 0 && (
            <>
              <b>TSV ditolak: {p.unknown.length} kode belum ada di app.</b> Tambahkan dulu lewat CSV Detail Produk (isi Harga Modal-nya di pratinjau), lalu unggah TSV ini lagi.
              <Box sx={{ mt: 1, maxHeight: 220, overflowY: 'auto' }}>
                {p.unknown.map((u) => (
                  <Typography key={u.code} variant="caption" component="div"><code>{u.code}</code> · {u.group} · {u.name}</Typography>
                ))}
              </Box>
            </>
          )}
          {p.duplicates.length > 0 && <Box sx={{ mt: 1 }}><b>Kode dobel di TSV:</b> {p.duplicates.join(', ')}</Box>}
        </Alert>
      )}

      {p && !p.rejected && (
        <>
          <Box sx={{ mt: 1.5, display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="body2">
              {p.summary.changed} Harga Modal berubah · {p.summary.unchanged} tetap · {p.summary.skipped} dilewati (Hrg Beli 0) · {p.summary.billers} kode tagihan
            </Typography>
            <Box sx={{ flex: 1 }} />
            <Button variant="contained" color="success" disabled={p.summary.changed === 0} onClick={() => { apply.reset(); setConfirm(true); }}>
              Terapkan {p.summary.changed} Harga Modal
            </Button>
          </Box>
          {p.missing.length > 0 && (
            <Alert severity="warning" sx={{ mt: 1.5 }}>
              {p.missing.length} produk app tidak ada di TSV: Harga Modal-nya tidak diubah.
              <Box sx={{ mt: 1, maxHeight: 160, overflowY: 'auto' }}>
                {p.missing.map((m) => (
                  <Typography key={m.packageCode} variant="caption" component="div"><code>{m.code}</code> · {m.name} · modal {fmtRp(m.hargaBeli)}</Typography>
                ))}
              </Box>
            </Alert>
          )}
          <Tabs value={filter} onChange={(_, v) => setFilter(v)} sx={{ mt: 1 }}>
            <Tab value="CHANGED" label={`Berubah (${p.summary.changed})`} />
            <Tab value="ALL" label={`Semua (${p.rows.length})`} />
          </Tabs>
          <Box sx={{ overflowX: 'auto', maxHeight: 480, overflowY: 'auto' }}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell>Status</TableCell><TableCell>Kode</TableCell><TableCell>Nama</TableCell>
                  <TableCell align="right">Harga Modal</TableCell><TableCell align="right">Harga agen</TableCell><TableCell align="right">Margin baru</TableCell><TableCell>Catatan</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((r) => (
                  <TableRow key={`${r.code}-${r.packageCode ?? ''}`} hover>
                    <TableCell><Chip size="small" label={STATUS[r.status].label} color={STATUS[r.status].color} variant={STATUS[r.status].color === 'default' ? 'outlined' : 'filled'} /></TableCell>
                    <TableCell><code>{r.code}</code>{r.packageCode && r.packageCode !== r.code && <Typography variant="caption" color="text.secondary" component="div">{r.packageCode}</Typography>}</TableCell>
                    <TableCell sx={{ maxWidth: 280 }}>{r.name}{r.archived && <Chip size="small" label="dihapus dari app" sx={{ ml: 1 }} />}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {r.status === 'CHANGED' && r.oldCost !== null && <Typography variant="caption" color="text.secondary" sx={{ textDecoration: 'line-through', mr: 0.5 }}>{fmtRp(r.oldCost)}</Typography>}
                      {r.status === 'SKIPPED' || r.status === 'BILLER' ? fmtRp(r.oldCost ?? r.cost) : fmtRp(r.cost)}
                    </TableCell>
                    <TableCell align="right">{r.hargaAgen !== null ? fmtRp(r.hargaAgen) : '-'}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700 }}>{r.hargaAgen !== null && r.status !== 'SKIPPED' ? fmtRp(r.hargaAgen - r.cost) : '-'}</TableCell>
                    <TableCell sx={{ maxWidth: 280 }}>{r.warnings.map((w) => <Typography key={w} variant="caption" color="warning.main" component="div">{w}</Typography>)}</TableCell>
                  </TableRow>
                ))}
                {shown.length === 0 && <TableRow><TableCell colSpan={7} align="center" sx={{ py: 3, color: 'text.secondary' }}>Tidak ada Harga Modal yang berubah</TableCell></TableRow>}
              </TableBody>
            </Table>
          </Box>
        </>
      )}

      <ConfirmDialog
        open={confirm}
        title="Terapkan Harga Modal dari TSV?"
        confirmLabel="Terapkan"
        confirmColor="success"
        busy={apply.isPending}
        error={apply.isError ? errMsg(apply.error) : null}
        onClose={() => setConfirm(false)}
        onConfirm={() => apply.mutate()}
      >
        {p && <Typography variant="body2">{p.summary.changed} Harga Modal diganti dengan Hrg Beli dari {fileName}. Harga agen dan komisi tidak berubah.</Typography>}
      </ConfirmDialog>
    </Paper>
  );
}
