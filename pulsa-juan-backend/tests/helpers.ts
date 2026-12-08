import request from 'supertest';

import app from '../src/app';
import { prisma } from '../prisma/client';
import { seed } from '../prisma/seed';

export { app, prisma, request };

/** Wipes every table and re-seeds. */
export async function resetDb() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE "AdminAuditLog","AgentMarkupCommision","SaldoLedger","Transaction","TopUpOrder","PhoneVerification","ProductUpdate","BillCheck","Biller",
    "AgentPackageOverride","Agent","AdminUser","SegmentTreeVersion","Segment","Package","ProviderPrefix","StoreConfig","QrisCode" RESTART IDENTITY CASCADE
  `);
  await seed();
}

/** Legacy role names used by older tests, mapped to the multi-role set the migration gives them. */
const LEGACY_ROLES = { ADMIN: ['TOPUP', 'FINANCE', 'PRODUCT', 'HARGA'], STAFF: [] } as const;

type Role = 'SUPERADMIN' | 'TOPUP' | 'FINANCE' | 'PRODUCT' | 'HARGA';

/**
 * Admin JWT for tests. 'OWNER' logs in as the seeded SUPERADMIN; 'ADMIN' / 'STAFF' or a list of roles
 * creates (or reuses) an admin holding exactly those roles.
 */
export async function adminToken(role: 'OWNER' | 'ADMIN' | 'STAFF' | Role[] = 'OWNER') {
  if (role !== 'OWNER') {
    const roles = (Array.isArray(role) ? role : LEGACY_ROLES[role]) as Role[];
    const bcrypt = await import('bcrypt');
    const email = (Array.isArray(role) ? role.join('-') || 'none' : role).toLowerCase() + '@test.local';
    await prisma.adminUser.upsert({
      where: { email },
      update: { roles },
      create: { email, name: email.split('@')[0], roles, passwordHash: await bcrypt.hash('pass1234', 4) },
    });
    const res = await request(app).post('/api/admin/login').send({ email, password: 'pass1234' });
    return res.body.token as string;
  }
  const res = await request(app).post('/api/admin/login').send({ email: 'admin@pulsajuan.local', password: 'admin123' });
  if (!res.body.token) throw new Error('admin login failed: ' + JSON.stringify(res.body));
  return res.body.token as string;
}

export const TEST_PIN = '482915';

/** OTP request → verify (OTP_DEBUG returns the code) → otpTicket. */
export async function otpTicket(phone: string, purpose: 'REGISTER' | 'RESET_PIN' | 'VERIFY_PHONE' = 'REGISTER') {
  const sent = await request(app).post('/api/agent/auth/otp/request').send({ phone, purpose });
  if (sent.status !== 200) throw new Error('otp request failed: ' + JSON.stringify(sent.body));
  const verified = await request(app).post('/api/agent/auth/otp/verify').send({ phone, purpose, code: sent.body.debugCode });
  if (verified.status !== 200) throw new Error(`otp verify failed (${verified.status}): ` + JSON.stringify(verified.body) + verified.text);
  return verified.body.otpTicket as string;
}

let phoneSeq = 1000;
export const nextPhone = () => `0812${String(++phoneSeq).padStart(8, '0')}`;

export async function registerAgent(name: string, referralCode?: string) {
  const phone = nextPhone();
  const res = await request(app)
    .post('/api/agent/auth/register')
    .send({ otpTicket: await otpTicket(phone), name, pin: TEST_PIN, email: `${name.toLowerCase()}${phoneSeq}@test.local`, password: 'secret123', referralCode });
  if (res.status !== 201) throw new Error('register failed: ' + JSON.stringify(res.body));
  return { token: res.body.token as string, phone, agent: res.body.agent as { id: string; commisionUniqueId: string } };
}

export async function giveSaldo(agentId: string, amount: number) {
  const token = await adminToken();
  const res = await request(app).post(`/api/admin/agents/${agentId}/adjust-saldo`).set('Authorization', 'Bearer ' + token).send({ delta: amount, note: 'test' });
  if (res.status !== 200) throw new Error(`adjust failed (${res.status}): ` + res.text);
}

export const auth = (token: string) => ({ Authorization: 'Bearer ' + token });

/** Harga Agen / Komisi sheet: sets a package's default (no agentId) or one agent's override (null removes it). */
export async function setPricing(field: 'hargaAgen' | 'commission', packageId: string, value: number | null, agentId?: string) {
  const token = await adminToken();
  const res = await request(app).put('/api/admin/pricing').set('Authorization', 'Bearer ' + token).send({ agentId, field, rows: [{ packageId, value }] });
  if (res.status !== 200) throw new Error('pricing failed: ' + JSON.stringify(res.body));
  return res.body;
}
