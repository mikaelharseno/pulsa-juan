import { Box, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { ReactNode, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';

import { AdminRoleName, AdminSession, api } from './api';

import { rolesAllow, useSession } from './auth/useSession';
import AdminsPage from './pages/AdminsPage';
import LoginPage from './pages/LoginPage';
import AgentDetailPage from './pages/AgentDetailPage';
import AgentsPage from './pages/AgentsPage';
import BillersPage from './pages/BillersPage';
import IntegrationStatusPage from './pages/IntegrationStatusPage';
import HargaAgenPage from './pages/HargaAgenPage';
import KomisiPage from './pages/KomisiPage';
import KycPage from './pages/KycPage';
import MitraPage from './pages/MitraPage';
import PackagesPage from './pages/PackagesPage';
import ProductUpdaterPage from './pages/ProductUpdaterPage';
import SegmentsPage from './pages/SegmentsPage';
import SettingsPage from './pages/SettingsPage';
import TopUpsPage from './pages/TopUpsPage';
import TransfersPage from './pages/TransfersPage';
import TransactionsPage from './pages/TransactionsPage';
import TreeEditorPage from './pages/tree/TreeEditorPage';
import Shell, { NAV_ITEMS } from './Shell';

/** Render ``children`` only for an admin whose roles allow ``roles``; others see "Tidak ada akses". */
function Guard({ roles, children }: { roles: AdminRoleName[]; children: ReactNode }) {
  const mine = useSession((s) => s.session?.admin.roles);
  if (rolesAllow(mine, roles)) return <>{children}</>;
  return (
    <Box sx={{ py: 8, textAlign: 'center' }}>
      <Typography variant="h6" sx={{ fontWeight: 800 }}>Tidak ada akses</Typography>
      <Typography color="text.secondary">Role akun Anda tidak mencakup halaman ini. Minta superadmin menambah role di Kelola Admin.</Typography>
    </Box>
  );
}

/** Roles of the sidebar page that owns ``path``. */
const rolesOf = (path: string) => NAV_ITEMS.find((i) => i.to === path)!.roles;

export default function App() {
  const session = useSession((s) => s.session);
  const setAdmin = useSession((s) => s.setAdmin);
  // refresh name + roles on every load, so a role change made in Kelola Admin shows without a new login
  const me = useQuery({
    queryKey: ['me', session?.token],
    enabled: !!session,
    queryFn: async () => (await api.get<{ admin: AdminSession['admin'] }>('/admin/me')).data.admin,
  });
  useEffect(() => {
    if (me.data) setAdmin(me.data);
  }, [me.data, setAdmin]);
  if (!session) return <LoginPage />;
  const home = NAV_ITEMS.find((i) => rolesAllow(session.admin.roles, i.roles))?.to ?? '/no-access';
  const g = (path: string, el: ReactNode) => <Guard roles={rolesOf(path)}>{el}</Guard>;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to={home} replace />} />
        <Route path="/topups" element={g('/topups', <TopUpsPage />)} />
        <Route path="/transactions" element={g('/transactions', <TransactionsPage />)} />
        <Route path="/agents" element={g('/agents', <AgentsPage />)} />
        <Route path="/agents/:id" element={g('/agents', <AgentDetailPage />)} />
        <Route path="/mitra" element={g('/mitra', <MitraPage />)} />
        <Route path="/transfers" element={g('/transfers', <TransfersPage />)} />
        <Route path="/verifikasi" element={g('/verifikasi', <KycPage />)} />
        <Route path="/harga-agen" element={g('/harga-agen', <HargaAgenPage />)} />
        <Route path="/komisi" element={g('/komisi', <KomisiPage />)} />
        <Route path="/segments" element={g('/segments', <SegmentsPage />)} />
        <Route path="/segments/:id/tree" element={g('/segments', <TreeEditorPage />)} />
        <Route path="/packages" element={g('/packages', <PackagesPage />)} />
        <Route path="/billers" element={g('/billers', <BillersPage />)} />
        <Route path="/integration-status" element={g('/integration-status', <IntegrationStatusPage />)} />
        <Route path="/product-updater" element={g('/product-updater', <ProductUpdaterPage />)} />
        <Route path="/settings" element={g('/settings', <SettingsPage />)} />
        <Route path="/admins" element={g('/admins', <AdminsPage />)} />
        <Route path="/no-access" element={<Guard roles={[]}>{null}</Guard>} />
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
  );
}
