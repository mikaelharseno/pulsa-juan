import { AccountTree, AdminPanelSettings, CreditCard, Percent, Sell, ElectricBolt, Group, Hub, Inventory2, Logout, Menu as MenuIcon, ReceiptLong, Settings, SwapHoriz, SyncAlt, UploadFile, VerifiedUser } from '@mui/icons-material';
import { AppBar, Box, Chip, Divider, Drawer, IconButton, List, ListItemButton, ListItemIcon, ListItemText, ListSubheader, Toolbar, Typography, useMediaQuery } from '@mui/material';
import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';

import { AdminRoleName } from './api';
import { rolesAllow, useSession } from './auth/useSession';

// NAV_ITEMS + groups pattern from terbebas prodpanel, but each item is its own
// page and routed by URL (deep-linkable, back button works).
/**
 * Tuple of every sidebar page with the roles that may open it (SUPERADMIN always may; an empty list
 * means SUPERADMIN only). The API refuses the same roles, so hiding an item is only a convenience.
 */
export const NAV_ITEMS: { key: string; label: string; to: string; group: string; icon: JSX.Element; roles: AdminRoleName[] }[] = [
  { key: 'topups', label: 'Top Up Saldo', to: '/topups', group: 'Operasional', icon: <CreditCard fontSize="small" />, roles: ['TOPUP', 'FINANCE'] },
  { key: 'transactions', label: 'Order Isi Pulsa', to: '/transactions', group: 'Operasional', icon: <ReceiptLong fontSize="small" />, roles: ['TOPUP', 'FINANCE'] },
  { key: 'agents', label: 'Daftar Agen', to: '/agents', group: 'Mitra', icon: <Group fontSize="small" />, roles: ['TOPUP', 'FINANCE'] },
  { key: 'mitra', label: 'Referral', to: '/mitra', group: 'Mitra', icon: <Hub fontSize="small" />, roles: ['FINANCE'] },
  { key: 'transfers', label: 'Transfer Saldo', to: '/transfers', group: 'Mitra', icon: <SwapHoriz fontSize="small" />, roles: ['FINANCE'] },
  { key: 'verifikasi', label: 'Verifikasi Identitas', to: '/verifikasi', group: 'Mitra', icon: <VerifiedUser fontSize="small" />, roles: ['FINANCE'] },
  { key: 'harga-agen', label: 'Harga Agen', to: '/harga-agen', group: 'Harga', icon: <Sell fontSize="small" />, roles: ['HARGA'] },
  { key: 'komisi', label: 'Komisi', to: '/komisi', group: 'Harga', icon: <Percent fontSize="small" />, roles: ['HARGA'] },
  { key: 'segments', label: 'Segmen & Alur', to: '/segments', group: 'Katalog', icon: <AccountTree fontSize="small" />, roles: ['PRODUCT'] },
  { key: 'packages', label: 'Paket', to: '/packages', group: 'Katalog', icon: <Inventory2 fontSize="small" />, roles: ['PRODUCT'] },
  { key: 'billers', label: 'Tagihan & Cek Nama', to: '/billers', group: 'Katalog', icon: <ElectricBolt fontSize="small" />, roles: ['PRODUCT'] },
  { key: 'integration-status', label: 'Status Integrasi', to: '/integration-status', group: 'Katalog', icon: <SyncAlt fontSize="small" />, roles: ['PRODUCT'] },
  { key: 'product-updater', label: 'Product Updater', to: '/product-updater', group: 'Katalog', icon: <UploadFile fontSize="small" />, roles: ['PRODUCT'] },
  { key: 'settings', label: 'Pengaturan', to: '/settings', group: 'Toko', icon: <Settings fontSize="small" />, roles: [] },
  { key: 'admins', label: 'Kelola Admin', to: '/admins', group: 'Toko', icon: <AdminPanelSettings fontSize="small" />, roles: [] },
];
const NAV_GROUPS = ['Operasional', 'Mitra', 'Harga', 'Katalog', 'Toko'];
const SIDEBAR = 220;
const HEADER = 60;

export default function Shell() {
  const wide = useMediaQuery('(min-width:960px)');
  const [open, setOpen] = useState(false);
  const session = useSession((s) => s.session)!;
  const signOut = useSession((s) => s.signOut);
  const location = useLocation();
  const roles = session.admin.roles ?? [];
  const items = NAV_ITEMS.filter((i) => rolesAllow(roles, i.roles));

  const nav = (
    <Box sx={{ width: SIDEBAR, pt: 1 }}>
      {NAV_GROUPS.filter((g) => items.some((i) => i.group === g)).map((g) => (
        <List key={g} dense subheader={<ListSubheader sx={{ lineHeight: '28px', fontSize: 11, letterSpacing: 1, color: 'text.secondary' }}>{g.toUpperCase()}</ListSubheader>}>
          {items.filter((i) => i.group === g).map((i) => (
            <ListItemButton
              key={i.key}
              component={NavLink}
              to={i.to}
              selected={location.pathname.startsWith(i.to)}
              onClick={() => setOpen(false)}
              sx={{ mx: 1, borderRadius: 1, '&.Mui-selected': { bgcolor: 'rgba(30,156,143,0.12)', color: 'primary.dark' } }}
            >
              <ListItemIcon sx={{ minWidth: 34, color: 'inherit' }}>{i.icon}</ListItemIcon>
              <ListItemText primary={i.label} primaryTypographyProps={{ fontWeight: 600 }} />
            </ListItemButton>
          ))}
        </List>
      ))}
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <AppBar position="fixed" elevation={0} sx={{ height: HEADER, justifyContent: 'center', zIndex: (t) => t.zIndex.drawer + 1 }}>
        <Toolbar sx={{ minHeight: HEADER }}>
          {!wide && (
            <IconButton color="inherit" edge="start" onClick={() => setOpen(true)} sx={{ mr: 1 }}>
              <MenuIcon />
            </IconButton>
          )}
          <Typography variant="h6" sx={{ fontWeight: 800, flex: 1 }}>
            Murah Kuota · Dashboard
          </Typography>
          <Typography variant="body2" sx={{ mr: 1, opacity: 0.9, display: { xs: 'none', sm: 'block' } }}>
            {session.admin.email}
          </Typography>
          {roles.map((r) => (
            <Chip key={r} size="small" label={r} sx={{ mr: 0.5, bgcolor: 'rgba(255,255,255,0.18)', color: 'inherit', fontWeight: 700, fontSize: 11 }} />
          ))}
          <IconButton color="inherit" onClick={signOut} title="Keluar">
            <Logout />
          </IconButton>
        </Toolbar>
      </AppBar>
      {wide ? (
        <Box component="nav" sx={{ width: SIDEBAR, flexShrink: 0, borderRight: '1px solid #E3E9EA', bgcolor: '#fff', position: 'fixed', top: HEADER, bottom: 0, overflowY: 'auto' }}>
          {nav}
        </Box>
      ) : (
        <Drawer open={open} onClose={() => setOpen(false)}>
          <Toolbar sx={{ minHeight: HEADER }} />
          <Divider />
          {nav}
        </Drawer>
      )}
      <Box component="main" sx={{ flex: 1, ml: wide ? `${SIDEBAR}px` : 0, mt: `${HEADER}px`, p: { xs: 2, md: 3 }, minWidth: 0 }}>
        <Outlet />
      </Box>
    </Box>
  );
}
