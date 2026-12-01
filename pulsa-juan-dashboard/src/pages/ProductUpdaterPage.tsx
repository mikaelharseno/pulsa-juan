import { Alert, Box, Button, Checkbox, Chip, FormControlLabel, MenuItem, Paper, Select, Tab, Table, TableBody, TableCell, TableHead, TableRow, Tabs, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isMarketExport, isOtomaxExport, OtomaxExportRow, PackageKind, parseKind, planOtomaxImport, PRODUCT_TILES, PROVIDERS, readOtomaxExport, SkipReason } from 'pulsa-juan-common';
import { useMemo, useState } from 'react';

import { api, errMsg, fmtDate, fmtRp } from '../api';
import { ConfirmDialog, PageHeader } from '../components/common';
import { FileDropZone } from '../components/DropZone';
import { readCsv } from '../lib/csv';
import { readXlsx } from '../lib/xlsx';

type Provider = (typeof PROVIDERS)[number];
type Status = 'NEW' | 'PRICE_CHANGED' | 'DETAILS_CHANGED' | 'UNCHANGED' | 'REACTIVATED' | 'DEACTIVATED' | 'ERROR';

interface Rule { fixed: number; percent: number; roundTo: number }
type CodeType = 'OTOMAX' | 'MARKET';
type Kind = PackageKind | 'NONE';
/** one product row; blank price cells are left out (= keep the current value) */
interface SheetRow { provider: Provider | null; tile?: string; sku: string; name: string; category: string; description: string; cost: number | null; agentPrice?: number; commission?: number; kind?: Kind }
/** `tile` = PRODUCT_TILES key the sheet belongs to (an operator, or e.g. PLN / DANA), or SKIP */
interface ParsedSheet { name: string; tile: string | 'SKIP'; rows: Omit<SheetRow, 'provider' | 'tile'>[]; problem: string | null; market: boolean }
interface PreviewRow {
  sku: string; tile: string; provider: Provider | null; name: string; category: string; categoryLabel: string; status: Status;
  cost: number | null; oldCost: number | null; agentPrice: number | null; oldAgentPrice: number | null;
  commission: number | null; oldCommission: number | null; kind: PackageKind | null; oldKind: PackageKind | null; warnings: string[]; error: string | null;
}
interface ExportRow { operator: string; code: string; name: string; category: string; description: string; hargaModal: number; hargaAgen: number; commission: number; kind: string }
interface TilePreview { tile: string; provider: Provider | null; label: string; slug: string; categories: number; products: number; marketProducts: number; errors: string[] }
interface PreviewResult { rows: PreviewRow[]; summary: Record<Status, number>; tiles?: TilePreview[] }
interface ApplyResult extends PreviewResult { segments: { tile: string; slug: string; published: boolean; version?: number; categories: number }[] }
interface HistoryRow { id: string; fileName: string; createdAt: string; admin: { name: string; email: string } | null; summary: { counts: Record<Status, number>; rule?: Rule; priceChanges?: { agentPrice: number; commission: number }; codeType?: CodeType } }

const FILE_ACCEPT = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'text/csv': ['.csv'],
  'text/tab-separated-values': ['.tsv'],
  'text/plain': ['.txt'],
};

const SKIP_LABEL: Record<SkipReason, string> = {
  INACTIVE: 'nonaktif di OtomaX',
  UNAVAILABLE: 'kosong/gangguan',
  EXCLUDED: 'tidak diimpor',
  UNSUPPORTED: 'belum didukung',
  DUPLICATE: 'duplikat',
  NO_PRICE: 'tanpa harga',
};

const STATUS: Record<Status, { label: string; color: 'default' | 'success' | 'warning' | 'info' | 'error' }> = {
  NEW: { label: 'Baru', color: 'success' },
  PRICE_CHANGED: { label: 'Harga berubah', color: 'warning' },
  DETAILS_CHANGED: { label: 'Detail berubah', color: 'info' },
  UNCHANGED: { label: 'Tetap', color: 'default' },
  REACTIVATED: { label: 'Diaktifkan lagi', color: 'success' },
  DEACTIVATED: { label: 'Dinonaktifkan', color: 'default' },
  ERROR: { label: 'Error', color: 'error' },
};
const FILTERS: (Status | 'ALL' | 'CHANGES')[] = ['CHANGES', 'ALL', 'NEW', 'PRICE_CHANGED', 'DETAILS_CHANGED', 'REACTIVATED', 'DEACTIVATED', 'UNCHANGED', 'ERROR'];

const KIND_LABEL: Record<PackageKind, string> = { PULSA: 'Pulsa', SMS: 'SMS', TELEPON: 'Telepon' };
/** columns of the price list, in order ("Unduh data sekarang" writes them; OPERATOR splits a CSV into sheets) */
const PRICE_LIST_HEADER = ['OPERATOR', 'KODE PRODUK', 'NAMA', 'KATEGORI', 'KET', 'HARGA MODAL', 'HARGA AGEN', 'KOMISI', 'JENIS'];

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

/**
 * Finds the header row (KODE PRODUK … HARGA MODAL) and reads the rows under it.
 * Columns are matched by their exact names, so HARGA MODAL is never confused with
 * HARGA AGEN. Blank HARGA AGEN / KOMISI / JENIS cells keep the product's current value.
 */
function parseSheet(name: string, rows: string[][]): ParsedSheet {
  const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, ' ');
  const headerIdx = rows.findIndex((r) => r.some((c) => /^KODE/.test(norm(c))) && r.some((c) => norm(c) === 'HARGA MODAL'));
  if (headerIdx < 0) return { name, tile: 'SKIP', rows: [], problem: 'Header KODE PRODUK / HARGA MODAL tidak ditemukan', market: false };
  const header = rows[headerIdx].map(norm);
  const col = (re: RegExp) => header.findIndex((h) => re.test(h));
  const c = {
    sku: col(/^KODE/), name: col(/^NAMA/), category: col(/^KATEGORI/), description: col(/^(KET|DESKRIPSI)/),
    cost: col(/^HARGA MODAL$/), agentPrice: col(/^HARGA AGEN$/), commission: col(/^KOMISI$/), kind: col(/^JENIS$/),
  };
  if (c.name < 0 || c.category < 0) return { name, tile: 'SKIP', rows: [], problem: 'Kolom NAMA / KATEGORI tidak ditemukan', market: false };
  const toInt = (s: string) => (/^\d+(\.\d+)?$/.test(s.trim()) ? Math.round(Number(s)) : Number(s.replace(/[^\d]/g, '')) || 0);
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  const optInt = (r: string[], i: number) => (cell(r, i) ? toInt(cell(r, i)) : undefined);
  const parsed = rows
    .slice(headerIdx + 1)
    .filter((r) => (r[c.sku] ?? '').trim())
    .map((r) => {
      const agentPrice = optInt(r, c.agentPrice);
      const commission = optInt(r, c.commission);
      const kind = parseKind(cell(r, c.kind));
      return {
        sku: r[c.sku].trim(),
        name: (r[c.name] ?? '').trim(),
        category: (r[c.category] ?? '').trim() || 'LAINNYA',
        description: cell(r, c.description),
        cost: optInt(r, c.cost) ?? null,
        ...(agentPrice !== undefined ? { agentPrice } : {}),
        ...(commission !== undefined ? { commission } : {}),
        ...(kind !== undefined ? { kind } : {}),
      };
    });
  // files from scripts/market-prices/collect.mjs carry a "SUMBER HARGA" column
  const market = header.some((h) => /^SUMBER HARGA/.test(h));
  return { name, tile: detectTile(name), rows: parsed, problem: parsed.length ? null : 'Tidak ada baris produk', market };
}

/** CSV cell: quoted when it holds a comma, quote or line break. */
const csvCell = (v: string | number) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default function ProductUpdaterPage() {
  const qc = useQueryClient();
  const info = useQuery({
    queryKey: ['product-updater'],
    queryFn: async () => (await api.get<{ rule: Rule; history: HistoryRow[] }>('/admin/product-updater')).data,
  });
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<ParsedSheet[] | null>(null);
  // OtomaX "Produk" export: one file with every product group, cost = Hrg Beli
  const [exported, setExported] = useState<OtomaxExportRow[] | null>(null);
  const [groupInclude, setGroupInclude] = useState<Record<string, boolean>>({});
  const [retire, setRetire] = useState<Provider[]>([]);
  const [readError, setReadError] = useState<string | null>(null);
  const [codeType, setCodeType] = useState<CodeType>('OTOMAX');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('CHANGES');
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<ApplyResult | null>(null);

  const exportPlan = useMemo(() => (exported ? planOtomaxImport(exported, groupInclude) : null), [exported, groupInclude]);

  const payload = useMemo(() => {
    const rows: SheetRow[] = [];
    if (exportPlan) for (const r of exportPlan.rows) rows.push(r);
    for (const s of sheets ?? []) {
      if (s.tile === 'SKIP') continue;
      const op = PRODUCT_TILES[s.tile]?.operator ?? null;
      for (const r of s.rows) rows.push(op ? { ...r, provider: op } : { ...r, provider: null, tile: s.tile });
    }
    return { fileName: fileName || 'upload.xlsx', codeType, rows, retireMarketFor: codeType === 'OTOMAX' ? retire : [] };
  }, [exportPlan, sheets, fileName, codeType, retire]);

  const download = useMutation({
    mutationFn: async () => {
      const { rows } = (await api.get<{ rows: ExportRow[] }>('/admin/product-updater/export', { params: { codeType } })).data;
      const lines = [PRICE_LIST_HEADER, ...rows.map((r) => [r.operator, r.code, r.name, r.category, r.description, r.hargaModal, r.hargaAgen, r.commission, r.kind])];
      const blob = new Blob(['\ufeff' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `daftar-harga-${codeType === 'MARKET' ? 'pasar' : 'otomax'}-${new Date().toISOString().slice(0, 10)}.csv`;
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
      setExported(null);
      setRetire([]);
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
    try {
      const raw = /\.(csv|tsv|txt)$/i.test(f.name) ? await readCsv(f) : await readXlsx(f);
      setFileName(f.name);
      setRetire([]);
      const exportSheet = raw.find((s) => s.rows.some(isOtomaxExport));
      if (exportSheet) {
        setExported(readOtomaxExport(exportSheet.rows));
        setGroupInclude({});
        setSheets(null);
        // the market collector writes the same layout plus a "Sumber Harga" column
        setCodeType(exportSheet.rows.some(isMarketExport) ? 'MARKET' : 'OTOMAX');
        return;
      }
      const parsed = raw.map((s) => parseSheet(s.name, s.rows));
      setExported(null);
      setSheets(parsed);
      setCodeType(parsed.some((s) => s.market) ? 'MARKET' : 'OTOMAX');
    } catch (e) {
      setReadError((e as Error).message || 'File tidak bisa dibaca');
    }
  };

  const rows = preview.data?.rows ?? [];
  const shown = rows.filter((r) => (filter === 'ALL' ? true : filter === 'CHANGES' ? r.status !== 'UNCHANGED' : r.status === filter));
  const s = preview.data?.summary;
  const changes = s ? s.NEW + s.PRICE_CHANGED + s.DETAILS_CHANGED + s.REACTIVATED + s.DEACTIVATED : 0;
  const tileErrors = (preview.data?.tiles ?? []).filter((t) => t.errors.length);
  // tiles that still mix in market products, plus the ones the admin chose to clean up
  const marketTiles = (preview.data?.tiles ?? []).filter((t): t is TilePreview & { provider: Provider } => !!t.provider && (t.marketProducts > 0 || retire.includes(t.provider)));

  return (
    <Box>
      <PageHeader
        title="Product Updater"
        subtitle="Daftar harga adalah sumber utama Harga Agen dan Komisi default: yang tertulis di file langsung dipakai. Kolom: KODE PRODUK, NAMA, KATEGORI, KET, HARGA MODAL, HARGA AGEN, KOMISI, JENIS (Pulsa / SMS / Telepon), satu sheet per operator / tile (atau kolom OPERATOR di CSV). Sel kosong = nilai produk tetap. Harga & komisi spesial per agen tidak pernah diubah oleh upload. Ekspor Produk OtomaX (.tsv) juga bisa, dengan kolom Harga Agen / Komisi / Jenis opsional."
        actions={
          <Button variant="outlined" disabled={download.isPending} onClick={() => download.mutate()}>
            {download.isPending ? 'Menyiapkan…' : 'Unduh data sekarang'}
          </Button>
        }
      />
      {download.isError && <Alert severity="error" sx={{ mb: 2 }}>{errMsg(download.error)}</Alert>}

      <Paper sx={{ p: 2, mb: 2 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>1. File harga</Typography>
        <FileDropZone accept={FILE_ACCEPT} onFiles={onFile} label={fileName ? `${fileName} — klik atau tarik file lain untuk mengganti` : 'Tarik & letakkan file .tsv / .xlsx / .csv, atau klik untuk pilih'} />
        <Box sx={{ mt: 2, display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Kode produk di file:</Typography>
          <ToggleButtonGroup size="small" exclusive value={codeType} disabled={!!exported} onChange={(_, v) => { if (v) { setCodeType(v); preview.reset(); } }}>
            <ToggleButton value="OTOMAX">Kode OtomaX (otomatis)</ToggleButton>
            <ToggleButton value="MARKET">Kode referensi pasar (manual)</ToggleButton>
          </ToggleButtonGroup>
          <Typography variant="caption" color="text.secondary" sx={{ flex: 1, minWidth: 260 }}>
            {codeType === 'OTOMAX'
              ? 'Kode = kode produk di OtomaX kita; order dikirim otomatis bila OtomaX terhubung.'
              : 'Kode dari daftar harga penjual lain (mis. hasil collect.mjs). Disimpan sebagai PSR-<kode>, diproses manual sampai Kode produk OtomaX diisi di halaman Paket. Tidak menyentuh produk OtomaX.'}
          </Typography>
        </Box>
        {readError && <Alert severity="error" sx={{ mt: 1 }}>{readError}</Alert>}
        {exportPlan && (
          <>
            <Alert severity="info" sx={{ mt: 2 }}>
              {codeType === 'MARKET' ? (
                <>Daftar harga pasar (format ekspor OtomaX): {exportPlan.rows.length} produk akan diimpor sebagai produk manual PSR-, modal = harga pasar termurah. </>
              ) : (
                <>Ekspor Produk OtomaX: {exportPlan.rows.length} produk akan diimpor. Modal = <b>Hrg Beli</b> (akun reseller aplikasi di OtomaX membayar harga beli). </>
              )}
              Produk yang sama persis (nama &amp; harga) hanya diambil sekali. Tagihan (cek/bayar) diatur di halaman Tagihan (Biller).
            </Alert>
            <Box sx={{ overflowX: 'auto' }}>
              <Table size="small" sx={{ mt: 1 }}>
                <TableHead>
                  <TableRow>
                    <TableCell padding="checkbox">Impor</TableCell><TableCell>Grup OtomaX</TableCell><TableCell>Tile · kategori</TableCell><TableCell>Contoh</TableCell>
                    <TableCell align="right">Produk</TableCell><TableCell align="right">Diimpor</TableCell><TableCell>Dilewati</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {[...exportPlan.groups].sort((a, b) => Number(!!b.mapping) - Number(!!a.mapping) || b.imported - a.imported).map((g) => (
                    <TableRow key={g.group} sx={{ opacity: g.mapping ? 1 : 0.55 }}>
                      <TableCell padding="checkbox">
                        <Checkbox size="small" checked={g.include} disabled={!g.mapping} onChange={(e) => { setGroupInclude({ ...groupInclude, [g.group]: e.target.checked }); preview.reset(); }} />
                      </TableCell>
                      <TableCell><code>{g.group}</code></TableCell>
                      <TableCell>
                        {g.mapping ? `${PRODUCT_TILES[g.mapping.tile]?.label ?? g.mapping.tile} · ${g.mapping.label}` : 'Belum didukung'}
                        {g.mapping?.note && <Typography variant="caption" color="text.secondary" component="div">{g.mapping.note}</Typography>}
                      </TableCell>
                      <TableCell sx={{ maxWidth: 320 }}><Typography variant="caption">{g.examples.join(' · ')}</Typography></TableCell>
                      <TableCell align="right">{g.total}</TableCell>
                      <TableCell align="right">{g.imported}</TableCell>
                      <TableCell>
                        <Typography variant="caption" color="text.secondary">
                          {(Object.entries(g.skipped) as [SkipReason, number][]).map(([k, n]) => `${n} ${SKIP_LABEL[k]}`).join(', ')}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Box>
          </>
        )}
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
        <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>2. Pratinjau &amp; terapkan</Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="contained" disabled={!payload.rows.length || preview.isPending} onClick={() => preview.mutate()}>
            {preview.isPending ? 'Menghitung…' : preview.data ? 'Pratinjau ulang' : 'Pratinjau perubahan'}
          </Button>
          {preview.data && (
            <Button variant="contained" color="success" disabled={changes === 0 || s!.ERROR === payload.rows.length || tileErrors.length > 0} onClick={() => { apply.reset(); setConfirm(true); }}>
              Terapkan {changes} perubahan
            </Button>
          )}
        </Box>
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
        {codeType === 'OTOMAX' && marketTiles.length > 0 && (
          <Box sx={{ mt: 1.5 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>Produk pasar (manual, kode PSR-) di tile yang sama</Typography>
            <Typography variant="caption" color="text.secondary" component="div">
              Centang untuk menyembunyikan produk pasar operator itu, sehingga agen hanya melihat produk OtomaX (otomatis). Biarkan kosong bila produk pasar masih perlu dijual manual.
            </Typography>
            {marketTiles.map((t) => (
              <FormControlLabel
                key={t.provider}
                control={<Checkbox size="small" checked={retire.includes(t.provider)} onChange={(e) => { setRetire(e.target.checked ? [...retire, t.provider] : retire.filter((x) => x !== t.provider)); preview.reset(); }} />}
                label={retire.includes(t.provider) ? `${t.slug}: produk pasar disembunyikan` : `${t.slug}: sembunyikan ${t.marketProducts} produk pasar`}
              />
            ))}
          </Box>
        )}
      </Paper>

      {result && (
        <Alert severity="success" sx={{ mb: 2 }}>
          Diterapkan: {result.summary.NEW} baru, {result.summary.PRICE_CHANGED} harga berubah, {result.summary.DETAILS_CHANGED} detail berubah, {result.summary.REACTIVATED} diaktifkan lagi, {result.summary.DEACTIVATED} dinonaktifkan.{' '}
          {result.segments.map((sg) => `${sg.slug}: ${sg.published ? `versi ${sg.version} dipublikasikan` : 'tidak berubah'} (${sg.categories} kategori)`).join(' · ')}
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
                    <TableCell sx={{ maxWidth: 260 }}>{r.name}</TableCell>
                    <TableCell>{r.categoryLabel}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {r.oldCost !== null && r.cost !== null && r.oldCost !== r.cost && <Typography variant="caption" color="text.secondary" sx={{ textDecoration: 'line-through', mr: 0.5 }}>{fmtRp(r.oldCost)}</Typography>}
                      {r.cost !== null ? fmtRp(r.cost) : fmtRp(r.oldCost)}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}><OldNew old={r.oldAgentPrice} now={r.agentPrice} /></TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}><OldNew old={r.oldCommission} now={r.commission} /></TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {r.status === 'ERROR' || r.status === 'DEACTIVATED' ? (r.oldKind ? KIND_LABEL[r.oldKind] : '') : (
                        <>
                          {r.oldKind !== r.kind && r.status !== 'NEW' && <Typography variant="caption" color="text.secondary" sx={{ textDecoration: 'line-through', mr: 0.5 }}>{r.oldKind ? KIND_LABEL[r.oldKind] : '—'}</Typography>}
                          {r.kind ? KIND_LABEL[r.kind] : ''}
                        </>
                      )}
                    </TableCell>
                    <TableCell align="right">{r.cost !== null && r.agentPrice !== null ? fmtRp(r.agentPrice - r.cost) : '-'}</TableCell>
                    <TableCell sx={{ maxWidth: 280 }}>
                      {r.error && <Typography variant="caption" color="error">{r.error}</Typography>}
                      {r.warnings.map((w) => <Typography key={w} variant="caption" color="warning.main" component="div">{w}</Typography>)}
                    </TableCell>
                  </TableRow>
                ))}
                {shown.length === 0 && <TableRow><TableCell colSpan={11} align="center" sx={{ py: 4, color: 'text.secondary' }}>Tidak ada baris</TableCell></TableRow>}
              </TableBody>
            </Table>
          </Box>
        </Paper>
      )}

      <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>Riwayat update</Typography>
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead><TableRow><TableCell>Waktu</TableCell><TableCell>File</TableCell><TableCell>Admin</TableCell><TableCell>Harga</TableCell><TableCell>Hasil</TableCell></TableRow></TableHead>
          <TableBody>
            {(info.data?.history ?? []).map((h) => {
              const c = h.summary.counts;
              return (
                <TableRow key={h.id}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(h.createdAt)}</TableCell>
                  <TableCell>{h.fileName}{h.summary.codeType === 'MARKET' && <Chip size="small" label="pasar" sx={{ ml: 1 }} />}</TableCell>
                  <TableCell>{h.admin?.name ?? '-'}</TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {h.summary.priceChanges
                      ? `${h.summary.priceChanges.agentPrice} harga agen · ${h.summary.priceChanges.commission} komisi`
                      : h.summary.rule ? `margin +${fmtRp(h.summary.rule.fixed)} +${h.summary.rule.percent}% ↑${fmtRp(h.summary.rule.roundTo)}` : '-'}
                  </TableCell>
                  <TableCell>{c.NEW} baru · {c.PRICE_CHANGED} harga · {c.DETAILS_CHANGED} detail · {c.REACTIVATED} aktif lagi · {c.DEACTIVATED} nonaktif{c.ERROR ? ` · ${c.ERROR} error` : ''}</TableCell>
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
            {s.NEW} produk baru, {s.PRICE_CHANGED} harga berubah, {s.DETAILS_CHANGED} detail berubah, {s.REACTIVATED} diaktifkan lagi, {s.DEACTIVATED} dinonaktifkan
            {s.ERROR ? ` (${s.ERROR} baris error dilewati)` : ''}. Harga agen dan komisi default dari file langsung berlaku di aplikasi (harga &amp; komisi spesial per agen tetap), dan tile dipublikasikan ulang bila kategorinya berubah.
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
