import http from 'http';
import { AddressInfo } from 'net';
import { FlowStep, PackagePublic, SAMPLE_NAME_REPLIES } from 'pulsa-juan-common';

import { adminToken, app, auth, giveSaldo, prisma, registerAgent, request, resetDb } from './helpers';

// Meeting 7 Dec 2026: admins with several roles, from/to date filters, and the e-wallet name check
// ("Apakah ini benar?") before a purchase.

// ---- fake OtomaX center for CEKDANA: …78 has a name, …79 is not registered, …77 never answers ----
const otomax = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const dest = url.searchParams.get('dest') ?? '';
  let body = 'akan diproses';
  if (url.searchParams.get('product') === 'CEKDANA') {
    if (dest.endsWith('78')) body = SAMPLE_NAME_REPLIES.ready.replace(/081234567890/g, dest);
    else if (dest.endsWith('79')) body = SAMPLE_NAME_REPLIES.notRegistered.replace(/081200000001/g, dest);
    else body = SAMPLE_NAME_REPLIES.pending.replace(/081234567890/g, dest);
  }
  res.writeHead(200, { 'content-type': 'text/plain' }).end(body);
});

beforeAll(async () => {
  await resetDb();
  await new Promise<void>((r) => otomax.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    OTOMAX_URL: `http://127.0.0.1:${(otomax.address() as AddressInfo).port}`,
    OTOMAX_MEMBER_ID: 'PJAPP',
    OTOMAX_PIN: '1234',
    OTOMAX_PASSWORD: 'rahasia',
    OTOMAX_REPORT_KEY: 'rk-test',
    OTOMAX_TIMEOUT_MS: '1500',
  });
});
afterAll(async () => {
  for (const k of ['OTOMAX_URL', 'OTOMAX_MEMBER_ID', 'OTOMAX_PIN', 'OTOMAX_PASSWORD', 'OTOMAX_REPORT_KEY', 'OTOMAX_TIMEOUT_MS']) delete process.env[k];
  otomax.close();
  await prisma.$disconnect();
});

const get = (token: string, path: string) => request(app).get(path).set(auth(token));

describe('admin roles', () => {
  it('each role reaches only its pages; SUPERADMIN reaches everything', async () => {
    const owner = await adminToken();
    const topup = await adminToken(['TOPUP']);
    const finance = await adminToken(['FINANCE']);
    const product = await adminToken(['PRODUCT']);
    const harga = await adminToken(['HARGA']);
    const none = await adminToken('STAFF');
    const matrix: [string, string, number][] = [
      [topup, '/api/admin/topups', 200],
      [topup, '/api/admin/transactions', 200],
      [topup, '/api/admin/agents', 200],
      [topup, '/api/admin/transfers', 403],
      [topup, '/api/admin/segments', 403],
      [topup, '/api/admin/pricing', 403],
      [finance, '/api/admin/topups', 200],
      [finance, '/api/admin/transfers', 200],
      [finance, '/api/admin/kyc', 200],
      [finance, '/api/admin/commissions', 200],
      [finance, '/api/admin/packages', 403],
      [product, '/api/admin/segments', 200],
      [product, '/api/admin/packages', 200],
      [product, '/api/admin/billers', 200],
      [product, '/api/admin/product-updater', 200],
      [product, '/api/admin/topups', 403],
      [harga, '/api/admin/pricing', 200],
      [harga, '/api/admin/agents', 200],
      [harga, '/api/admin/transactions', 403],
      [none, '/api/admin/topups', 403],
      [none, '/api/admin/me', 200],
      [finance, '/api/admin/config', 403],
      [product, '/api/admin/admins', 403],
      [owner, '/api/admin/admins', 200],
      [owner, '/api/admin/config', 200],
      [owner, '/api/admin/transfers', 200],
    ];
    for (const [token, path, status] of matrix) {
      const res = await get(token, path);
      expect([path, res.status]).toEqual([path, status]);
    }
    // a TOPUP admin can view an agent but not change its saldo; deleting a segment needs SUPERADMIN
    const agent = await registerAgent('Dilihat');
    expect((await get(topup, `/api/admin/agents/${agent.agent.id}`)).status).toBe(200);
    expect((await request(app).post(`/api/admin/agents/${agent.agent.id}/adjust-saldo`).set(auth(topup)).send({ delta: 1000, note: 'x' })).status).toBe(403);
    const xl = await prisma.segment.findUniqueOrThrow({ where: { slug: 'xl' } });
    expect((await request(app).delete(`/api/admin/segments/${xl.id}`).set(auth(product))).status).toBe(403);
  });

  it('Kelola Admin: create, change roles (applies without a new login), disable, keep one SUPERADMIN', async () => {
    const owner = await adminToken();
    const created = await request(app)
      .post('/api/admin/admins')
      .set(auth(owner))
      .send({ email: 'Kasir@MurahKuota.id', name: 'Kasir', roles: ['TOPUP', 'TOPUP'], password: 'rahasia123' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ email: 'kasir@murahkuota.id', roles: ['TOPUP'], status: 'ACTIVE' });
    expect(created.body.passwordHash).toBeUndefined();
    expect((await request(app).post('/api/admin/admins').set(auth(owner)).send({ email: 'kasir@murahkuota.id', name: 'Lagi', roles: [], password: 'rahasia123' })).status).toBe(409);

    const login = await request(app).post('/api/admin/login').send({ email: 'kasir@murahkuota.id', password: 'rahasia123' });
    expect(login.body.admin.roles).toEqual(['TOPUP']);
    const kasir = login.body.token as string;
    expect((await get(kasir, '/api/admin/me')).body.admin).toMatchObject({ name: 'Kasir', roles: ['TOPUP'] });
    expect((await get(kasir, '/api/admin/pricing')).status).toBe(403);

    // same token, new roles
    const id = created.body.id as string;
    expect((await request(app).put(`/api/admin/admins/${id}`).set(auth(owner)).send({ roles: ['TOPUP', 'HARGA'] })).status).toBe(200);
    expect((await get(kasir, '/api/admin/pricing')).status).toBe(200);
    expect((await request(app).put(`/api/admin/admins/${id}`).set(auth(owner)).send({ roles: [] })).status).toBe(400);

    // password reset, then disable: the old token stops working at once
    expect((await request(app).put(`/api/admin/admins/${id}`).set(auth(owner)).send({ password: 'baru-12345' })).status).toBe(200);
    expect((await request(app).post('/api/admin/login').send({ email: 'kasir@murahkuota.id', password: 'baru-12345' })).status).toBe(200);
    expect((await request(app).put(`/api/admin/admins/${id}`).set(auth(owner)).send({ status: 'DISABLED' })).status).toBe(200);
    const denied = await get(kasir, '/api/admin/topups');
    expect(denied.status).toBe(403);
    expect(denied.body.authDenied).toBe(true);
    expect((await request(app).put(`/api/admin/admins/${id}`).set(auth(kasir)).send({ status: 'ACTIVE' })).status).toBe(403);

    // the only SUPERADMIN can't drop the role or disable itself
    const ownerRow = await prisma.adminUser.findUniqueOrThrow({ where: { email: 'admin@pulsajuan.local' } });
    expect((await request(app).put(`/api/admin/admins/${ownerRow.id}`).set(auth(owner)).send({ roles: ['FINANCE'] })).status).toBe(409);
    expect((await request(app).put(`/api/admin/admins/${ownerRow.id}`).set(auth(owner)).send({ status: 'DISABLED' })).status).toBe(409);
    const actions = (await prisma.adminAuditLog.findMany({ where: { targetId: id } })).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['ADMIN_CREATE', 'ADMIN_UPDATE', 'ADMIN_PASSWORD_RESET']));
  });
});

describe('from / to date filters (WIB days, "to" inclusive)', () => {
  it('filter the admin top-up and order lists and the agent top-up history', async () => {
    const owner = await adminToken();
    const { token, agent } = await registerAgent('Penyaring');
    const made: string[] = [];
    for (let i = 0; i < 3; i++) made.push((await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 50_000 + i * 1000 })).body.id);
    // 1 Dec 23:30 WIB, 2 Dec 00:10 WIB, 3 Dec 23:59 WIB
    const at = ['2026-12-01T16:30:00Z', '2026-12-01T17:10:00Z', '2026-12-03T16:59:00Z'];
    for (let i = 0; i < 3; i++) await prisma.topUpOrder.update({ where: { id: made[i] }, data: { createdAt: new Date(at[i]) } });

    const admin = await get(owner, '/api/admin/topups?status=ALL&from=2026-12-02&to=2026-12-03&agentId=' + agent.id);
    expect(admin.body.topUps.map((t: { id: string }) => t.id).sort()).toEqual([made[1], made[2]].sort());
    expect((await get(owner, '/api/admin/topups?status=ALL&to=2026-12-01&agentId=' + agent.id)).body.total).toBe(1);
    expect((await get(owner, '/api/admin/topups?from=2026-13-01')).status).toBe(400);

    const mine = await get(token, '/api/agent/topups?from=2026-12-03&to=2026-12-03');
    expect(mine.body.topUps.map((t: { id: string }) => t.id)).toEqual([made[2]]);
    expect((await get(token, '/api/agent/topups')).body.topUps).toHaveLength(3);
    expect((await get(token, '/api/agent/topups?page=2&pageSize=2')).body.topUps).toHaveLength(1);
    expect((await get(token, `/api/agent/topups/${made[0]}`)).status).toBe(200);

    await giveSaldo(agent.id, 50_000);
    const { trx } = await buy(token, '087712345601');
    await prisma.transaction.update({ where: { id: trx.id }, data: { createdAt: new Date('2026-11-30T05:00:00Z') } });
    expect((await get(owner, '/api/admin/transactions?status=ALL&from=2026-11-30&to=2026-11-30')).body.transactions.map((t: { id: string }) => t.id)).toEqual([trx.id]);
    expect((await get(owner, '/api/admin/transactions?status=ALL&from=2026-12-01')).body.transactions.find((t: { id: string }) => t.id === trx.id)).toBeUndefined();
  });
});

let key = 0;
/** Buy XL_10K on the pulsa tile for ``phone``; ``extra`` adds nameCheckId, ``version`` sets X-App-Version. */
async function buy(token: string, phone: string, extra: Record<string, unknown> = {}, version?: string) {
  const tree = await request(app).get('/api/agent/segments/pulsa/tree').set(auth(token));
  const pkg = (Object.values(tree.body.packages) as PackagePublic[]).find((p) => p.code === 'XL_10K')!;
  const steps: FlowStep[] = [
    { nodeId: 'phone', type: 'PhoneNumberInput', phoneNumber: phone },
    { nodeId: 'pk_xl', type: 'PackagesList', packageId: pkg.id },
  ];
  let req = request(app).post('/api/agent/transactions').set(auth(token));
  if (version) req = req.set('X-App-Version', version);
  const res = await req.send({
    segmentId: tree.body.segment.id,
    treeVersion: tree.body.treeVersion,
    steps,
    clientTotal: pkg.hargaAgen + tree.body.markupTotal,
    idempotencyKey: `meeting1207-${++key}`,
    ...extra,
  });
  return { res, trx: res.body.transaction as { id: string; customerName: string | null }, tree: tree.body };
}

describe('name check before a purchase ("Apakah ini benar?")', () => {
  let segmentId: string;
  beforeAll(async () => {
    const dana = await prisma.biller.update({ where: { key: 'DANA_NAME' }, data: { isActive: true } });
    segmentId = (await prisma.segment.update({ where: { slug: 'pulsa' }, data: { nameCheckBillerId: dana.id } })).id;
  });

  const nameCheck = (token: string, destination: string) =>
    request(app).post('/api/agent/name-checks').set(auth(token)).send({ segmentId, destination });

  it('reads the holder name, stores it on the order, and a check is used once', async () => {
    const { token, agent } = await registerAgent('PembeliDana');
    await giveSaldo(agent.id, 100_000);
    const tree = await request(app).get('/api/agent/segments/pulsa/tree').set(auth(token));
    expect(tree.body.segment.nameCheck).toEqual({ label: 'Cek nama DANA' });

    const ready = await nameCheck(token, '0877-1234-5678');
    expect(ready.body).toMatchObject({ status: 'READY', customerId: '087712345678', customerName: 'BUDI SXXXXX S.KXXX' });
    expect(ready.body.rawMessage).toBeUndefined();
    expect((await request(app).get(`/api/agent/name-checks/${ready.body.checkId}`).set(auth(token))).body.status).toBe('READY');

    // 1.6.0 must send the check; the check must be for the same number
    expect((await buy(token, '087712345678', {}, '1.6.0')).res.body.code).toBe('NAME_CHECK_REQUIRED');
    expect((await buy(token, '087712345601', { nameCheckId: ready.body.checkId }, '1.6.0')).res.body.code).toBe('NAME_CHECK_INVALID');
    const bought = await buy(token, '087712345678', { nameCheckId: ready.body.checkId }, '1.6.0');
    expect(bought.res.status).toBe(201);
    expect(bought.trx.customerName).toBe('BUDI SXXXXX S.KXXX');
    expect((await buy(token, '087712345678', { nameCheckId: ready.body.checkId }, '1.6.0')).res.body.code).toBe('NAME_CHECK_STALE');
  });

  it('"tidak terdaftar" blocks the order; a check still waiting lets it through without a name; old apps skip it', async () => {
    const { token, agent } = await registerAgent('PembeliLain');
    await giveSaldo(agent.id, 100_000);
    const missing = await nameCheck(token, '087712345679');
    expect(missing.body).toMatchObject({ status: 'NOT_PAYABLE', message: expect.stringContaining('tidak terdaftar') });
    expect((await buy(token, '087712345679', { nameCheckId: missing.body.checkId }, '1.6.0')).res.body.code).toBe('NAME_NOT_REGISTERED');

    const waiting = await nameCheck(token, '087712345677');
    expect(waiting.body.status).toBe('PENDING');
    const anyway = await buy(token, '087712345677', { nameCheckId: waiting.body.checkId }, '1.6.0');
    expect(anyway.res.status).toBe(201);
    expect(anyway.trx.customerName).toBeNull();

    expect((await buy(token, '087712345612', {}, '1.5.1')).res.status).toBe(201);
    const off = await request(app).post('/api/agent/name-checks').set(auth(token)).send({ segmentId: 'xl', destination: '087712345601' });
    expect(off.body.code).toBe('NAME_CHECK_OFF');
  });

  it('a late OtomaX report fills in a waiting check', async () => {
    const { token } = await registerAgent('Penunggu');
    const waiting = await nameCheck(token, '087712345677');
    const row = await prisma.billCheck.findUniqueOrThrow({ where: { id: waiting.body.checkId } });
    const report = await request(app)
      .get('/api/fulfillment/otomax/report')
      .query({ key: 'rk-test', refid: `C${row.number}`, status: '20', message: SAMPLE_NAME_REPLIES.ready.replace(/081234567890/g, '087712345677') });
    expect(report.status).toBe(200);
    expect((await request(app).get(`/api/agent/name-checks/${waiting.body.checkId}`).set(auth(token))).body).toMatchObject({ status: 'READY', customerName: 'BUDI SXXXXX S.KXXX' });
  });
});
