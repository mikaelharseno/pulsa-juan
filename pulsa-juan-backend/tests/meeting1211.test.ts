import { PackagePublic } from 'pulsa-juan-common';

import { adminToken, app, auth, prisma, registerAgent, request, resetDb } from './helpers';

// Meeting 11 Dec 2026: a TOPUP admin hides a bank from the app's payment choice while its system is down,
// and inactive packages are hidden instead of shown greyed as "Sedang tidak aktif".

beforeAll(async () => {
  await resetDb();
  await prisma.storeConfig.update({
    where: { id: 'singleton' },
    data: { mandiriAccountNumber: '1230009999', mandiriAccountName: 'PT PULSA JUAN' },
  });
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('hidden banks', () => {
  it('TOPUP hides Mandiri: the app no longer offers it, new top-ups to it are refused, an open order keeps it', async () => {
    const { token } = await registerAgent('Mira');
    const topupAdmin = await adminToken(['TOPUP']);
    const finance = await adminToken(['FINANCE']);
    const open = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 50_000, bank: 'MANDIRI' });
    expect(open.status).toBe(201);

    expect((await request(app).put('/api/admin/payment-banks').set(auth(finance)).send({ bank: 'MANDIRI', hidden: true })).status).toBe(403);
    const hidden = await request(app).put('/api/admin/payment-banks').set(auth(topupAdmin)).send({ bank: 'MANDIRI', hidden: true });
    expect(hidden.status).toBe(200);
    expect(hidden.body.find((b: { bank: string }) => b.bank === 'MANDIRI').hidden).toBe(true);
    expect((await request(app).get('/api/admin/payment-banks').set(auth(finance))).status).toBe(200);

    const config = await request(app).get('/api/agent/config').set(auth(token)).set('X-App-Version', '1.7.0');
    expect(config.body.bankAccounts.map((a: { bank: string }) => a.bank)).not.toContain('MANDIRI');

    const refused = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 50_000, bank: 'MANDIRI' });
    expect([refused.status, refused.body.code]).toEqual([400, 'BANK_HIDDEN']);
    const other = await request(app).post('/api/agent/topups').set(auth(token)).send({ amount: 20_000 });
    const switchRefused = await request(app).put(`/api/agent/topups/${other.body.id}/bank`).set(auth(token)).send({ bank: 'MANDIRI' });
    expect(switchRefused.body.code).toBe('BANK_HIDDEN');

    const stillOpen = await request(app).get(`/api/agent/topups/${open.body.id}`).set(auth(token));
    expect(stillOpen.body.account.bank).toBe('MANDIRI');

    await request(app).put('/api/admin/payment-banks').set(auth(topupAdmin)).send({ bank: 'MANDIRI', hidden: false });
    const back = await request(app).get('/api/agent/config').set(auth(token)).set('X-App-Version', '1.7.0');
    expect(back.body.bankAccounts.map((a: { bank: string }) => a.bank)).toContain('MANDIRI');
    expect(await prisma.adminAuditLog.count({ where: { action: { in: ['BANK_HIDE', 'BANK_SHOW'] } } })).toBe(2);
  });
});

describe('inactive packages', () => {
  it('are left out of the tree the app receives', async () => {
    const { token } = await registerAgent('Nina');
    const before = await request(app).get('/api/agent/segments/pulsa/tree').set(auth(token));
    const first = Object.values(before.body.packages as Record<string, PackagePublic>)[0];
    await prisma.package.update({ where: { id: first.id }, data: { isActive: false } });
    const after = await request(app).get('/api/agent/segments/pulsa/tree').set(auth(token));
    expect(after.body.packages[first.id]).toBeUndefined();
    expect(Object.values(after.body.packages as Record<string, PackagePublic>).every((p) => p.isActive)).toBe(true);
    await prisma.package.update({ where: { id: first.id }, data: { isActive: true } });
  });
});
