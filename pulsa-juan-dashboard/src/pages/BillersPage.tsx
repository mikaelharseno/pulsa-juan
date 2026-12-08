import { Alert, Box, Button, Chip, Divider, FormControlLabel, MenuItem, Paper, Switch, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BillerPatterns, DEFAULT_BILL_PATTERNS, DEFAULT_NAME_PATTERNS, parseBillMessage, parseNameMessage, SAMPLE_BILL_REPLIES, SAMPLE_NAME_REPLIES } from 'pulsa-juan-common';
import { useEffect, useState } from 'react';

import { api, errMsg, fmtRp } from '../api';
import { useCan } from '../auth/useSession';
import { ConfirmDialog, PageHeader } from '../components/common';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { CsvColumn, csvDate } from '../lib/exportCsv';

/** Type alias for what a biller checks: a bill to pay (BILL) or the name behind an e-wallet number (NAME). */
type BillerKind = 'BILL' | 'NAME';

type CheckStatus = 'PENDING' | 'READY' | 'NOT_PAYABLE' | 'FAILED' | 'USED' | 'EXPIRED';

interface BillCheck {
  id: string; number: number; status: CheckStatus; customerId: string; rawMessage: string | null; customerName: string | null; periode: string | null;
  amountDue: number; supplierAdmin: number; ourFee: number; createdAt: string; agentId: string | null;
}

interface Biller extends Required<{ [K in keyof BillerPatterns]: string | null }> {
  id: string; key: string; name: string; kind: BillerKind; checkCode: string; payCode: string; ourFee: number; validityMinutes: number; isActive: boolean;
  usable?: boolean; lastCheck?: BillCheck | null;
}

const PATTERN_FIELDS: { key: keyof BillerPatterns; label: string }[] = [
  { key: 'nameRe', label: 'Nama pelanggan' },
  { key: 'amountRe', label: 'Tagihan' },
  { key: 'adminRe', label: 'Admin supplier' },
  { key: 'totalRe', label: 'Total (opsional)' },
  { key: 'periodeRe', label: 'Periode (opsional)' },
  { key: 'notPayableRe', label: 'Tidak ada tagihan / lunas' },
  { key: 'failRe', label: 'Gagal' },
];
/** Tuple of the pattern fields a NAME biller reads; the other fields only apply to bills. */
const NAME_PATTERN_KEYS: (keyof BillerPatterns)[] = ['nameRe', 'notPayableRe', 'failRe'];
/** Lookup dict from pattern field to the label a NAME biller's form shows where it differs from a bill's. */
const NAME_PATTERN_LABEL: Partial<Record<keyof BillerPatterns, string>> = { nameRe: 'Nama pemilik', notPayableRe: 'Tidak terdaftar' };

/** Lookup dict from biller kind to the label the table and the Jenis picker show. */
const KIND_LABEL: Record<BillerKind, string> = { BILL: 'Tagihan', NAME: 'Cek nama' };

/** Tuple of every Tagihan & Cek Nama CSV column, in table order plus the active and last-check details. */
const BILLER_CSV: CsvColumn<Biller>[] = [
  { header: 'Biller', value: (b) => b.name },
  { header: 'Kunci', value: (b) => b.key },
  { header: 'Jenis', value: (b) => KIND_LABEL[b.kind] ?? b.kind },
  { header: 'Kode cek', value: (b) => b.checkCode },
  { header: 'Kode bayar', value: (b) => b.payCode },
  { header: 'Biaya kita', value: (b) => b.ourFee },
  { header: 'Berlaku (menit)', value: (b) => b.validityMinutes },
  { header: 'Aktif', value: (b) => (b.isActive ? 'Ya' : 'Tidak') },
  { header: 'Siap', value: (b) => (b.usable ? 'Ya' : 'Tidak') },
  { header: 'Cek terakhir', value: (b) => b.lastCheck?.status },
  { header: 'Waktu cek terakhir', value: (b) => csvDate(b.lastCheck?.createdAt) },
];

const EMPTY: Partial<Biller> = { key: '', name: '', kind: 'BILL', checkCode: '', payCode: '', ourFee: 0, validityMinutes: 30, isActive: false };

const CHECK_LABEL: Record<CheckStatus, { label: string; color: 'default' | 'warning' | 'success' | 'error' | 'info' }> = {
  PENDING: { label: 'Menunggu', color: 'warning' },
  READY: { label: 'Ada tagihan', color: 'success' },
  NOT_PAYABLE: { label: 'Lunas / tidak ada', color: 'info' },
  FAILED: { label: 'Gagal', color: 'error' },
  USED: { label: 'Dibayar', color: 'success' },
  EXPIRED: { label: 'Kedaluwarsa', color: 'default' },
};

/** Lookup dict from check status to the chip label a NAME check shows where it differs from a bill check's. */
const NAME_CHECK_LABEL: Partial<Record<CheckStatus, string>> = { READY: 'Nama ditemukan', NOT_PAYABLE: 'Tidak terdaftar', USED: 'Dipakai order' };

export function CheckChip({ status, kind = 'BILL' }: { status: CheckStatus; kind?: BillerKind }) {
  const base = CHECK_LABEL[status] ?? { label: status, color: 'default' as const };
  const m = kind === 'NAME' && NAME_CHECK_LABEL[status] ? { ...base, label: NAME_CHECK_LABEL[status]! } : base;
  return <Chip size="small" label={m.label} color={m.color} variant={m.color === 'default' ? 'outlined' : 'filled'} />;
}

/** Live result of a NAME biller's patterns on a pasted CEKDANA-style reply (same parser as the server). */
function NamePatternTester({ biller }: { biller: Partial<Biller> }) {
  const [text, setText] = useState<string>(SAMPLE_NAME_REPLIES.ready);
  const parsed = parseNameMessage(biller, text);
  return (
    <Box>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="subtitle2" sx={{ mr: 1 }}>Tes pola</Typography>
        <Typography variant="caption" color="text.secondary">Contoh balasan:</Typography>
        <Button size="small" onClick={() => setText(SAMPLE_NAME_REPLIES.ready)}>Ada nama</Button>
        <Button size="small" onClick={() => setText(SAMPLE_NAME_REPLIES.notRegistered)}>Tidak terdaftar</Button>
        <Button size="small" onClick={() => setText(SAMPLE_NAME_REPLIES.pending)}>Diproses</Button>
        <Button size="small" onClick={() => setText(SAMPLE_NAME_REPLIES.failed)}>Gagal</Button>
      </Box>
      <TextField multiline minRows={2} fullWidth size="small" value={text} onChange={(e) => setText(e.target.value)} placeholder="Tempel balasan cek nama dari OtomaX" />
      <Paper variant="outlined" sx={{ p: 1.5, mt: 1, bgcolor: 'action.hover' }}>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          <CheckChip status={parsed.status} kind="NAME" />
          {parsed.status === 'READY' && <Typography variant="body2">Agen melihat: <b>{parsed.customerName}</b> — Apakah ini benar?</Typography>}
          {parsed.status === 'PENDING' && <Typography variant="body2" color="text.secondary">Belum ada nama — aplikasi menunggu laporan OtomaX</Typography>}
          {(parsed.status === 'NOT_PAYABLE' || parsed.status === 'FAILED') && <Typography variant="body2" color="text.secondary">{parsed.reason}</Typography>}
        </Box>
      </Paper>
    </Box>
  );
}

/** Live result of a BILL biller's patterns on a pasted reply (same parser as the server). */
function PatternTester({ biller }: { biller: Partial<Biller> }) {
  const sample = biller.key === 'TELKOM' ? SAMPLE_BILL_REPLIES.TELKOM : SAMPLE_BILL_REPLIES.PLN_POSTPAID;
  const [text, setText] = useState<string>(sample.ready);
  const parsed = parseBillMessage(biller, text);
  return (
    <Box>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="subtitle2" sx={{ mr: 1 }}>Tes pola</Typography>
        <Typography variant="caption" color="text.secondary">Contoh balasan:</Typography>
        <Button size="small" onClick={() => setText(sample.ready)}>Ada tagihan</Button>
        <Button size="small" onClick={() => setText(sample.notPayable)}>Lunas</Button>
        <Button size="small" onClick={() => setText(sample.pending)}>Diproses</Button>
      </Box>
      <TextField multiline minRows={2} fullWidth size="small" value={text} onChange={(e) => setText(e.target.value)} placeholder="Tempel balasan cek tagihan dari OtomaX" />
      <Paper variant="outlined" sx={{ p: 1.5, mt: 1, bgcolor: 'action.hover' }}>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: parsed.status === 'READY' ? 1 : 0 }}>
          <CheckChip status={parsed.status} />
          {parsed.status !== 'READY' && <Typography variant="body2" color="text.secondary">{parsed.status === 'PENDING' ? 'Belum ada data tagihan — aplikasi menunggu laporan OtomaX' : 'Agen melihat pesan ini, tanpa teks asli'}</Typography>}
        </Box>
        {parsed.status === 'READY' && (
          <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 2, rowGap: 0.25, fontSize: 14 }}>
            <span>Nama</span><b>{parsed.customerName ?? '—'}</b>
            <span>Periode</span><b>{parsed.periode ?? '—'}</b>
            <span>Tagihan</span><b>{fmtRp(parsed.amountDue)}</b>
            <span>Admin supplier</span><b>{fmtRp(parsed.supplierAdmin)}</b>
            <span>Biaya kita</span><b>{fmtRp(biller.ourFee ?? 0)}</b>
            <span>Dibayar agen</span><b>{fmtRp(parsed.amountDue + parsed.supplierAdmin + (biller.ourFee ?? 0))} <Typography component="span" variant="caption" color="text.secondary">+ markup referral</Typography></b>
            {parsed.total !== undefined && parsed.total !== parsed.amountDue + parsed.supplierAdmin && (
              <Typography sx={{ gridColumn: '1 / -1' }} variant="caption" color="warning.main">Total di balasan ({fmtRp(parsed.total)}) ≠ tagihan + admin — periksa pola admin.</Typography>
            )}
          </Box>
        )}
      </Paper>
    </Box>
  );
}

/** Dashboard "Cek tagihan nyata": real OtomaX check, polled while PENDING. */
function RealCheckDialog({ biller, onClose }: { biller: Biller; onClose: () => void }) {
  const qc = useQueryClient();
  const [customerId, setCustomerId] = useState('');
  const [check, setCheck] = useState<BillCheck | null>(null);
  const start = useMutation({
    mutationFn: async () => (await api.post<BillCheck>(`/admin/billers/${biller.id}/check`, { customerId: customerId.trim() })).data,
    onSuccess: (c) => {
      setCheck(c);
      qc.invalidateQueries({ queryKey: ['admin-billers'] });
    },
  });
  useEffect(() => {
    if (!check || check.status !== 'PENDING') return;
    const started = Date.now();
    const t = setInterval(async () => {
      if (Date.now() - started > 45_000) return clearInterval(t);
      const fresh = (await api.get<BillCheck>(`/admin/bill-checks/${check.id}`)).data;
      if (fresh.status !== 'PENDING') {
        clearInterval(t);
        setCheck(fresh);
        qc.invalidateQueries({ queryKey: ['admin-billers'] });
      }
    }, 2000);
    return () => clearInterval(t);
  }, [check, qc]);

  return (
    <ConfirmDialog open title={`${biller.kind === 'NAME' ? 'Cek nama' : 'Cek tagihan'} nyata — ${biller.name}`} confirmLabel="Cek" busy={start.isPending} disabled={!customerId.trim()} error={start.isError ? errMsg(start.error) : null} onClose={onClose} onConfirm={() => start.mutate()} maxWidth="sm">
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        Mengirim <code>{biller.checkCode || '(kode cek kosong)'}</code> ke OtomaX untuk {biller.kind === 'NAME' ? 'satu nomor' : 'satu ID pelanggan'}. Tidak membuat order dan tidak memotong saldo agen.
      </Typography>
      <TextField fullWidth size="small" label={biller.kind === 'NAME' ? 'Nomor HP / akun' : 'ID pelanggan'} value={customerId} onChange={(e) => setCustomerId(e.target.value)} />
      {check && (
        <Paper variant="outlined" sx={{ p: 1.5, mt: 2 }}>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 1 }}>
            <CheckChip status={check.status} kind={biller.kind} />
            <Typography variant="caption" color="text.secondary">refID {`C${check.number}`}{check.status === 'PENDING' && ' · menunggu laporan OtomaX…'}</Typography>
          </Box>
          <Typography variant="caption" color="text.secondary">Balasan asli</Typography>
          <Typography variant="body2" sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', mb: 1 }}>{check.rawMessage ?? '—'}</Typography>
          {check.status === 'READY' && biller.kind === 'NAME' && <Typography variant="body2">Nama: <b>{check.customerName ?? '—'}</b></Typography>}
          {check.status === 'READY' && biller.kind !== 'NAME' && (
            <Typography variant="body2">
              {check.customerName ?? '—'} · {check.periode ?? '—'} · Tagihan <b>{fmtRp(check.amountDue)}</b> · Admin <b>{fmtRp(check.supplierAdmin)}</b>
            </Typography>
          )}
        </Paper>
      )}
    </ConfirmDialog>
  );
}

export default function BillersPage() {
  const canEdit = useCan('PRODUCT');
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Partial<Biller> | null>(null);
  const [checking, setChecking] = useState<Biller | null>(null);
  const list = useQuery({ queryKey: ['admin-billers'], queryFn: async () => (await api.get<Biller[]>('/admin/billers')).data });
  const integrations = useQuery({ queryKey: ['admin-integrations'], queryFn: async () => (await api.get<{ otomax: { enabled: boolean } }>('/admin/integrations')).data });
  const save = useMutation({
    mutationFn: async (b: Partial<Biller>) => {
      const body = {
        key: b.key, name: b.name, kind: b.kind ?? 'BILL', checkCode: b.checkCode ?? '', payCode: b.payCode ?? '', ourFee: Number(b.ourFee ?? 0), validityMinutes: Number(b.validityMinutes ?? 30), isActive: !!b.isActive,
        ...Object.fromEntries(PATTERN_FIELDS.map((f) => [f.key, b[f.key] || null])),
      };
      return b.id ? (await api.put(`/admin/billers/${b.id}`, body)).data : (await api.post('/admin/billers', body)).data;
    },
    onSuccess: () => {
      setEdit(null);
      qc.invalidateQueries({ queryKey: ['admin-billers'] });
    },
  });

  return (
    <Box>
      <PageHeader
        title="Tagihan & Cek Nama"
        subtitle="Via OtomaX. Tagihan: kode cek → tagihan dibaca dengan pola, kode bayar → pembayaran; kunci dipakai di node Cek tagihan. Cek nama: kode cek (mis. CEKDANA) → nama pemilik ditampilkan ke agen sebelum beli; dipasang per segmen."
        actions={<>
          <ExportCsvButton name="biller" columns={BILLER_CSV} rows={list.data ?? []} disabled={!list.data?.length} />
          {canEdit && <Button variant="contained" onClick={() => setEdit({ ...EMPTY })}>Tambah biller</Button>}
        </>}
      />
      {integrations.data && !integrations.data.otomax.enabled && (
        <Alert severity="warning" sx={{ mb: 2 }}>OtomaX belum terhubung di server — cek tagihan belum bisa dipakai agen (lihat Pengaturan → Integrasi).</Alert>
      )}
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead><TableRow>
            <TableCell>Biller</TableCell><TableCell>Jenis</TableCell><TableCell>Kunci</TableCell><TableCell>Kode cek</TableCell><TableCell>Kode bayar</TableCell>
            <TableCell align="right">Biaya kita</TableCell><TableCell align="right">Berlaku</TableCell><TableCell>Status</TableCell><TableCell>Cek terakhir</TableCell><TableCell />
          </TableRow></TableHead>
          <TableBody>
            {(list.data ?? []).map((b) => (
              <TableRow key={b.id} hover>
                <TableCell><b>{b.name}</b></TableCell>
                <TableCell>{KIND_LABEL[b.kind] ?? b.kind}</TableCell>
                <TableCell><code>{b.key}</code></TableCell>
                <TableCell>{b.checkCode ? <code>{b.checkCode}</code> : <Typography variant="body2" color="text.disabled">belum diisi</Typography>}</TableCell>
                <TableCell>{b.payCode ? <code>{b.payCode}</code> : b.kind === 'NAME' ? '—' : <Typography variant="body2" color="text.disabled">belum diisi</Typography>}</TableCell>
                <TableCell align="right">{fmtRp(b.ourFee)}</TableCell>
                <TableCell align="right">{b.validityMinutes} mnt</TableCell>
                <TableCell>
                  {b.usable ? <Chip size="small" color="success" label="Siap" /> : b.isActive ? <Chip size="small" color="warning" label="Aktif, belum siap" /> : <Chip size="small" variant="outlined" label="Nonaktif" />}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {b.lastCheck ? (
                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }} title={b.lastCheck.rawMessage ?? ''}>
                      <CheckChip status={b.lastCheck.status} kind={b.kind} />
                      <Typography variant="caption" color="text.secondary">{new Date(b.lastCheck.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</Typography>
                    </Box>
                  ) : '—'}
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {canEdit && <Button size="small" onClick={() => setChecking(b)} disabled={!b.checkCode}>Cek nyata</Button>}
                  {canEdit && <Button size="small" onClick={() => setEdit(b)}>Edit</Button>}
                </TableCell>
              </TableRow>
            ))}
            {list.data?.length === 0 && <TableRow><TableCell colSpan={10} align="center" sx={{ py: 3, color: 'text.secondary' }}>Belum ada biller</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Paper>

      <ConfirmDialog
        open={!!edit}
        title={edit?.id ? `Edit ${edit.name}` : 'Tambah biller'}
        confirmLabel="Simpan"
        busy={save.isPending}
        disabled={!edit?.key || !edit?.name}
        error={save.isError ? errMsg(save.error) : null}
        onClose={() => { setEdit(null); save.reset(); }}
        onConfirm={() => edit && save.mutate(edit)}
        maxWidth="md"
      >
        {edit && (
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3, mt: 0.5 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5, alignContent: 'start' }}>
              <TextField size="small" label="Nama" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
              <TextField size="small" label="Kunci" value={edit.key ?? ''} onChange={(e) => setEdit({ ...edit, key: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })} helperText={edit.kind === 'NAME' ? 'nama unik biller' : 'dipakai node Cek tagihan'} />
              <TextField select size="small" label="Jenis" value={edit.kind ?? 'BILL'} disabled={!!edit.id} onChange={(e) => setEdit({ ...edit, kind: e.target.value as BillerKind })} sx={{ gridColumn: '1 / -1' }}
                helperText={edit.kind === 'NAME' ? 'Cek nama pemilik nomor sebelum beli (mis. CEKDANA). Pasang di Segmen → "Cek nama sebelum beli".' : 'Tagihan pascabayar: cek lalu bayar.'}>
                <MenuItem value="BILL">Tagihan</MenuItem>
                <MenuItem value="NAME">Cek nama</MenuItem>
              </TextField>
              <TextField size="small" label="Kode cek OtomaX" value={edit.checkCode ?? ''} onChange={(e) => setEdit({ ...edit, checkCode: e.target.value.toUpperCase().trim() })} placeholder={edit.kind === 'NAME' ? 'mis. CEKDANA' : 'mis. CEKPLN'} InputLabelProps={{ shrink: true }} />
              {edit.kind !== 'NAME' && <TextField size="small" label="Kode bayar OtomaX" value={edit.payCode ?? ''} onChange={(e) => setEdit({ ...edit, payCode: e.target.value.toUpperCase().trim() })} placeholder="mis. BYRPLN" InputLabelProps={{ shrink: true }} />}
              {edit.kind !== 'NAME' && <TextField size="small" type="number" label="Biaya kita (Rp)" value={edit.ourFee ?? 0} onChange={(e) => setEdit({ ...edit, ourFee: Number(e.target.value) })} helperText="ditambah ke admin supplier" />}
              <TextField size="small" type="number" label="Hasil cek berlaku (menit)" value={edit.validityMinutes ?? 30} onChange={(e) => setEdit({ ...edit, validityMinutes: Number(e.target.value) })} />
              <FormControlLabel sx={{ gridColumn: '1 / -1' }} control={<Switch checked={!!edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />} label={edit.kind === 'NAME' ? 'Aktif (butuh kode cek)' : 'Aktif (butuh kode cek + kode bayar)'} />
              <Divider sx={{ gridColumn: '1 / -1' }} />
              <Typography variant="subtitle2" sx={{ gridColumn: '1 / -1' }}>Pola balasan (regex, 1 grup tangkap; kosong = bawaan)</Typography>
              {PATTERN_FIELDS.filter((f) => edit.kind !== 'NAME' || NAME_PATTERN_KEYS.includes(f.key)).map((f) => (
                <TextField
                  key={f.key}
                  size="small"
                  label={(edit.kind === 'NAME' && NAME_PATTERN_LABEL[f.key]) || f.label}
                  value={edit[f.key] ?? ''}
                  onChange={(e) => setEdit({ ...edit, [f.key]: e.target.value })}
                  placeholder={edit.kind === 'NAME' ? DEFAULT_NAME_PATTERNS[f.key as keyof typeof DEFAULT_NAME_PATTERNS] : DEFAULT_BILL_PATTERNS[f.key]}
                  InputLabelProps={{ shrink: true }}
                  inputProps={{ style: { fontFamily: 'monospace', fontSize: 12 } }}
                  sx={{ gridColumn: '1 / -1' }}
                />
              ))}
            </Box>
            {edit.kind === 'NAME' ? <NamePatternTester biller={edit} /> : <PatternTester biller={edit} />}
          </Box>
        )}
      </ConfirmDialog>
      {checking && <RealCheckDialog biller={checking} onClose={() => setChecking(null)} />}
    </Box>
  );
}
