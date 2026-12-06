import { ArrowDownward, ArrowUpward, Delete } from '@mui/icons-material';
import { Alert, Box, Button, FormControlLabel, Grid, IconButton, MenuItem, Paper, Select, Switch, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PROVIDERS } from 'pulsa-juan-common';
import { useEffect, useState } from 'react';

import { api, errMsg } from '../api';
import { useRole } from '../auth/useSession';
import { PageHeader } from '../components/common';
import { IntegrationsCard } from '../components/IntegrationsCard';
import { MediaDropZone } from '../components/DropZone';
import { QrisCard } from '../components/QrisCard';

interface Config {
  appName: string; csWhatsapp: string; csFinanceWhatsapp: string; csTelegram: string; topUpMin: number; topUpMax: number; topUpExpiryHours: number;
  briAccountNumber: string; briAccountName: string; bcaAccountNumber: string; bcaAccountName: string; mandiriAccountNumber: string; mandiriAccountName: string; minAppVersion: string; appDownloadUrl: string; banners: { imageUrl: string; linkUrl?: string }[]; maxReferralMarkup: number; requirePurchasePin: boolean; qrisMaxAmount: number;
}
interface Prefix { id: string; prefix: string; provider: string; isActive: boolean }

export default function SettingsPage() {
  const role = useRole();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-config'], queryFn: async () => (await api.get<Config>('/admin/config')).data });
  const [form, setForm] = useState<Config | null>(null);
  useEffect(() => { if (q.data) setForm(q.data); }, [q.data]);
  const save = useMutation({ mutationFn: async () => (await api.put('/admin/config', { ...form, topUpMin: Number(form!.topUpMin), topUpMax: Number(form!.topUpMax), topUpExpiryHours: Number(form!.topUpExpiryHours), qrisMaxAmount: Number(form!.qrisMaxAmount) })).data, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-config'] }) });
  const prefixes = useQuery({ queryKey: ['admin-prefixes'], queryFn: async () => (await api.get<{ prefixes: Prefix[] }>('/admin/provider-prefixes')).data.prefixes });
  const [newPrefix, setNewPrefix] = useState({ prefix: '', provider: 'TELKOMSEL' });
  const addPrefix = useMutation({ mutationFn: async () => (await api.post('/admin/provider-prefixes', newPrefix)).data, onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-prefixes'] }); setNewPrefix({ prefix: '', provider: 'TELKOMSEL' }); } });
  const delPrefix = useMutation({ mutationFn: async (id: string) => api.delete(`/admin/provider-prefixes/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-prefixes'] }) });
  const canEdit = role !== 'STAFF';
  // bank accounts ("atas nama" = the PT name) and QRIS: superadmin only (meeting 5 Dec 2026)
  const isOwner = role === 'OWNER';
  if (!form) return null;
  const f = (k: keyof Config, editable = canEdit) => ({ value: String(form[k] ?? ''), onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value }), size: 'small' as const, fullWidth: true, disabled: !editable });
  const moveBanner = (i: number, d: number) => { const b = [...form.banners]; const j = i + d; if (j < 0 || j >= b.length) return; [b[i], b[j]] = [b[j], b[i]]; setForm({ ...form, banners: b }); };

  return (
    <Box>
      <PageHeader title="Pengaturan" subtitle="Rekening bank tujuan top up, kontak CS, batas top up, banner beranda dan prefix operator." actions={canEdit && <Button variant="contained" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Menyimpan...' : 'Simpan pengaturan'}</Button>} />
      {save.isSuccess && <Alert severity="success" sx={{ mb: 2 }}>Tersimpan.</Alert>}
      {save.isError && <Alert severity="error" sx={{ mb: 2 }}>{errMsg(save.error)}</Alert>}
      <Grid container spacing={2}>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1.5 }}>Rekening tujuan top up</Typography>
            {!isOwner && <Alert severity="info" sx={{ mb: 1.5 }}>Hanya superadmin (OWNER) yang bisa mengubah rekening dan QRIS.</Alert>}
            <Grid container spacing={1.5}>
              <Grid item xs={6}><TextField label="No. rekening BRI" {...f('briAccountNumber', isOwner)} /></Grid>
              <Grid item xs={6}><TextField label="Atas nama (BRI)" {...f('briAccountName', isOwner)} /></Grid>
              <Grid item xs={6}><TextField label="No. rekening BCA" {...f('bcaAccountNumber', isOwner)} /></Grid>
              <Grid item xs={6}><TextField label="Atas nama (BCA)" {...f('bcaAccountName', isOwner)} /></Grid>
              <Grid item xs={6}><TextField label="No. rekening Mandiri" helperText="Muncul di aplikasi versi 1.3.0 ke atas" {...f('mandiriAccountNumber', isOwner)} /></Grid>
              <Grid item xs={6}><TextField label="Atas nama (Mandiri)" {...f('mandiriAccountName', isOwner)} /></Grid>
              <Grid item xs={6}><TextField label="Maks top up via QRIS (Rp)" type="number" helperText="Di atas nominal ini opsi QRIS tidak tersedia" {...f('qrisMaxAmount', isOwner)} /></Grid>
            </Grid>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mt: 3, mb: 1.5 }}>Customer service & aplikasi</Typography>
            <Grid container spacing={1.5}>
              <Grid item xs={6}><TextField label="Nama aplikasi" {...f('appName')} /></Grid>
              <Grid item xs={6}><TextField label="WA CS Komplain" {...f('csWhatsapp')} /></Grid>
              <Grid item xs={6}><TextField label="WA CS Finance (top up)" helperText="Hanya untuk konfirmasi transfer top up; kosong = CS Komplain" {...f('csFinanceWhatsapp')} /></Grid>
              <Grid item xs={6}><TextField label="Telegram CS (username)" {...f('csTelegram')} /></Grid>
              <Grid item xs={4}><TextField label="Top up min (Rp)" type="number" {...f('topUpMin')} /></Grid>
              <Grid item xs={4}><TextField label="Top up maks (Rp)" type="number" {...f('topUpMax')} /></Grid>
              <Grid item xs={4}><TextField label="Kedaluwarsa (jam)" type="number" {...f('topUpExpiryHours')} /></Grid>
            </Grid>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mt: 3, mb: 1.5 }}>Update aplikasi</Typography>
            <Grid container spacing={1.5}>
              <Grid item xs={5}><TextField label="Versi aplikasi minimal" placeholder="mis. 1.3.0" helperText="Kosong = tidak dipaksa update" {...f('minAppVersion')} /></Grid>
              <Grid item xs={7}><TextField label="Link download aplikasi" helperText="Dibuka dari dialog 'Perbarui aplikasi'" {...f('appDownloadUrl')} /></Grid>
            </Grid>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              Aplikasi di bawah versi minimal tidak bisa dipakai sampai diperbarui. Versi 1.3.0 ke atas menampilkan dialog dengan tombol update; versi 1.2.0 dan lebih lama hanya menampilkan pesan error berisi link ini.
            </Typography>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mt: 3, mb: 0.5 }}>Keamanan transaksi</Typography>
            <FormControlLabel
              control={<Switch checked={!!form.requirePurchasePin} disabled={!canEdit} onChange={(e) => setForm({ ...form, requirePurchasePin: e.target.checked })} />}
              label="Wajib PIN untuk setiap transaksi"
            />
            <Typography variant="body2" color="text.secondary">
              Aplikasi Murah Kuota versi baru selalu meminta PIN sebelum membayar. Nyalakan ini setelah semua agen memakai versi baru: aplikasi lama tidak mengirim PIN, jadi transaksinya akan ditolak.
            </Typography>
          </Paper>
        </Grid>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 2 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1.5 }}>Banner beranda (carousel, geser tiap 2 detik)</Typography>
            {form.banners.map((b, i) => (
              <Box key={i} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                <img src={b.imageUrl} alt="" style={{ width: 96, height: 54, objectFit: 'cover', borderRadius: 6 }} />
                <TextField size="small" placeholder="Link (opsional)" value={b.linkUrl ?? ''} onChange={(e) => { const bs = [...form.banners]; bs[i] = { ...b, linkUrl: e.target.value }; setForm({ ...form, banners: bs }); }} sx={{ flex: 1 }} disabled={!canEdit} />
                <IconButton size="small" onClick={() => moveBanner(i, -1)} disabled={!canEdit}><ArrowUpward fontSize="small" /></IconButton>
                <IconButton size="small" onClick={() => moveBanner(i, 1)} disabled={!canEdit}><ArrowDownward fontSize="small" /></IconButton>
                <IconButton size="small" color="error" onClick={() => setForm({ ...form, banners: form.banners.filter((_, j) => j !== i) })} disabled={!canEdit}><Delete fontSize="small" /></IconButton>
              </Box>
            ))}
            {canEdit && <MediaDropZone folder="banners" multiple onUploaded={(urls) => setForm({ ...form, banners: [...form.banners, ...urls.map((imageUrl) => ({ imageUrl }))] })} />}
            <Typography variant="caption" color="text.secondary">Rasio 16:9 disarankan. Jangan lupa tekan "Simpan pengaturan".</Typography>
          </Paper>
        </Grid>
        <Grid item xs={12}>
          <QrisCard canEdit={isOwner} />
        </Grid>
        <Grid item xs={12}>
          <Paper sx={{ p: 2 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1.5 }}>Prefix operator (deteksi otomatis nomor HP)</Typography>
            {canEdit && (
              <Box sx={{ display: 'flex', gap: 1, mb: 1.5 }}>
                <TextField size="small" label="Prefix (mis. 0812)" value={newPrefix.prefix} onChange={(e) => setNewPrefix({ ...newPrefix, prefix: e.target.value.replace(/\D/g, '') })} />
                <Select size="small" value={newPrefix.provider} onChange={(e) => setNewPrefix({ ...newPrefix, provider: e.target.value })}>{PROVIDERS.map((p) => <MenuItem key={p} value={p}>{p}</MenuItem>)}</Select>
                <Button variant="outlined" onClick={() => addPrefix.mutate()} disabled={newPrefix.prefix.length < 4}>Tambah</Button>
                {addPrefix.isError && <Typography color="error" variant="body2" sx={{ alignSelf: 'center' }}>{errMsg(addPrefix.error)}</Typography>}
              </Box>
            )}
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
              {PROVIDERS.map((prov) => (
                <Box key={prov} sx={{ minWidth: 140 }}>
                  <Typography variant="subtitle2">{prov}</Typography>
                  <Table size="small"><TableHead><TableRow><TableCell>Prefix</TableCell><TableCell /></TableRow></TableHead><TableBody>
                    {(prefixes.data ?? []).filter((p) => p.provider === prov).map((p) => (
                      <TableRow key={p.id}><TableCell>{p.prefix}</TableCell><TableCell align="right" sx={{ p: 0 }}>{canEdit && <IconButton size="small" onClick={() => delPrefix.mutate(p.id)}><Delete fontSize="inherit" /></IconButton>}</TableCell></TableRow>
                    ))}
                  </TableBody></Table>
                </Box>
              ))}
            </Box>
          </Paper>
        </Grid>
      </Grid>
      <Box sx={{ mt: 2 }}>
        <IntegrationsCard canTest={canEdit} />
      </Box>
    </Box>
  );
}
