import { adminToken, app, auth, giveSaldo, prisma, registerAgent, request, resetDb } from './helpers';

// Meeting 10 Dec 2026: per-agent history of top-ups and hutang with the admin on every row, top-ups and
// hutang handled by TOPUP admins only, and a top-up created together with its payment method.

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

beforeAll(async () => {
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** Create a top-up with a bank already picked, as app 1.7.0 does. */
async function newTopUp(token: string, amount: number) {
  const res = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount, bank: 'BCA' });
  expect(res.status).toBe(201);
  return res.body as { id: string; orderNumber: number; totalTransfer: number; bank: string; account: { bank: string } };
}

describe('top-up created with its payment method', () => {
  it('POST with bank returns an order ready to pay; a refused method leaves no order', async () => {
    const { token, agent } = await registerAgent('Gita');
    const order = await newTopUp(token, 100_000);
    expect(order.bank).toBe('BCA');
    expect(order.account.bank).toBe('BCA');
    const claim = await request(app).post(`/api/agent/topups/${order.id}/claim`).set(auth(token));
    expect(claim.status).toBe(200);

    const before = await prisma.topUpOrder.count({ where: { agentId: agent.id } });
    const overQris = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 5_000_000, bank: 'QRIS' });
    expect(overQris.status).toBe(400);
    expect(overQris.body.code).toBe('QRIS_OVER_MAX');
    expect(await prisma.topUpOrder.count({ where: { agentId: agent.id } })).toBe(before);
  });

  it('POST without bank still works for older apps', async () => {
    const { token } = await registerAgent('Hadi');
    const res = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 20_000 });
    expect(res.status).toBe(201);
    expect(res.body.bank).toBeNull();
  });
});

describe('hutang and top-ups: TOPUP admins only, admin recorded on every row', () => {
  it('TOPUP confirms on credit and records a payment; FINANCE gets 403; each row names its admin', async () => {
    const { token, agent } = await registerAgent('Indra');
    const topupAdmin = await adminToken(['TOPUP']);
    const finance = await adminToken(['FINANCE']);
    const credit = await newTopUp(token, 50_000);

    const denied = await request(app).put(`/api/admin/topups/${credit.id}`).set(auth(finance)).send({ status: 'PAID', credit: true });
    expect(denied.status).toBe(403);
    const ok = await request(app).put(`/api/admin/topups/${credit.id}`).set(auth(topupAdmin)).send({ status: 'PAID', credit: true });
    expect(ok.status).toBe(200);

    const payDenied = await request(app).post(`/api/admin/agents/${agent.id}/hutang-payment`).set(auth(finance)).send({ amount: 10_000 });
    expect(payDenied.status).toBe(403);
    const tooMuch = await request(app).post(`/api/admin/agents/${agent.id}/hutang-payment`).set(auth(topupAdmin)).send({ amount: credit.totalTransfer + 1 });
    expect(tooMuch.status).toBe(400);
    const paid = await request(app)
      .post(`/api/admin/agents/${agent.id}/hutang-payment`)
      .set(auth(topupAdmin))
      .field('amount', '20000')
      .attach('proof', PNG, 'bukti.png');
    expect(paid.status).toBe(200);
    expect(paid.body.hutang).toBe(credit.totalTransfer - 20_000);

    const rows = await prisma.hutangLedger.findMany({ where: { agentId: agent.id }, orderBy: { createdAt: 'asc' }, include: { admin: true } });
    expect(rows.map((r) => [r.type, Number(r.delta), Number(r.hutangAfter), r.admin?.email])).toEqual([
      ['CREDIT_TOPUP', credit.totalTransfer, credit.totalTransfer, 'topup@test.local'],
      ['PAYMENT', -20_000, credit.totalTransfer - 20_000, 'topup@test.local'],
    ]);
    expect(rows[1].proofImageUrl).toMatch(/\/uploads\/hutang-proof\//);

    // the admin list shows who decided each top-up, for confirms and rejects alike
    const rejectMe = await newTopUp(token, 30_000);
    await request(app).put(`/api/admin/topups/${rejectMe.id}`).set(auth(topupAdmin)).send({ status: 'REJECTED', reason: 'tidak masuk' });
    const list = await request(app).get(`/api/admin/topups?agentId=${agent.id}&status=ALL`).set(auth(finance));
    expect(list.body.topUps.map((t: { decidedBy: { email: string } | null }) => t.decidedBy?.email)).toEqual(['topup@test.local', 'topup@test.local']);
  });

  it('refund clawback and transfer reversal write hutang rows too', async () => {
    const owner = await adminToken();
    const finance = await adminToken(['FINANCE']);
    const a = await registerAgent('Joko');
    const b = await registerAgent('Kiki');
    await giveSaldo(a.agent.id, 50_000);
    const draft = await request(app).post('/api/admin/transfers').set(auth(finance)).send({ fromAgentId: a.agent.id, toAgentId: b.agent.id, amount: 30_000, note: 'tes' });
    expect(draft.status).toBe(201);
    await request(app).post(`/api/admin/transfers/${draft.body.id}/approve`).set(auth(owner));
    await prisma.agent.update({ where: { id: b.agent.id }, data: { saldo: 10_000 } });
    const reversed = await request(app).post(`/api/admin/transfers/${draft.body.id}/reverse`).set(auth(finance)).send({ reason: 'salah kirim' });
    expect(reversed.status).toBe(200);
    const row = await prisma.hutangLedger.findFirstOrThrow({ where: { agentId: b.agent.id } });
    expect([row.type, Number(row.delta), Number(row.hutangAfter), row.referenceId]).toEqual(['TRANSFER_REVERSAL', 20_000, 20_000, draft.body.id]);
    expect(row.adminId).not.toBeNull();
  });
});

describe('money history per agent', () => {
  it('lists paid top-ups and hutang rows with totals, filtered by WIB day', async () => {
    const { token, agent } = await registerAgent('Lina');
    const topupAdmin = await adminToken(['TOPUP']);
    const cash = await newTopUp(token, 100_000);
    await request(app).put(`/api/admin/topups/${cash.id}`).set(auth(topupAdmin)).field('status', 'PAID').attach('proof', PNG, 'bukti.png');
    const credit = await newTopUp(token, 40_000);
    await request(app).put(`/api/admin/topups/${credit.id}`).set(auth(topupAdmin)).send({ status: 'PAID', credit: true });
    await request(app).post(`/api/admin/agents/${agent.id}/hutang-payment`).set(auth(topupAdmin)).send({ amount: 15_000 });
    // an unpaid top-up is not money in
    await newTopUp(token, 60_000);

    const res = await request(app).get(`/api/admin/agents/${agent.id}/money-history`).set(auth(await adminToken(['FINANCE'])));
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: { kind: string }) => e.kind)).toEqual(['PAYMENT', 'CREDIT_TOPUP', 'TOPUP']);
    expect(res.body.totals).toEqual({
      topUpMoneyIn: cash.totalTransfer,
      hutangAdded: credit.totalTransfer,
      hutangPaid: 15_000,
      moneyIn: cash.totalTransfer + 15_000,
      hutangNow: credit.totalTransfer - 15_000,
    });
    const creditRow = res.body.entries[1];
    expect([creditRow.topUpNumber, creditRow.saldoIn, creditRow.moneyIn, creditRow.adminEmail]).toEqual([credit.orderNumber, credit.totalTransfer, 0, 'topup@test.local']);

    // move the cash top-up to 23:30 WIB on 1 Dec (16:30 UTC): it belongs to 1 Dec, not 2 Dec
    await prisma.topUpOrder.update({ where: { id: cash.id }, data: { paidAt: new Date('2026-12-01T16:30:00Z') } });
    const day1 = await request(app).get(`/api/admin/agents/${agent.id}/money-history?from=2026-12-01&to=2026-12-01`).set(auth(topupAdmin));
    expect(day1.body.entries.map((e: { kind: string }) => e.kind)).toEqual(['TOPUP']);
    const day2 = await request(app).get(`/api/admin/agents/${agent.id}/money-history?from=2026-12-02&to=2026-12-02`).set(auth(topupAdmin));
    expect(day2.body.total).toBe(0);

    expect((await request(app).get(`/api/admin/agents/${agent.id}/money-history`).set(auth(await adminToken(['PRODUCT'])))).status).toBe(403);
  });
});
