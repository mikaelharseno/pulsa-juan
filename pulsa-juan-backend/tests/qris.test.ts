import { jakartaMonthStart } from '../src/service/qris.service';
import { adminToken, app, auth, prisma, registerAgent, request, resetDb } from './helpers';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

beforeAll(async () => {
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function topUp(token: string, amount: number) {
  const created = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount });
  expect(created.status).toBe(201);
  return created.body as { id: string; kodeUnik: number; totalTransfer: number; orderNumber: number };
}

async function payQris(admin: string, id: string) {
  const r = await request(app).put(`/api/admin/topups/${id}`).set(auth(admin)).field('status', 'PAID').attach('proof', PNG, 'bukti.png');
  expect(r.status).toBe(200);
  return r.body;
}

describe('QRIS month', () => {
  it('month starts at midnight Asia/Jakarta', () => {
    // 1 Nov 2026 00:30 WIB = 31 Oct 17:30 UTC → still November
    expect(jakartaMonthStart(new Date('2026-10-31T17:30:00Z')).toISOString()).toBe('2026-10-31T17:00:00.000Z');
    expect(jakartaMonthStart(new Date('2026-10-31T16:30:00Z')).toISOString()).toBe('2026-09-30T17:00:00.000Z');
  });
});

describe('QRIS top-ups', () => {
  it('needs an active code, has no admin fee, stops above the QRIS max, and goes back to a bank cleanly', async () => {
    const admin = await adminToken();
    const { token, agent } = await registerAgent('Qrisa');

    const cfgOff = await request(app).get('/api/agent/config');
    expect(cfgOff.body.qris).toEqual({ enabled: false, feePercent: 0, feeAbove: 0, maxAmount: 400_000 });
    const t0 = await topUp(token, 100_000);
    const none = await request(app).put(`/api/agent/topups/${t0.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('QRIS_UNAVAILABLE');

    const staff = await adminToken('STAFF');
    expect((await request(app).post('/api/admin/qris').set(auth(staff)).send({ label: 'X', imageUrl: 'http://x/q.png' })).status).toBe(403);
    const made = await request(app).post('/api/admin/qris').set(auth(admin)).send({ label: 'QRIS Toko A', imageUrl: 'http://localhost/q-a.png' });
    expect(made.status).toBe(201);
    expect(made.body.monthlyLimit).toBe(20_000_000);
    expect((await request(app).get('/api/agent/config')).body.qris.enabled).toBe(true);

    // up to the max: no admin fee, the whole transfer lands in saldo
    const top = await topUp(token, 400_000);
    const sel = await request(app).put(`/api/agent/topups/${top.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    expect(sel.status).toBe(200);
    expect(sel.body).toMatchObject({ bank: 'QRIS', adminFee: 0, totalTransfer: 400_000 + top.kodeUnik, qris: { label: 'QRIS', imageUrl: 'http://localhost/q-a.png' } }); // agents never see the code's own label (meeting 14 Dec)
    const claim = await request(app).post(`/api/agent/topups/${top.id}/claim`).set(auth(token));
    expect(decodeURIComponent(claim.body.waUrl)).toContain('via QRIS');
    await payQris(admin, top.id);
    const me = await request(app).get('/api/agent/me').set(auth(token));
    expect(me.body.saldo).toBe(400_000 + top.kodeUnik);

    // above the max: QRIS is refused, a bank still works
    const big = await topUp(token, 400_001);
    const over = await request(app).put(`/api/agent/topups/${big.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    expect(over.status).toBe(400);
    expect(over.body).toMatchObject({ code: 'QRIS_OVER_MAX', qrisMaxAmount: 400_000 });
    expect((await request(app).put(`/api/agent/topups/${big.id}/bank`).set(auth(token)).send({ bank: 'BRI' })).status).toBe(200);

    // switching to BRI drops QRIS
    const small = await topUp(token, 300_000);
    const s1 = await request(app).put(`/api/agent/topups/${small.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    expect(s1.body.adminFee).toBe(0);
    expect(s1.body.totalTransfer).toBe(300_000 + small.kodeUnik);
    const mid = await topUp(token, 200_000);
    await request(app).put(`/api/agent/topups/${mid.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    const back = await request(app).put(`/api/agent/topups/${mid.id}/bank`).set(auth(token)).send({ bank: 'BRI' });
    expect(back.body).toMatchObject({ bank: 'BRI', adminFee: 0, qrisCodeId: null, totalTransfer: 200_000 + mid.kodeUnik, qris: null });

    const list = await request(app).get('/api/admin/qris').set(auth(admin));
    expect(list.body[0].paidThisMonth).toBe(400_000 + top.kodeUnik);
    expect(list.body[0].reservedNow).toBe(300_000 + small.kodeUnik);
    void agent;
  });

  it('assigns the least-used code with room and skips a full one', async () => {
    await resetDb();
    const admin = await adminToken();
    // this test is about picking between codes, so lift the QRIS max out of the way
    await request(app).put('/api/admin/config').set(auth(admin)).send({ qrisMaxAmount: 5_000_000 });
    const { token } = await registerAgent('Qrisb');
    const a = (await request(app).post('/api/admin/qris').set(auth(admin)).send({ label: 'A', imageUrl: 'http://x/a.png', monthlyLimit: 1_000_000, sortOrder: 0 })).body;
    const b = (await request(app).post('/api/admin/qris').set(auth(admin)).send({ label: 'B', imageUrl: 'http://x/b.png', monthlyLimit: 1_000_000, sortOrder: 1 })).body;

    // both empty → sortOrder breaks the tie → A
    const t1 = await topUp(token, 400_000);
    expect((await request(app).put(`/api/agent/topups/${t1.id}/bank`).set(auth(token)).send({ bank: 'QRIS' })).body.qrisCodeId).toBe(a.id);
    // A holds 400k (reserved) → B is less used
    const t2 = await topUp(token, 300_000);
    expect((await request(app).put(`/api/agent/topups/${t2.id}/bank`).set(auth(token)).send({ bank: 'QRIS' })).body.qrisCodeId).toBe(b.id);
    await payQris(admin, t1.id);
    // A 400k paid, B 300k reserved → B again (least used)
    const t3 = await topUp(token, 300_000);
    expect((await request(app).put(`/api/agent/topups/${t3.id}/bank`).set(auth(token)).send({ bank: 'QRIS' })).body.qrisCodeId).toBe(b.id);
    // B now 600k; a 450k order fits only A (400k + 450k ≤ 1M; B 600k + 450k > 1M)
    const t4 = await topUp(token, 450_000);
    expect((await request(app).put(`/api/agent/topups/${t4.id}/bank`).set(auth(token)).send({ bank: 'QRIS' })).body.qrisCodeId).toBe(a.id);
    // nothing fits 600k any more
    const t5 = await topUp(token, 600_000);
    const full = await request(app).put(`/api/agent/topups/${t5.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    expect(full.body.code).toBe('QRIS_UNAVAILABLE');

    // a rejected order frees its room
    await request(app).put(`/api/admin/topups/${t3.id}`).set(auth(admin)).field('status', 'REJECTED');
    const t6 = await topUp(token, 600_000);
    expect((await request(app).put(`/api/agent/topups/${t6.id}/bank`).set(auth(token)).send({ bank: 'QRIS' })).body.qrisCodeId).toBe(b.id);

    // a used code is only switched off on delete; an inactive code is skipped
    expect((await request(app).delete(`/api/admin/qris/${a.id}`).set(auth(admin))).body).toEqual({ deleted: false, deactivated: true });
    const t7 = await topUp(token, 100_000);
    const r7 = await request(app).put(`/api/agent/topups/${t7.id}/bank`).set(auth(token)).send({ bank: 'QRIS' });
    expect(r7.body.code).toBe('QRIS_UNAVAILABLE');
  });
});
