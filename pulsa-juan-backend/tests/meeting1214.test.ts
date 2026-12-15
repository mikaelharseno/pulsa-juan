import { FlowStep, PackagePublic } from 'pulsa-juan-common';

import { adminToken, app, auth, giveSaldo, prisma, registerAgent, request, resetDb } from './helpers';

// Meeting 14 Dec 2026: packages get a third status, Gangguan (listed greyed, not buyable); QRIS is only offered
// up to what a QRIS code takes; open top-ups with no payment method leave the default Top Up Saldo view; and
// agents no longer see a QRIS code's own label.

beforeAll(async () => {
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function pulsaTree(token: string) {
  return request(app).get('/api/agent/segments/pulsa/tree').set(auth(token));
}

describe('package status Gangguan', () => {
  it('stays in the tree greyed and refuses orders; Nonaktif leaves the tree', async () => {
    const { token, agent } = await registerAgent('Gina');
    await giveSaldo(agent.id, 500_000);
    const before = await pulsaTree(token);
    const pkgs = before.body.packages as Record<string, PackagePublic>;
    const disrupted = Object.values(pkgs).find((p) => p.code === 'XL_10K')!;
    const inactive = Object.values(pkgs).find((p) => p.code !== 'XL_10K')!;

    const admin = await adminToken();
    expect((await request(app).put(`/api/admin/packages/${disrupted.id}`).set(auth(admin)).send({ isDisrupted: true })).status).toBe(200);
    await request(app).put(`/api/admin/packages/${inactive.id}`).set(auth(admin)).send({ isActive: false });

    const after = await pulsaTree(token);
    expect(after.body.packages[disrupted.id]).toMatchObject({ isActive: false, disrupted: true });
    expect(after.body.packages[inactive.id]).toBeUndefined();

    const steps: FlowStep[] = [
      { nodeId: 'phone', type: 'PhoneNumberInput', phoneNumber: '087712345678' },
      { nodeId: 'pk_xl', type: 'PackagesList', packageId: disrupted.id },
    ];
    const refused = await request(app)
      .post('/api/agent/transactions')
      .set(auth(token))
      .send({ segmentId: after.body.segment.id, treeVersion: after.body.treeVersion, steps, clientTotal: disrupted.hargaAgen + after.body.markupTotal, idempotencyKey: 'gangguan-1' });
    expect(refused.status).toBe(400);
    expect(await prisma.transaction.count({ where: { agentId: agent.id } })).toBe(0);

    const integration = await request(app).get('/api/admin/integrations/products').set(auth(admin));
    expect(integration.body.packages.find((p: { id: string }) => p.id === disrupted.id).mode).toBe('DISRUPTED');
  });
});

describe('QRIS limit and label', () => {
  it('offers QRIS only up to the largest code max, compares the nominal, and sends agents "QRIS" as the label', async () => {
    const { token } = await registerAgent('Qori');
    const admin = await adminToken();
    await request(app).post('/api/admin/qris').set(auth(admin)).send({ label: 'BCA 1', imageUrl: 'http://x/bca.png', maxTopUp: 99_000 });

    const config = await request(app).get('/api/agent/config').set(auth(token));
    expect(config.body.qris.maxAmount).toBe(99_000);
    const over = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 150_000, bank: 'QRIS' });
    expect([over.status, over.body.code]).toEqual([400, 'QRIS_OVER_MAX']);

    // Rp 98.500 plus its kode unik is over 99.000 as a transfer, but the max is on the nominal
    const edge = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 98_500, bank: 'QRIS' });
    expect(edge.status).toBe(201);
    expect(edge.body.qris.label).toBe('QRIS');
    expect((await request(app).get(`/api/agent/topups/${edge.body.id}`).set(auth(token))).body.qris.label).toBe('QRIS');

    const bri = (await request(app).post('/api/admin/qris').set(auth(admin)).send({ label: 'BRI', imageUrl: 'http://x/bri.png', maxTopUp: 400_000, sortOrder: 1 })).body;
    expect((await request(app).get('/api/agent/config').set(auth(token))).body.qris.maxAmount).toBe(400_000);
    const big = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 300_000, bank: 'QRIS' });
    expect(big.status).toBe(201);
    expect(big.body.qris.id).toBe(bri.id);

    const list = await request(app).get('/api/admin/topups').set(auth(admin)).query({ status: 'ALL' });
    expect(list.body.topUps.find((t: { id: string }) => t.id === big.body.id).qrisCode.label).toBe('BRI');
  });
});

describe('top-ups with no payment method', () => {
  it('are left out of the default Top Up Saldo view and listed under Semua', async () => {
    const { token } = await registerAgent('Dadang');
    const admin = await adminToken(['TOPUP']);
    const noBank = (await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 300_000 })).body;
    const withBank = (await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 50_000, bank: 'BCA' })).body;

    const ids = (r: { body: { topUps: { id: string }[] } }) => r.body.topUps.map((t) => t.id);
    const open = await request(app).get('/api/admin/topups').set(auth(admin));
    expect(ids(open)).toContain(withBank.id);
    expect(ids(open)).not.toContain(noBank.id);
    expect(ids(await request(app).get('/api/admin/topups').set(auth(admin)).query({ status: 'ALL' }))).toContain(noBank.id);
  });
});
