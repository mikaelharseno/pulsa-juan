import jwt from 'jsonwebtoken';

import { adminToken, app, auth, giveSaldo, nextPhone, otpTicket, prisma, registerAgent, request, resetDb, TEST_PIN } from './helpers';

// Meeting 5 Dec 2026 (roles updated 7 Dec): SUPERADMIN-only settings, HARGA prices, Butuh Ditagih, sign-in by phone status,
// one phone per account, the PIN lockout, transfer notes in the ledger.

beforeAll(async () => {
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

const pinLogin = (phone: string, pin: string) => request(app).post('/api/agent/auth/login/pin').send({ phone, pin });
let idem = 0;
const nextIdem = () => `m1205-${++idem}-${Date.now()}`;

describe('SUPERADMIN-only settings; HARGA prices', () => {
  it('an admin without SUPERADMIN cannot change settings, bank accounts, the QRIS max or QRIS codes', async () => {
    const admin = await adminToken('ADMIN');
    const owner = await adminToken();
    expect((await request(app).put('/api/admin/config').set(auth(admin)).send({ briAccountName: 'PT LAIN' })).status).toBe(403);
    expect((await request(app).put('/api/admin/config').set(auth(admin)).send({ csWhatsapp: '6281200000001' })).status).toBe(403);
    expect((await request(app).get('/api/admin/config').set(auth(admin))).status).toBe(403);
    expect((await request(app).post('/api/admin/qris').set(auth(admin)).send({ label: 'X', imageUrl: 'http://x/q.png' })).status).toBe(403);

    // the dashboard sends the whole form back: unchanged values pass
    const cfg = (await request(app).get('/api/admin/config').set(auth(owner))).body;
    expect((await request(app).put('/api/admin/config').set(auth(owner)).send({ briAccountName: cfg.briAccountName, csTelegram: 'cs_mk' })).status).toBe(200);
    expect((await request(app).put('/api/admin/config').set(auth(owner)).send({ briAccountName: 'PT MURAH KUOTA' })).status).toBe(200);
  });

  it('HARGA sees pricing with harga modal and saves it; other roles get 403', async () => {
    const harga = await adminToken(['HARGA']);
    const finance = await adminToken(['FINANCE']);
    const product = await adminToken(['PRODUCT']);
    const asHarga = await request(app).get('/api/admin/pricing').set(auth(harga));
    expect(asHarga.status).toBe(200);
    expect(asHarga.body.rows[0].hargaBeli).toEqual(expect.any(Number));
    expect((await request(app).get('/api/admin/pricing').set(auth(finance))).status).toBe(403);
    expect((await request(app).get('/api/admin/pricing').set(auth(product))).status).toBe(403);

    const row = asHarga.body.rows[0];
    const body = { field: 'hargaAgen', rows: [{ packageId: row.id, value: row.hargaAgen + 100 }] };
    expect((await request(app).put('/api/admin/pricing').set(auth(finance)).send(body)).status).toBe(403);
    expect((await request(app).put('/api/admin/pricing').set(auth(harga)).send(body)).status).toBe(200);
  });
});

describe('Agen tab: Butuh Ditagih', () => {
  it('lists agents whose hutang is larger than their saldo, active or not', async () => {
    const owner = await adminToken();
    const owes = await registerAgent('Penghutang');
    const settled = await registerAgent('Lunas');
    await prisma.agent.update({ where: { id: owes.agent.id }, data: { hutang: 150_000, saldo: 50_000, status: 'DISABLED' } });
    await prisma.agent.update({ where: { id: settled.agent.id }, data: { hutang: 50_000, saldo: 80_000 } });
    const r = await request(app).get('/api/admin/agents').query({ status: 'NEEDS_COLLECTION' }).set(auth(owner));
    const ids = r.body.agents.map((a: { id: string }) => a.id);
    expect(ids).toContain(owes.agent.id);
    expect(ids).not.toContain(settled.agent.id);
  });
});

describe('sign-in step 1: phone status', () => {
  it('says whether a number is registered, has a PIN and is locked', async () => {
    const unknown = await request(app).post('/api/agent/auth/phone-status').send({ phone: nextPhone() });
    expect(unknown.body).toMatchObject({ registered: false, hasPin: false, locked: false });
    const { phone } = await registerAgent('Terdaftar');
    const known = await request(app).post('/api/agent/auth/phone-status').send({ phone: '+62' + phone.slice(1) });
    expect(known.body).toMatchObject({ registered: true, hasPin: true, locked: false, disabled: false });
    expect((await request(app).post('/api/agent/auth/phone-status').send({ phone: '0211234567' })).status).toBe(400);
  });
});

describe('one account, one phone', () => {
  it('a new sign-in signs the other phone out; an old token without sid works only until then', async () => {
    const { token: first, phone, agent } = await registerAgent('SatuHp');
    expect((await request(app).get('/api/agent/me').set(auth(first))).status).toBe(200);
    const second = (await pinLogin(phone, TEST_PIN)).body.token as string;
    const replaced = await request(app).get('/api/agent/me').set(auth(first));
    expect(replaced.status).toBe(403);
    expect(replaced.body).toMatchObject({ code: 'SESSION_REPLACED', authDenied: true });
    expect((await request(app).get('/api/agent/me').set(auth(second))).status).toBe(200);

    // a token from before the rule has no sid: fine while the agent has no session id yet
    await prisma.agent.update({ where: { id: agent.id }, data: { sessionId: null } });
    const legacy = jwt.sign({ kind: 'agent', agentId: agent.id }, process.env.TOKEN_SECRET!, { expiresIn: '1h' });
    expect((await request(app).get('/api/agent/me').set(auth(legacy))).status).toBe(200);
    await pinLogin(phone, TEST_PIN);
    expect((await request(app).get('/api/agent/me').set(auth(legacy))).body.code).toBe('SESSION_REPLACED');
  });
});

describe('PIN lockout', () => {
  it('locks the account at the 10th wrong PIN: no sign-in of any kind, saldo frozen, phones signed out; an ADMIN unlocks it', async () => {
    const owner = await adminToken();
    await request(app).put('/api/admin/config').set(auth(owner)).send({ csWhatsapp: '6281299990000' });
    const { token, phone, agent } = await registerAgent('Terkunci');
    for (let i = 1; i <= 9; i++) {
      await prisma.agent.update({ where: { id: agent.id }, data: { pinLockedUntil: null } });
      const r = await pinLogin(phone, '111222');
      expect(r.body.code).toBe(i < 3 ? 'PIN_INVALID' : 'PIN_WAIT');
      expect(r.body.attemptsLeft).toBe(10 - i);
    }
    await prisma.agent.update({ where: { id: agent.id }, data: { pinLockedUntil: null } });
    const tenth = await pinLogin(phone, '111222');
    expect(tenth.status).toBe(403);
    expect(tenth.body).toMatchObject({ code: 'ACCOUNT_LOCKED', csWhatsapp: '6281299990000' });

    const row = await prisma.agent.findUniqueOrThrow({ where: { id: agent.id } });
    expect(row.pinLockedAt).toBeInstanceOf(Date);
    expect(row.saldoFrozenReason).toBe('Salah PIN 10 kali');
    expect((await pinLogin(phone, TEST_PIN)).body.code).toBe('ACCOUNT_LOCKED');
    expect((await request(app).post('/api/agent/auth/login').send({ identifier: phone, password: 'secret123' })).body.code).toBe('ACCOUNT_LOCKED');
    const reset = await request(app).post('/api/agent/auth/pin/reset').send({ otpTicket: await otpTicket(phone, 'RESET_PIN'), pin: '902817' });
    expect(reset.body.code).toBe('ACCOUNT_LOCKED');
    const old = await request(app).get('/api/agent/me').set(auth(token));
    expect(old.status).toBe(403);
    expect(old.body.authDenied).toBe(true);
    expect((await request(app).post('/api/agent/auth/phone-status').send({ phone })).body.locked).toBe(true);

    const admin = await adminToken('ADMIN');
    const staff = await adminToken('STAFF');
    expect((await request(app).post(`/api/admin/agents/${agent.id}/unlock-pin`).set(auth(staff))).status).toBe(403);
    const unlocked = await request(app).post(`/api/admin/agents/${agent.id}/unlock-pin`).set(auth(admin));
    expect(unlocked.status).toBe(200);
    expect(unlocked.body).toMatchObject({ pinLockedAt: null, saldoFrozenAt: null, pinFailedAttempts: 0 });
    expect((await pinLogin(phone, TEST_PIN)).status).toBe(200);
  });

  it('an unlock keeps a saldo freeze an admin set', async () => {
    const owner = await adminToken();
    const { agent } = await registerAgent('Dibekukan');
    await prisma.agent.update({ where: { id: agent.id }, data: { pinLockedAt: new Date(), saldoFrozenAt: new Date(), saldoFrozenReason: 'Cek manual' } });
    const r = await request(app).post(`/api/admin/agents/${agent.id}/unlock-pin`).set(auth(owner));
    expect(r.body.pinLockedAt).toBeNull();
    expect(r.body.saldoFrozenReason).toBe('Cek manual');
  });
});

describe('transfer note in Riwayat Saldo', () => {
  it('sender, receiver and the admin ledger all carry the catatan', async () => {
    const owner = await adminToken();
    const a = await registerAgent('Pengirim');
    const b = await registerAgent('Penerima');
    await giveSaldo(a.agent.id, 100_000);
    const sent = await request(app).post('/api/agent/transfers').set(auth(a.token)).send({ to: b.phone, amount: 10_000, pin: TEST_PIN, note: 'Bayar hutang kemarin', idempotencyKey: nextIdem() });
    expect(sent.status).toBe(201);
    const mine = await request(app).get('/api/agent/ledger').set(auth(a.token));
    expect(mine.body.entries.find((e: { type: string }) => e.type === 'TRANSFER').transferNote).toBe('Bayar hutang kemarin');
    const theirs = await request(app).get('/api/agent/ledger').set(auth(b.token));
    expect(theirs.body.entries.find((e: { type: string }) => e.type === 'TRANSFER').transferNote).toBe('Bayar hutang kemarin');
    const adminView = await request(app).get(`/api/admin/agents/${b.agent.id}/ledger`).set(auth(owner));
    expect(adminView.body.entries.find((e: { type: string }) => e.type === 'TRANSFER').transferNote).toBe('Bayar hutang kemarin');
  });
});

describe('referral codes in any case', () => {
  it('a lowercase code finds the inviter on sign-up and in Masukkan kode pengajak', async () => {
    const parent = await registerAgent('Pengajak');
    const child = await registerAgent('Diajak', parent.agent.commisionUniqueId.toLowerCase());
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: child.agent.id } })).referrerAgentId).toBe(parent.agent.id);
    const solo = await registerAgent('Sendiri');
    const set = await request(app).post('/api/agent/mitra/referrer').set(auth(solo.token)).send({ code: parent.agent.commisionUniqueId.toLowerCase() });
    expect(set.status).toBe(200);
  });
});
