import { Alert, Box, Button, Chip, MenuItem, Paper, Select, Tab, Table, TableBody, TableCell, TableHead, TableRow, Tabs, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isOtomaxExport, PackageKind, parseKind, PRODUCT_TILES, PROVIDERS, readRupiahCell } from 'pulsa-juan-common';
import { useMemo, useState } from 'react';

import { api, errMsg, fmtDate, fmtRp } from '../api';
import { ConfirmDialog, PageHeader } from '../components/common';
import { FileDropZone } from '../components/DropZone';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { OtomaxHargaModalCard } from '../components/OtomaxHargaModalCard';
import { readCsv } from '../lib/csv';
import { CsvColumn, csvCell, csvDate } from '../lib/exportCsv';
import { readXlsx } from '../lib/xlsx';

type Provider = (typeof PROVIDERS)[number];
/** Status of a Detail Produk row: REACTIVATED is an archived product the file brings back, ARCHIVED a product the file leaves out. */
type Status = 'NEW' | 'PRICE_CHANGED' | 'DETAILS_CHANGED' | 'UNCHANGED' | 'REACTIVATED' | 'ARCHIVED' | 'ERROR';

interface Rule { fixed: number; percent: number; roundTo: number }
type Kind = PackageKind | 'NONE';
/** One Detail Produk row; blank cells are left out (= keep the current value). `cost` is the Harga Modal typed for a new product. */
interface SheetRow { provider: Provider | null; tile?: string; sku: string; name: string; category: string; description: string; cost?: number; agentPrice?: number; commission?: number; kind?: Kind }
/** `tile` = PRODUCT_TILES key the sheet belongs to (an operator, or e.g. PLN / DANA), or SKIP */
interface ParsedSheet { name: string; tile: string | 'SKIP'; rows: Omit<SheetRow, 'provider' | 'tile'>[]; problem: string | null; hasHargaModal: boolean }
interface PreviewRow {
  sku: string; tile: string; provider: Provider | null; name: string; category: string; categoryLabel: string; status: Status;
  cost: number | null; oldCost: number | null; agentPrice: number | null; oldAgentPrice: number | null;
  commission: number | null; oldCommission: number | null; kind: PackageKind | null; oldKind: PackageKind | null;
  needsCost: boolean; isActive: boolean; warnings: string[]; error: string | null;
}
interface ExportRow { operator: string; code: string; name: string; category: string; description: string; hargaAgen: number; commission: number; kind: string }
interface TilePreview { tile: string; provider: Provider | null; label: string; slug: string; categories: number; products: number; errors: string[] }
interface PreviewResult { rows: PreviewRow[]; summary: Record<Status, number>; tiles?: TilePreview[] }
interface ApplyResult extends PreviewResult { segments: { tile: string; slug: string; published: boolean; version?: number; categories: number; isActive: boolean }[] }
/** One Product Updater history entry; `counts.DEACTIVATED` and `codeType` come from uploads before 6 Dec 2026. */
interface HistoryRow {
  id: string; fileName: string; createdAt: string; admin: { name: string; email: string } | null;
  summary: {
    source?: 'DETAIL_PRODUK' | 'OTOMAX_TSV'; counts: Partial<Record<Status | 'DEACTIVATED', number>>; rule?: Rule;
    priceChanges?: { agentPrice: number; commission: number }; codeType?: 'OTOMAX' | 'MARKET'; hargaModal?: { changed: number; missing: number };
  };
}

const FILE_ACCEPT = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'text/csv': ['.csv'],
  'text/tab-separated-values': ['.tsv'],
  'text/plain': ['.txt'],
};

const STATUS: Record<Status, { label: string; color: 'default' | 'success' | 'warning' | 'info' | 'error' }> = {
  NEW: { label: 'Baru', color: 'success' },
  PRICE_CHANGED: { label: 'Harga berubah', color: 'warning' },
  DETAILS_CHANGED: { label: 'Detail berubah', color: 'info' },
  UNCHANGED: { label: 'Tetap', color: 'default' },
  REACTIVATED: { label: 'Dikembalikan ke app', color: 'success' },
  ARCHIVED: { label: 'Dihapus dari app', color: 'default' },
  ERROR: { label: 'Error', color: 'error' },
};
const FILTERS: (Status | 'ALL' | 'CHANGES')[] = ['CHANGES', 'ALL', 'NEW', 'PRICE_CHANGED', 'DETAILS_CHANGED', 'REACTIVATED', 'ARCHIVED', 'UNCHANGED', 'ERROR'];

const KIND_LABEL: Record<PackageKind, string> = { PULSA: 'Pulsa', SMS: 'SMS', TELEPON: 'Telepon' };
/** Tuple of the Detail Produk CSV columns, in order (the download writes them; OPERATOR splits a CSV into sheets). No HARGA MODAL: only the OtomaX TSV sets it. */
const DETAIL_PRODUK_HEADER = ['OPERATOR', 'KODE PRODUK', 'NAMA', 'KATEGORI', 'KET', 'HARGA AGEN', 'KOMISI', 'JENIS'];

/** Sheet name → tile: a PRODUCT_TILES key (TELKOMSEL, PLN, DANA, …), or operator names INDOSAT/IM3/M3, 3ID/TRI/THREE, XL, AXIS, TSEL, SMARTFREN. */
function detectTile(sheet: string): string | 'SKIP' {
  const key = sheet.trim().toUpperCase();
  if (PRODUCT_TILES[key]) return key;
  const s = key.replace(/[^A-Z0-9]/g, '');
  if (/INDOSAT|IM3|^M3|OOREDOO/.test(s)) return 'INDOSAT';
  if (/^3|TRI|THREE/.test(s)) return 'TRI';
  if (/AXIS/.test(s)) return 'AXIS';
  if (/^XL/.test(s)) return 'XL';
  if (/TSEL|TELKOMSEL|SIMPATI/.test(s)) return 'TELKOMSEL';
  if (/SMART/.test(s)) return 'SMARTFREN';
  return 'SKIP';
}

/** Smallest HARGA AGEN a sheet may carry: Excel can save a typed 10.000 as 10. */
const MIN_HARGA_AGEN = 100;

/**
 * Finds the Detail Produk header row (KODE PRODUK, NAMA, KATEGORI …) and reads the rows under it.
 * Columns are matched by their exact names. A HARGA MODAL column is ignored: Harga Modal comes only
 * from the OtomaX TSV, or is typed in the preview for a new product. Blank HARGA AGEN / KOMISI /
 * JENIS cells keep the product's current value. A sheet with an unclear HARGA AGEN or KOMISI is
 * refused whole, and `problem` lists those cells.
 */
function parseSheet(name: string, rows: string[][]): ParsedSheet {
  const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, ' ');
  const headerIdx = rows.findIndex((r) => r.some((c) => /^KODE/.test(norm(c))) && r.some((c) => /^NAMA/.test(norm(c))) && r.some((c) => /^KATEGORI/.test(norm(c))));
  if (headerIdx < 0) return { name, tile: 'SKIP', rows: [], problem: 'Header KODE PRODUK / NAMA / KATEGORI tidak ditemukan', hasHargaModal: false };
  const header = rows[headerIdx].map(norm);
  const col = (re: RegExp) => header.findIndex((h) => re.test(h));
  const c = {
    sku: col(/^KODE/), name: col(/^NAMA/), category: col(/^KATEGORI/), description: col(/^(KET|DESKRIPSI)/),
    agentPrice: col(/^HARGA AGEN$/), commission: col(/^KOMISI$/), kind: col(/^JENIS$/),
  };
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  const unclearPrices: string[] = [];
  const optRupiah = (r: string[], i: number, min: number) => {
    if (!cell(r, i)) return undefined;
    const rupiah = readRupiahCell(cell(r, i));
    if (rupiah !== null && rupiah >= min) return rupiah;
    unclearPrices.push(`${r[c.sku].trim()} ${header[i]} "${cell(r, i)}"`);
    return undefined;
  };
  const parsed = rows
    .slice(headerIdx + 1)
    .filter((r) => (r[c.sku] ?? '').trim())
    .map((r) => {
      const agentPrice = optRupiah(r, c.agentPrice, MIN_HARGA_AGEN);
      const commission = optRupiah(r, c.commission, 0);
      const kind = parseKind(cell(r, c.kind));
      return {
        sku: r[c.sku].trim(),
        name: (r[c.name] ?? '').trim(),
        category: (r[c.category] ?? '').trim() || 'LAINNYA',
        description: cell(r, c.description),
        ...(agentPrice !== undefined ? { agentPrice } : {}),
        ...(commission !== undefined ? { commission } : {}),
        ...(kind !== undefined ? { kind } : {}),
      };
    });
  const hasHargaModal = header.includes('HARGA MODAL');
  if (unclearPrices.length) {
    const more = unclearPrices.length > 5 ? ` dan ${unclearPrices.length - 5} lainnya` : '';
    return { name, tile: 'SKIP', rows: parsed, problem: `Harga tidak jelas: ${unclearPrices.slice(0, 5).join(', ')}${more}. Tulis angka saja, misalnya 12500, lalu unggah lagi.`, hasHargaModal };
  }
  return { name, tile: detectTile(name), rows: parsed, problem: parsed.length ? null : 'Tidak ada baris produk', hasHargaModal };
}

/** Text of a history row's "Harga" column: what the upload changed in prices, or the margin rule it used. */
function historyPriceText(h: HistoryRow) {
  if (h.summary.hargaModal) return `${h.summary.hargaModal.changed} harga modal`;
  if (h.summary.priceChanges) return `${h.summary.priceChanges.agentPrice} harga agen · ${h.summary.priceChanges.commission} komisi`;
  if (h.summary.rule) return `margin +${fmtRp(h.summary.rule.fixed)} +${h.summary.rule.percent}% ↑${fmtRp(h.summary.rule.roundTo)}`;
  return '-';
}

/** Text of a history row's "Hasil" column: the product counts per outcome. */
function historyResultText(h: HistoryRow) {
  const c = h.summary.counts;
  if (h.summary.source === 'OTOMAX_TSV') return `${c.PRICE_CHANGED ?? 0} berubah · ${c.UNCHANGED ?? 0} tetap`;
  return `${c.NEW ?? 0} baru · ${c.PRICE_CHANGED ?? 0} harga · ${c.DETAILS_CHANGED ?? 0} detail · ${c.REACTIVATED ?? 0} kembali · ${c.ARCHIVED ?? c.DEACTIVATED ?? 0} dihapus/nonaktif${c.ERROR ? ` · ${c.ERROR} error` : ''}`;
}

/** Tuple of every Riwayat update CSV column. */
const HISTORY_CSV: CsvColumn<HistoryRow>[] = [
  { header: 'Waktu', value: (h) => csvDate(h.createdAt) },
  { header: 'File', value: (h) => h.fileName },
  { header: 'Sumber', value: (h) => (h.summary.source === 'OTOMAX_TSV' ? 'TSV OtomaX' : h.summary.source === 'DETAIL_PRODUK' ? 'Detail Produk' : '') },
  { header: 'Admin', value: (h) => h.admin?.name },
  { header: 'Harga', value: historyPriceText },
  { header: 'Hasil', value: historyResultText },
];

export default function ProductUpdaterPage() {
  const qc = useQueryClient();
  const info = useQuery({
    queryKey: ['product-updater'],
    queryFn: async () => (await api.get<{ rule: Rule; history: HistoryRow[] }>('/admin/product-updater')).data,
  });
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<ParsedSheet[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('CHANGES');
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<ApplyResult | null>(null);
  // Harga Modal typed in the preview for each new product, by KODE PRODUK
  const [newCosts, setNewCosts] = useState<Record<string, number>>({});

  const payload = useMemo(() => {
    const rows: SheetRow[] = [];
    for (const s of sheets ?? []) {
      if (s.tile === 'SKIP') continue;
      const op = PRODUCT_TILES[s.tile]?.operator ?? null;
      for (const r of s.rows) {
        const cost = newCosts[r.sku] > 0 ? { cost: newCosts[r.sku] } : {};
        rows.push(op ? { ...r, ...cost, provider: op } : { ...r, ...cost, provider: null, tile: s.tile });
      }
    }
    return { fileName: fileName || 'detail-produk.csv', rows };
  }, [sheets, fileName, newCosts]);

  const download = useMutation({
    mutationFn: async () => {
      const { rows } = (await api.get<{ rows: ExportRow[] }>('/admin/product-updater/export')).data;
      const lines = [DETAIL_PRODUK_HEADER, ...rows.map((r) => [r.operator, r.code, r.name, r.category, r.description, r.hargaAgen, r.commission, r.kind])];
      const blob = new Blob(['\ufeff' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `detail-produk-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      return rows.length;
    },
  });

  const preview = useMutation({
    mutationFn: async () => (await api.post<PreviewResult>('/admin/product-updater/preview', payload)).data,
  });
  const apply = useMutation({
    mutationFn: async () => (await api.post<ApplyResult>('/admin/product-updater/apply', payload)).data,
    onSuccess: (data) => {
      setResult(data);
      setConfirm(false);
      preview.reset();
      setSheets(null);
      setNewCosts({});
      qc.invalidateQueries({ queryKey: ['product-updater'] });
      qc.invalidateQueries({ queryKey: ['admin-packages'] });
      qc.invalidateQueries({ queryKey: ['admin-segments'] });
    },
  });

  const onFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setReadError(null);
    setResult(null);
    preview.reset();
    setNewCosts({});
    try {
      const raw = /\.(csv|tsv|txt)$/i.test(f.name) ? await readCsv(f) : await readXlsx(f);
      if (raw.some((s) => s.rows.some(isOtomaxExport))) {
        throw new Error('Ini ekspor Produk OtomaX: unggah di kartu "Harga Modal dari TSV OtomaX". Kartu ini untuk CSV Detail Produk.');
      }
      setFileName(f.name);
      setSheets(raw.map((s) => parseSheet(s.name, s.rows)));
    } catch (e) {
      setSheets(null);
      setReadError((e as Error).message || 'File tidak bisa dibaca');
    }
  };

  const rows = preview.data?.rows ?? [];
  const shown = rows.filter((r) => (filter === 'ALL' ? true : filter === 'CHANGES' ? r.status !== 'UNCHANGED' : r.status === filter));
  const s = preview.data?.summary;
  const changes = s ? s.NEW + s.PRICE_CHANGED + s.DETAILS_CHANGED + s.REACTIVATED + s.ARCHIVED : 0;
  const tileErrors = (preview.data?.tiles ?? []).filter((t) => t.errors.length);
  const costMissing = rows.filter((r) => r.needsCost && !(newCosts[r.sku] > 0));
  const ignoredHargaModal = (sheets ?? []).some((sh) => sh.hasHargaModal);

  return (
    <Box>
      <PageHeader
        title="Product Updater"
        subtitle="Dua file, masing-masing satu tugas. CSV Detail Produk: menambah produk dan mengubah nama, kategori, keterangan, Harga Agen, Komisi dan Jenis. TSV OtomaX: hanya Harga Modal. Harga & komisi spesial per agen tidak pernah diubah oleh upload."
      />

      <OtomaxHargaModalCard />

      <Paper sx={{ p: 2, mb: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap', mb: 1.5 }}>
          <Box sx={{ flex: 1, minWidth: 320 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>CSV Detail Produk</Typography>
            <Typography variant="body2" color="text.secondary">
              Kolom: OPERATOR, KODE PRODUK, NAMA, KATEGORI, KET, HARGA AGEN, KOMISI, JENIS (Pulsa / SMS / Telepon). Satu sheet per operator / tile, atau kolom OPERATOR di CSV.
              Lebih dari satu kategori: pisahkan dengan | (contoh: Pulsa | Promo); yang pertama adalah kategori utama.
              Sel kosong = nilai produk tetap. Produk di tile yang sama yang tidak ada di file dihapus dari app. Produk baru wajib diisi Harga Modal di pratinjau.
            </Typography>
          </Box>
          <Button variant="outlined" disabled={download.isPending} onClick={() => download.mutate()}>
            {download.isPending ? 'Menyiapkan…' : 'Unduh CSV detail produk (tidak termasuk harga modal)'}
          </Button>
        </Box>
        {download.isError && <Alert severity="error" sx={{ mb: 2 }}>{errMsg(download.error)}</Alert>}
        <FileDropZone accept={FILE_ACCEPT} onFiles={onFile} label={fileName && sheets ? `${fileName} — klik atau tarik file lain untuk mengganti` : 'Tarik & letakkan CSV / .xlsx Detail Produk, atau klik untuk pilih'} />
        {readError && <Alert severity="error" sx={{ mt: 1 }}>{readError}</Alert>}
        {ignoredHargaModal && <Alert severity="info" sx={{ mt: 1 }}>Kolom HARGA MODAL diabaikan; Harga Modal hanya dari TSV OtomaX (atau diisi di pratinjau untuk produk baru).</Alert>}
        {sheets && (
          <Table size="small" sx={{ mt: 2, maxWidth: 720 }}>
            <TableHead><TableRow><TableCell>Sheet</TableCell><TableCell align="right">Produk</TableCell><TableCell>Operator / tile</TableCell><TableCell /></TableRow></TableHead>
            <TableBody>
              {sheets.map((sh, i) => (
                <TableRow key={sh.name}>
                  <TableCell><b>{sh.name}</b></TableCell>
                  <TableCell align="right">{sh.rows.length}</TableCell>
                  <TableCell>
                    <Select size="small" value={sh.tile} disabled={!!sh.problem} onChange={(e) => { setSheets(sheets.map((x, j) => (j === i ? { ...x, tile: e.target.value } : x))); preview.reset(); }}>
                      <MenuItem value="SKIP">Lewati</MenuItem>
                      {Object.values(PRODUCT_TILES).map((t) => <MenuItem key={t.key} value={t.key}>{t.label}</MenuItem>)}
                    </Select>
                  </TableCell>
                  <TableCell><Typography variant="caption" color="error">{sh.problem}</Typography></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Paper>

      <Paper sx={{ p: 2, mb: 2 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>Pratinjau &amp; terapkan CSV Detail Produk</Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="contained" disabled={!payload.rows.length || preview.isPending} onClick={() => preview.mutate()}>
            {preview.isPending ? 'Menghitung…' : preview.data ? 'Pratinjau ulang' : 'Pratinjau perubahan'}
          </Button>
          {preview.data && (
            <Button variant="contained" color="success" disabled={changes === 0 || s!.ERROR === payload.rows.length || tileErrors.length > 0 || costMissing.length > 0} onClick={() => { apply.reset(); setConfirm(true); }}>
              Terapkan {changes} perubahan
            </Button>
          )}
        </Box>
        {costMissing.length > 0 && (
          <Alert severity="warning" sx={{ mt: 1 }} data-testid="new-cost-missing">
            Isi Harga Modal untuk {costMissing.length} produk baru (kolom Modal di tabel, tab Baru). Tanyakan ke admin lain jika belum tahu.
          </Alert>
        )}
        {preview.isError && <Alert severity="error" sx={{ mt: 1 }}>{errMsg(preview.error)}</Alert>}
        {preview.data?.tiles && (
          <Box sx={{ mt: 1.5, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {preview.data.tiles.map((t) => (
              <Chip
                key={t.slug}
                size="small"
                color={t.errors.length ? 'error' : 'default'}
                variant="outlined"
                label={`Tile ${t.label} (${t.slug}): ${t.products} produk · ${t.categories} kategori${t.categories > 50 ? ' (dibagi ke beberapa halaman)' : ''}`}
              />
            ))}
          </Box>
        )}
        {tileErrors.map((t) => <Alert key={t.slug} severity="error" sx={{ mt: 1 }}>Tile {t.slug} tidak valid: {t.errors.slice(0, 3).join('; ')}</Alert>)}
      </Paper>

      {result && (
        <Alert severity="success" sx={{ mb: 2 }}>
          Diterapkan: {result.summary.NEW} baru, {result.summary.PRICE_CHANGED} harga berubah, {result.summary.DETAILS_CHANGED} detail berubah, {result.summary.REACTIVATED} dikembalikan ke app, {result.summary.ARCHIVED} dihapus dari app.{' '}
          {result.segments.map((sg) => `${sg.slug}: ${sg.published ? `versi ${sg.version} dipublikasikan` : 'tidak berubah'} (${sg.categories} kategori)${sg.isActive ? '' : ', tile nonaktif'}`).join(' · ')}
        </Alert>
      )}

      {preview.data && (
        <Paper sx={{ mb: 2 }}>
          <Tabs value={filter} onChange={(_, v) => setFilter(v)} variant="scrollable" sx={{ borderBottom: 1, borderColor: 'divider', px: 1 }}>
            {FILTERS.map((f) => {
              const n = f === 'ALL' ? rows.length : f === 'CHANGES' ? changes : s![f];
              const label = f === 'ALL' ? 'Semua' : f === 'CHANGES' ? 'Perubahan' : STATUS[f].label;
              return <Tab key={f} value={f} label={`${label} (${n})`} disabled={n === 0 && f !== 'CHANGES'} />;
            })}
          </Tabs>
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Status</TableCell><TableCell>Tile</TableCell><TableCell>Kode</TableCell><TableCell>Nama</TableCell><TableCell>Kategori</TableCell>
                  <TableCell align="right">Modal</TableCell><TableCell align="right">Harga agen</TableCell><TableCell align="right">Komisi</TableCell><TableCell>Jenis</TableCell><TableCell align="right">Margin</TableCell><TableCell>Catatan</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((r) => (
                  <TableRow key={`${r.status}-${r.sku}`} hover>
                    <TableCell><Chip size="small" label={STATUS[r.status].label} color={STATUS[r.status].color} variant={STATUS[r.status].color === 'default' ? 'outlined' : 'filled'} /></TableCell>
                    <TableCell>{PRODUCT_TILES[r.tile]?.label ?? r.tile}</TableCell>
                    <TableCell><code>{r.sku}</code></TableCell>
                    <TableCell sx={{ maxWidth: 260 }}>{r.name}{!r.isActive && <Chip size="small" label="Tidak aktif" sx={{ ml: 1 }} />}</TableCell>
                    <TableCell>{r.categoryLabel}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {r.status === 'NEW' ? (
                        <TextField
                          size="small"
                          required
                          placeholder="Harga Modal"
                          value={newCosts[r.sku] ? String(newCosts[r.sku]) : ''}
                          error={!(newCosts[r.sku] > 0)}
                          onChange={(e) => setNewCosts({ ...newCosts, [r.sku]: Number(e.target.value.replace(/\D/g, '')) || 0 })}
                          inputProps={{ inputMode: 'numeric', style: { textAlign: 'right', width: 90 }, 'data-testid': `new-cost-${r.sku}` }}
                        />
                      ) : (
                        fmtRp(r.oldCost ?? r.cost)
                      )}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}><OldNew old={r.oldAgentPrice} now={r.agentPrice} /></TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}><OldNew old={r.oldCommission} now={r.commission} /></TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {r.status === 'ERROR' || r.status === 'ARCHIVED' ? (r.oldKind ? KIND_LABEL[r.oldKind] : '') : (
                        <>
                          {r.oldKind !== r.kind && r.status !== 'NEW' && <Typography variant="caption" color="text.secondary" sx={{ textDecoration: 'line-through', mr: 0.5 }}>{r.oldKind ? KIND_LABEL[r.oldKind] : '—'}</Typography>}
                          {r.kind ? KIND_LABEL[r.kind] : ''}
                        </>
                      )}
                    </TableCell>
                    <TableCell align="right">{(() => {
                      const cost = r.status === 'NEW' ? newCosts[r.sku] || null : r.cost;
                      return cost && r.agentPrice !== null ? fmtRp(r.agentPrice - cost) : '-';
                    })()}</TableCell>
                    <TableCell sx={{ maxWidth: 280 }}>
                      {r.error && <Typography variant="caption" color="error">{r.error}</Typography>}
                      {r.warnings.filter((w) => !(r.needsCost && newCosts[r.sku] > 0 && w.startsWith('Produk baru'))).map((w) => <Typography key={w} variant="caption" color="warning.main" component="div">{w}</Typography>)}
                    </TableCell>
                  </TableRow>
                ))}
                {shown.length === 0 && <TableRow><TableCell colSpan={11} align="center" sx={{ py: 4, color: 'text.secondary' }}>Tidak ada baris</TableCell></TableRow>}
              </TableBody>
            </Table>
          </Box>
        </Paper>
      )}

      <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700, mr: 'auto' }}>Riwayat update</Typography>
        <ExportCsvButton name="riwayat-product-updater" columns={HISTORY_CSV} rows={info.data?.history ?? []} disabled={!info.data?.history.length} />
      </Box>
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead><TableRow><TableCell>Waktu</TableCell><TableCell>File</TableCell><TableCell>Admin</TableCell><TableCell>Harga</TableCell><TableCell>Hasil</TableCell></TableRow></TableHead>
          <TableBody>
            {(info.data?.history ?? []).map((h) => {
              return (
                <TableRow key={h.id}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(h.createdAt)}</TableCell>
                  <TableCell>
                    {h.fileName}
                    {h.summary.source === 'OTOMAX_TSV' && <Chip size="small" label="TSV OtomaX" color="info" sx={{ ml: 1 }} />}
                    {h.summary.source === 'DETAIL_PRODUK' && <Chip size="small" label="Detail Produk" sx={{ ml: 1 }} />}
                    {h.summary.codeType === 'MARKET' && <Chip size="small" label="pasar" sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell>{h.admin?.name ?? '-'}</TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{historyPriceText(h)}</TableCell>
                  <TableCell>{historyResultText(h)}</TableCell>
                </TableRow>
              );
            })}
            {info.isSuccess && info.data.history.length === 0 && <TableRow><TableCell colSpan={5} align="center" sx={{ py: 3, color: 'text.secondary' }}>Belum ada update</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Paper>

      <ConfirmDialog
        open={confirm}
        title="Terapkan perubahan produk?"
        confirmLabel="Terapkan"
        confirmColor="success"
        busy={apply.isPending}
        error={apply.isError ? errMsg(apply.error) : null}
        onClose={() => setConfirm(false)}
        onConfirm={() => apply.mutate()}
      >
        {s && (
          <Typography variant="body2">
            {s.NEW} produk baru, {s.PRICE_CHANGED} harga berubah, {s.DETAILS_CHANGED} detail berubah, {s.REACTIVATED} dikembalikan ke app, {s.ARCHIVED} dihapus dari app
            {s.ERROR ? ` (${s.ERROR} baris error dilewati)` : ''}. Harga agen dan komisi default dari file langsung berlaku di aplikasi (harga &amp; komisi spesial per agen tetap), dan tile dipublikasikan ulang bila kategorinya berubah. Harga Modal produk lama tidak berubah.
          </Typography>
        )}
      </ConfirmDialog>
    </Box>
  );
}

/** old → new rupiah value (old struck through when it changes) */
function OldNew({ old, now }: { old: number | null; now: number | null }) {
  if (now === null) return <>{fmtRp(old)}</>;
  return (
    <>
      {old !== null && old !== now && <Typography variant="caption" color="text.secondary" sx={{ textDecoration: 'line-through', mr: 0.5 }}>{fmtRp(old)}</Typography>}
      {fmtRp(now)}
    </>
  );
}
