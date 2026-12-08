import { Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Paper, Stack, Switch, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ADMIN_ROLES, AdminRoleName, api, errMsg, fmtDate } from '../api';
import { useSession } from '../auth/useSession';
import { PageHeader } from '../components/common';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { CsvColumn, csvDate } from '../lib/exportCsv';

interface AdminRow {
  id: string;
  email: string;
  name: string;
  roles: AdminRoleName[];
  status: 'ACTIVE' | 'DISABLED';
  createdAt: string;
  updatedAt: string;
}

/** Tuple of every Kelola Admin CSV column. */
const ADMIN_CSV: CsvColumn<AdminRow>[] = [
  { header: 'Nama', value: (a) => a.name },
  { header: 'Email', value: (a) => a.email },
  { header: 'Role', value: (a) => a.roles.join(' ') },
  { header: 'Status', value: (a) => (a.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif') },
  { header: 'Dibuat', value: (a) => csvDate(a.createdAt) },
];

/** Form state of the create/edit dialog; ``id`` is null when creating. */
interface AdminForm {
  id: string | null;
  name: string;
  email: string;
  roles: AdminRoleName[];
  password: string;
  status: 'ACTIVE' | 'DISABLED';
}

const EMPTY_FORM: AdminForm = { id: null, name: '', email: '', roles: [], password: '', status: 'ACTIVE' };

/** Kelola Admin (SUPERADMIN only): admin accounts, the roles each holds, password resets and disabling. */
export default function AdminsPage() {
  const qc = useQueryClient();
  const myId = useSession((s) => s.session?.admin.id);
  const list = useQuery({ queryKey: ['admin-admins'], queryFn: async () => (await api.get<{ admins: AdminRow[] }>('/admin/admins')).data.admins });
  const [form, setForm] = useState<AdminForm | null>(null);

  const save = useMutation({
    mutationFn: async (f: AdminForm) => {
      if (!f.id) return (await api.post('/admin/admins', { name: f.name, email: f.email, roles: f.roles, password: f.password })).data;
      return (await api.put(`/admin/admins/${f.id}`, { name: f.name, roles: f.roles, status: f.status, ...(f.password ? { password: f.password } : {}) })).data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-admins'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      setForm(null);
    },
  });

  const open = (f: AdminForm) => {
    save.reset();
    setForm(f);
  };
  const toggleRole = (r: AdminRoleName) =>
    setForm((f) => (f ? { ...f, roles: f.roles.includes(r) ? f.roles.filter((x) => x !== r) : [...f.roles, r] } : f));
  const formError = (f: AdminForm) => {
    if (f.name.trim().length < 2) return 'Nama minimal 2 huruf';
    if (!f.id && !/^\S+@\S+\.\S+$/.test(f.email.trim())) return 'Email tidak valid';
    if (f.status === 'ACTIVE' && f.roles.length === 0) return 'Pilih minimal satu role';
    if (!f.id && f.password.length < 8) return 'Password minimal 8 karakter';
    if (f.id && f.password && f.password.length < 8) return 'Password baru minimal 8 karakter';
    return null;
  };
  const rows = list.data ?? [];

  return (
    <Box>
      <PageHeader
        title="Kelola Admin"
        subtitle="Satu admin bisa punya beberapa role. Perubahan role langsung berlaku tanpa login ulang."
        actions={
          <>
            <ExportCsvButton name="admin" columns={ADMIN_CSV} rows={rows} disabled={!rows.length} />
            <Button variant="contained" onClick={() => open(EMPTY_FORM)}>Tambah admin</Button>
          </>
        }
      />
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Nama</TableCell>
              <TableCell>Email</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Dibuat</TableCell>
              <TableCell align="right">Aksi</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((a) => (
              <TableRow key={a.id} hover sx={{ opacity: a.status === 'ACTIVE' ? 1 : 0.55 }}>
                <TableCell sx={{ fontWeight: 700 }}>
                  {a.name}
                  {a.id === myId ? <Typography component="span" variant="caption" color="text.secondary"> (Anda)</Typography> : null}
                </TableCell>
                <TableCell>{a.email}</TableCell>
                <TableCell>
                  <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                    {a.roles.length ? a.roles.map((r) => <Chip key={r} size="small" label={r} color={r === 'SUPERADMIN' ? 'primary' : 'default'} />) : <Typography variant="caption" color="text.secondary">Tanpa role</Typography>}
                  </Stack>
                </TableCell>
                <TableCell>{a.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif'}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(a.createdAt)}</TableCell>
                <TableCell align="right">
                  <Button size="small" onClick={() => open({ id: a.id, name: a.name, email: a.email, roles: a.roles, password: '', status: a.status })}>Ubah</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Paper>

      <Dialog open={!!form} onClose={save.isPending ? undefined : () => setForm(null)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ fontWeight: 700 }}>{form?.id ? `Ubah admin ${form.email}` : 'Tambah admin'}</DialogTitle>
        {form && (
          <DialogContent dividers>
            <Stack spacing={2}>
              <TextField label="Nama" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              {!form.id && <TextField label="Email (untuk login)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.5 }}>Role</Typography>
                {ADMIN_ROLES.map((r) => (
                  <FormControlLabel
                    key={r.role}
                    sx={{ display: 'flex', alignItems: 'flex-start', mb: 0.5 }}
                    control={<Checkbox size="small" checked={form.roles.includes(r.role)} onChange={() => toggleRole(r.role)} sx={{ pt: 0.25 }} />}
                    label={
                      <Box>
                        <Typography variant="body2" sx={{ fontWeight: 700 }}>{r.label}</Typography>
                        <Typography variant="caption" color="text.secondary">{r.hint}</Typography>
                      </Box>
                    }
                  />
                ))}
              </Box>
              <TextField
                label={form.id ? 'Password baru (kosongkan jika tidak diganti)' : 'Password awal'}
                type="password"
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                helperText="Minimal 8 karakter. Berikan ke admin tersebut lewat jalur pribadi."
              />
              {form.id && (
                <FormControlLabel
                  control={<Switch checked={form.status === 'ACTIVE'} onChange={(e) => setForm({ ...form, status: e.target.checked ? 'ACTIVE' : 'DISABLED' })} />}
                  label={form.status === 'ACTIVE' ? 'Aktif' : 'Nonaktif (tidak bisa login, sesi berjalan langsung berhenti)'}
                />
              )}
              {formError(form) && <Alert severity="info">{formError(form)}</Alert>}
              {save.isError && <Alert severity="error">{errMsg(save.error)}</Alert>}
            </Stack>
          </DialogContent>
        )}
        <DialogActions>
          <Button onClick={() => setForm(null)} disabled={save.isPending}>Batal</Button>
          <Button variant="contained" disabled={!form || !!formError(form) || save.isPending} onClick={() => form && save.mutate(form)}>
            {save.isPending ? 'Menyimpan…' : 'Simpan'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
