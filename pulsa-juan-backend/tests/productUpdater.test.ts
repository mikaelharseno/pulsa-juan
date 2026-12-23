import { FlowStep, PackagePublic, planOtomaxImport, readOtomaxExport } from 'pulsa-juan-common';

import { categoryKey, categoryLabel } from '../src/service/productUpdater.service';
import { adminToken, app, auth, giveSaldo, prisma, registerAgent, request, resetDb, setPricing } from './helpers';

beforeAll(async () => {
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

// rows lifted from the real "Harga m3 & 3id.xlsx" (INDOSAT + 3ID sheets)
const INDOSAT = [
  { provider: 'INDOSAT', sku: 'DY3', name: '7GB l 7GB l 7GB - 1hr', category: 'HARIAN', description: 'Kuota Utama 7GB berlaku Nasional', cost: 8000 },
  { provider: 'INDOSAT', sku: 'FIGH10', name: 'Freedom 5G 10GB/1Hari', category: '5G', description: 'Kuota Utama 6GB + Kuota 5G 4GB', cost: 10000 },
  { provider: 'INDOSAT', sku: 'DY52', name: '9GB l 9GB l 9GB - 2hr', category: 'HARIAN', description: 'Kuota Utama 9GB', cost: 11000 },
  { provider: 'INDOSAT', sku: '12K', name: 'Unlimited Onnet + 30 min Offnet,7hr', category: 'TELP', description: 'Unlimited Onnet', cost: 12500 },
  { provider: 'INDOSAT', sku: 'IMA30', name: 'Tambah Masa Aktif 30 Hari', category: 'MASA AKTIF', description: 'Tambahan Masa Aktif 30 Hari', cost: 14400 },
];
const TRI = [
  { provider: 'TRI', sku: 'TDH1', name: 'Happy 10GB 1 Hari', category: 'HARIAN', description: 'Kuota Nasional: 10GB', cost: 8000 },
  { provider: 'TRI', sku: 'TDS90', name: 'Happy Spesial 90GB (3GB/hr)', category: 'SPESIAL', description: 'Total Kuota: 90GB', cost: 116278 },
];
// Since 26 Nov 2026 the file carries HARGA AGEN itself. These fixtures price
// every row at modal + Rp 500 rounded up to Rp 100 (what the old margin rule did),
// unless a row sets agentPrice.
const priced = (cost: number) => Math.ceil((cost + 500) / 100) * 100;
const withPrices = (rows: unknown[]) =>
  (rows as { cost?: number; agentPrice?: number }[]).map((r) => (r.agentPrice === undefined && r.cost ? { ...r, agentPrice: priced(r.cost) } : r));
const body = (rows: unknown[]) => ({ fileName: 'Harga m3 & 3id.xlsx', rows: withPrices(rows) });
/** rows sent exactly as given (no prices added) */
const raw = (rows: unknown[]) => ({ fileName: 'harga.csv', rows });

describe('category helpers', () => {
  it('category keys and labels', () => {
    expect(categoryKey('INDOSAT', 'MASA AKTIF')).toBe('INDOSAT_MASA_AKTIF');
    expect(categoryLabel('MASA AKTIF')).toBe('Masa Aktif');
    expect(categoryLabel('HIFI')).toBe('HiFi Air');
    expect(categoryLabel('Tapcash BNI')).toBe('Tapcash BNI');
    expect(categoryLabel('Grab / OVO')).toBe('Grab / OVO');
  });
});

describe('product updater', () => {
  it('preview writes nothing; apply creates priced packages and publishes the tiles', async () => {
    const admin = await adminToken();
    const before = await prisma.package.count();
    const preview = await request(app).post('/api/admin/product-updater/preview').set(auth(admin)).send(body([...INDOSAT, ...TRI]));
    expect(preview.status).toBe(200);
    expect(preview.body.summary.NEW).toBe(7);
    expect(await prisma.package.count()).toBe(before);
    expect(preview.body.rows.find((r: { sku: string }) => r.sku === 'TDS90').agentPrice).toBe(116800);

    const applied = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(body([...INDOSAT, ...TRI]));
    expect(applied.status).toBe(200);
    expect(applied.body.segments.map((s: { slug: string; published: boolean }) => [s.slug, s.published])).toEqual([
      ['paket-indosat', true],
      ['paket-tri', true],
    ]);
    const dy3 = await prisma.package.findUniqueOrThrow({ where: { code: 'DY3' } });
    expect(dy3).toMatchObject({ supplierSku: 'DY3', supplierName: 'OtomaX', category: 'INDOSAT_HARIAN', provider: 'INDOSAT', hargaBeli: 8000, hargaAgen: 8500, isActive: true });
    expect(dy3.commission).toBe(25);

    const info = await request(app).get('/api/admin/product-updater').set(auth(admin));
    expect(info.body.history[0].summary.counts.NEW).toBe(7);

    // same sheet again: nothing changes, no new tree version
    const again = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(body([...INDOSAT, ...TRI]));
    expect(again.body.summary.UNCHANGED).toBe(7);
    expect(again.body.segments.every((s: { published: boolean }) => !s.published)).toBe(true);
  });

  it('the app shows Paket Indosat: number → category → package, and the order goes through', async () => {
    const { token, agent } = await registerAgent('Indo');
    await giveSaldo(agent.id, 50000);
    const home = await request(app).get('/api/agent/home').set(auth(token));
    expect(home.body.segments.map((s: { slug: string }) => s.slug)).toEqual(expect.arrayContaining(['paket-indosat', 'paket-tri']));

    const tree = await request(app).get('/api/agent/segments/paket-indosat/tree').set(auth(token));
    expect(tree.status).toBe(200);
    const cat = tree.body.tree.nodes.cat;
    expect(cat.rows.map((r: { label: string }) => r.label)).toEqual(['Harian', '5G', 'Telepon', 'Masa Aktif']);
    expect(cat.rows[0].sublabel).toBe('2 paket · mulai Rp 8.500');
    const dy3 = (Object.values(tree.body.packages) as PackagePublic[]).find((p) => p.code === 'DY3')!;
    expect(dy3.hargaAgen).toBe(8500);

    const steps: FlowStep[] = [
      { nodeId: 'phone', type: 'PhoneNumberInput', phoneNumber: '085612345678' },
      { nodeId: 'cat', type: 'ListNode', rowId: cat.rows[0].id },
      { nodeId: cat.rows[0].childId, type: 'PackagesList', packageId: dy3.id },
    ];
    const trx = await request(app)
      .post('/api/agent/transactions')
      .set(auth(token))
      .send({ segmentId: tree.body.segment.id, treeVersion: tree.body.treeVersion, steps, clientTotal: 8500, idempotencyKey: 'upd-' + Date.now() });
    expect(trx.status).toBe(201);
    // OtomaX not configured in tests → manual
    expect(trx.body.transaction).toMatchObject({ status: 'PENDING', provider: 'manual', total: 8500 });

    // wrong operator is rejected by the phone step
    const bad = await request(app)
      .post('/api/agent/transactions')
      .set(auth(token))
      .send({ segmentId: tree.body.segment.id, treeVersion: tree.body.treeVersion, steps: [{ ...steps[0], phoneNumber: '081212345678' }, steps[1], steps[2]], clientTotal: 8500, idempotencyKey: 'upd2-' + Date.now() });
    expect(bad.status).toBe(400);
  });

  it('re-prices from a new sheet (the file wins over a hand-set price) but never Harga Modal; archives and brings back', async () => {
    const admin = await adminToken();
    // a price set by hand on the Paket page is no longer "locked": the next file sets it again
    const p12 = await prisma.package.findUniqueOrThrow({ where: { code: '12K' } });
    const put = await request(app).put(`/api/admin/packages/${p12.id}`).set(auth(admin)).send({ hargaAgen: 14000 });
    expect(put.body.hargaAgen).toBe(14000);

    const cheaper = INDOSAT.map((r) => (r.sku === 'DY3' ? { ...r, cost: 7600 } : r.sku === '12K' ? { ...r, cost: 13000 } : r)).filter((r) => r.sku !== 'IMA30');
    const preview = await request(app).post('/api/admin/product-updater/preview').set(auth(admin)).send(body(cheaper));
    const byCode = Object.fromEntries(preview.body.rows.map((r: { sku: string }) => [r.sku, r]));
    // the HARGA MODAL a row carries is ignored on a product the app has: only the OtomaX TSV sets it
    expect(byCode.DY3).toMatchObject({ status: 'PRICE_CHANGED', oldCost: 8000, cost: 8000, agentPrice: 8100 });
    expect(byCode['12K']).toMatchObject({ status: 'PRICE_CHANGED', oldAgentPrice: 14000, agentPrice: 13500 });
    expect(byCode.IMA30.status).toBe('ARCHIVED');
    // only the uploaded operator: Tri packages are not touched
    expect(byCode.TDH1).toBeUndefined();

    await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(body(cheaper));
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'IMA30' } })).toMatchObject({ isActive: false, archivedAt: expect.any(Date) });
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'DY3' } })).toMatchObject({ hargaAgen: 8100, hargaBeli: 8000 });
    expect((await prisma.package.findUniqueOrThrow({ where: { code: '12K' } })).hargaAgen).toBe(13500);
    expect((await prisma.package.findUniqueOrThrow({ where: { code: 'TDH1' } })).isActive).toBe(true);
    const indosat = await prisma.segment.findUniqueOrThrow({ where: { slug: 'paket-indosat' }, include: { publishedVersion: true } });
    const rows = (indosat.publishedVersion!.tree as { nodes: { cat: { rows: { label: string }[] } } }).nodes.cat.rows;
    expect(rows.map((r) => r.label)).toEqual(['Harian', '5G', 'Telepon']);

    const back = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(body(INDOSAT));
    expect(back.body.rows.find((r: { sku: string }) => r.sku === 'IMA30').status).toBe('REACTIVATED');
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'IMA30' } })).toMatchObject({ isActive: true, archivedAt: null });
  });

  it('never touches non-OtomaX packages and flags bad rows', async () => {
    const admin = await adminToken();
    const seedPkg = await prisma.package.findFirstOrThrow({ where: { supplierName: null } });
    const res = await request(app)
      .post('/api/admin/product-updater/preview')
      .set(auth(admin))
      .send(body([
        { provider: 'INDOSAT', sku: seedPkg.code, name: 'clash', category: 'HARIAN', cost: 1000 },
        { provider: 'INDOSAT', sku: 'ZZ1', name: 'no price', category: 'HARIAN', cost: 0 },
        { provider: 'INDOSAT', sku: 'ZZ2', name: 'dup', category: 'HARIAN', cost: 1000 },
        { provider: 'INDOSAT', sku: 'ZZ2', name: 'dup', category: 'HARIAN', cost: 1000 },
        { provider: 'INDOSAT', sku: 'bad code!', name: 'x', category: 'HARIAN', cost: 1000 },
      ]));
    const errors = res.body.rows.filter((r: { status: string }) => r.status === 'ERROR').map((r: { error: string }) => r.error);
    expect(errors).toHaveLength(4);
    expect(errors[0]).toMatch(/sudah dipakai/);
    const staff = await adminToken('STAFF');
    expect((await request(app).post('/api/admin/product-updater/preview').set(auth(staff)).send(body(INDOSAT))).status).toBe(403);
  });
});

describe('Detail Produk CSV (meeting 5 Dec 2026)', () => {
  const XL = [
    { provider: 'XL', sku: 'X10', name: 'Xl 10.000', category: 'Pulsa', agentPrice: 11500 },
    { provider: 'XL', sku: 'XDH3', name: '3GB Full 24 Jam 30 Hari', category: 'XL Data All jaringan 24 Jam 30 Hari', agentPrice: 25000 },
  ];

  it('a new product needs a Harga Modal above 0 before apply', async () => {
    const admin = await adminToken();
    const preview = await request(app).post('/api/admin/product-updater/preview').set(auth(admin)).send(raw(XL));
    expect(preview.body.rows.map((r: { status: string; needsCost: boolean }) => [r.status, r.needsCost])).toEqual([['NEW', true], ['NEW', true]]);
    const refused = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(raw(XL));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('NEW_PRODUCT_COST_MISSING');
    expect(await prisma.package.count({ where: { code: { in: ['X10', 'XDH3'] } } })).toBe(0);

    const withCost = XL.map((r) => ({ ...r, cost: r.sku === 'X10' ? 10944 : 24450 }));
    const res = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(raw(withCost));
    expect(res.status).toBe(200);
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'X10' } })).toMatchObject({ supplierName: 'OtomaX', supplierSku: 'X10', hargaBeli: 10944, hargaAgen: 11500, isActive: true });
    // long group names still give valid ids (≤ 40 chars) and category keys (≤ 60)
    const xl = await prisma.segment.findUniqueOrThrow({ where: { slug: 'paket-xl' }, include: { publishedVersion: true } });
    expect(Object.keys((xl.publishedVersion!.tree as { nodes: object }).nodes).every((id) => id.length <= 40)).toBe(true);
    expect((await prisma.package.findUniqueOrThrow({ where: { code: 'XDH3' } })).category.length).toBeLessThanOrEqual(60);
    const history = await request(app).get('/api/admin/product-updater').set(auth(admin));
    expect(history.body.history[0].summary.source).toBe('DETAIL_PRODUK');
  });

  it('keeps Tidak Aktif as set on the Paket page and leaves that product out of the tile', async () => {
    const admin = await adminToken();
    const x10 = await prisma.package.findUniqueOrThrow({ where: { code: 'X10' } });
    await request(app).put(`/api/admin/packages/${x10.id}`).set(auth(admin)).send({ isActive: false });
    const res = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(raw(XL.map((r) => ({ ...r, name: r.name + ' baru' }))));
    expect(res.status).toBe(200);
    expect(res.body.rows.find((r: { sku: string }) => r.sku === 'X10')).toMatchObject({ status: 'DETAILS_CHANGED', isActive: false });
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'X10' } })).toMatchObject({ isActive: false, name: 'Xl 10.000 baru' });
    const xl = await prisma.segment.findUniqueOrThrow({ where: { slug: 'paket-xl' }, include: { publishedVersion: true } });
    const rows = (xl.publishedVersion!.tree as { nodes: { cat: { rows: { label: string }[] } } }).nodes.cat.rows;
    expect(rows.map((r) => r.label)).toEqual(['XL Data All jaringan 24 Jam 30 Hari']);
    // the export still lists it, so uploading the export back does not archive it
    const exp = await request(app).get('/api/admin/product-updater/export').set(auth(admin));
    expect(exp.body.rows.map((r: { code: string }) => r.code)).toEqual(expect.arrayContaining(['X10', 'XDH3']));

    // the Aktif switch alone republishes the tile: the Pulsa category comes back with X10
    await request(app).put(`/api/admin/packages/${x10.id}`).set(auth(admin)).send({ isActive: true });
    const back = await prisma.segment.findUniqueOrThrow({ where: { slug: 'paket-xl' }, include: { publishedVersion: true } });
    expect((back.publishedVersion!.tree as { nodes: { cat: { rows: { label: string }[] } } }).nodes.cat.rows.map((r) => r.label)).toEqual(['Pulsa', 'XL Data All jaringan 24 Jam 30 Hari']);
    // neither a Tidak Aktif product nor an archived one reaches the app (meeting 11 Dec: hide, do not grey out)
    const xdh3 = await prisma.package.findUniqueOrThrow({ where: { code: 'XDH3' } });
    await prisma.package.update({ where: { id: xdh3.id }, data: { isActive: false } });
    await prisma.package.update({ where: { id: x10.id }, data: { archivedAt: new Date(), isActive: false } });
    const { token } = await registerAgent('Greyed');
    const tree = await request(app).get('/api/agent/segments/paket-xl/tree').set(auth(token));
    const codes = Object.values(tree.body.packages as Record<string, PackagePublic>).map((p) => [p.code, p.isActive]);
    expect(codes.find(([c]) => c === 'XDH3')).toBeUndefined();
    expect(codes.find(([c]) => c === 'X10')).toBeUndefined();
    await prisma.package.update({ where: { id: xdh3.id }, data: { isActive: true } });
    await prisma.package.update({ where: { id: x10.id }, data: { archivedAt: null, isActive: true } });
  });

  it('an upload keeps the names of categories it does not carry', async () => {
    const admin = await adminToken();
    await request(app)
      .post('/api/admin/product-updater/apply')
      .set(auth(admin))
      .send(raw([
        { provider: 'AXIS', sku: 'AXHJ1', name: 'Haji 1GB', category: 'Axis Data Haji & Umrah', cost: 50000, agentPrice: 51000 },
        { provider: 'AXIS', sku: 'AX5', name: 'AXIS REGULER 5K', category: 'Pulsa', cost: 5850, agentPrice: 6400 },
      ]));
    const exp = await request(app).get('/api/admin/product-updater/export').set(auth(admin));
    // labels with punctuation survive the round trip
    expect(exp.body.rows.find((r: { code: string }) => r.code === 'AXHJ1')).toMatchObject({ category: 'Axis Data Haji & Umrah' });
  });
});

describe('OtomaX TSV: Harga Modal only (meeting 5 Dec 2026)', () => {
  const tsv = (rows: [string, number][]) => ({ fileName: 'Produk-20261205.tsv', rows: rows.map(([code, hargaBeli]) => ({ code, name: code, group: 'X', hargaBeli })) });

  it('refuses the whole TSV when it has a Kode the app does not know', async () => {
    const admin = await adminToken();
    const preview = await request(app).post('/api/admin/product-updater/otomax-harga-modal/preview').set(auth(admin)).send(tsv([['DY3', 7700], ['NOPE1', 1000]]));
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ rejected: true, unknown: [expect.objectContaining({ code: 'NOPE1' })] });
    const apply = await request(app).post('/api/admin/product-updater/otomax-harga-modal/apply').set(auth(admin)).send(tsv([['DY3', 7700], ['NOPE1', 1000]]));
    expect(apply.status).toBe(400);
    expect(apply.body.code).toBe('OTOMAX_UNKNOWN_CODES');
    expect((await prisma.package.findUniqueOrThrow({ where: { code: 'DY3' } })).hargaBeli).toBe(8000);
  });

  it('sets only Harga Modal by Kode, warns on app codes the TSV lacks, and counts biller codes as known', async () => {
    const admin = await adminToken('ADMIN');
    await prisma.biller.upsert({ where: { key: 'TEST_PLN' }, update: { checkCode: 'CEKPLNT', payCode: 'BYRPLNT' }, create: { key: 'TEST_PLN', name: 'PLN Test', checkCode: 'CEKPLNT', payCode: 'BYRPLNT' } });
    const before = await prisma.package.findUniqueOrThrow({ where: { code: 'DY3' } });
    const body = tsv([['DY3', 7700], ['FIGH10', 10000], ['DY52', 0], ['CEKPLNT', 0], ['BYRPLNT', -2100]]);
    const preview = await request(app).post('/api/admin/product-updater/otomax-harga-modal/preview').set(auth(admin)).send(body);
    expect(preview.body.rejected).toBe(false);
    const byCode = Object.fromEntries(preview.body.rows.map((r: { code: string }) => [r.code, r]));
    expect(byCode.DY3).toMatchObject({ status: 'CHANGED', oldCost: 8000, cost: 7700 });
    expect(byCode.FIGH10.status).toBe('UNCHANGED');
    expect(byCode.DY52.status).toBe('SKIPPED');
    expect(byCode.BYRPLNT.status).toBe('BILLER');
    expect(preview.body.missing.map((m: { code: string }) => m.code)).toEqual(expect.arrayContaining(['TDH1', '12K']));

    const apply = await request(app).post('/api/admin/product-updater/otomax-harga-modal/apply').set(auth(admin)).send(body);
    expect(apply.status).toBe(200);
    expect(apply.body.summary).toMatchObject({ changed: 1, unchanged: 1, skipped: 1, billers: 2 });
    const after = await prisma.package.findUniqueOrThrow({ where: { code: 'DY3' } });
    expect(after).toMatchObject({ hargaBeli: 7700, hargaAgen: before.hargaAgen, name: before.name, commission: before.commission, isActive: before.isActive });
    expect((await prisma.package.findUniqueOrThrow({ where: { code: 'DY52' } })).hargaBeli).toBe(11000);
    const history = await request(app).get('/api/admin/product-updater').set(auth(admin));
    expect(history.body.history[0].summary).toMatchObject({ source: 'OTOMAX_TSV', counts: { PRICE_CHANGED: 1 } });

    const staff = await adminToken('STAFF');
    expect((await request(app).post('/api/admin/product-updater/otomax-harga-modal/apply').set(auth(staff)).send(body)).status).toBe(403);
  });
});

describe('non-operator OtomaX groups', () => {
  const exported = () =>
    readOtomaxExport([
      ['Aktif', 'Kode', 'Nama', 'Provider', 'Nominal', 'Hrg Beli', 'Hrg Jual', 'Kosong', 'Gangguan'],
      ['1', 'PLN20', 'PLN', 'PLN', '20', '20644.0000', '21600.0000', '0', '0'],
      ['1', 'PLN50', 'PLN', 'PLN', '50', '50644.0000', '51600.0000', '0', '0'],
      ['1', 'DANA10', 'SALDO DANA 10K', 'D', '10', '10350.0000', '10400.0000', '0', '0'],
      ['1', 'VML15', 'ML 15 Diamod', 'VML', '15', '4675.0000', '4700.0000', '0', '0'],
      ['1', 'VMLS1', 'Starlight 30hr + 127 Diamond', 'VML', '1', '196550.0000', '197000.0000', '0', '0'],
    ]);

  it('get their own tiles with the input OtomaX needs as destination', async () => {
    const admin = await adminToken();
    const { rows } = planOtomaxImport(exported());
    const res = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send({ ...body(rows), fileName: 'Produk.tsv' });
    expect(res.status).toBe(200);
    expect(res.body.summary.NEW).toBe(5);
    expect(res.body.segments.map((s: { slug: string; published: boolean }) => [s.slug, s.published])).toEqual([
      ['dana', true],
      ['mobile-legends', true],
      ['token-pln', true],
    ]);
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'PLN20' } })).toMatchObject({
      provider: null, supplierSku: 'PLN20', supplierName: 'OtomaX', category: 'PLN_TOKEN_PLN', name: 'PLN 20K', hargaAgen: 21200,
    });

    const { token } = await registerAgent('Tiles');
    // one category: meter number → packages
    const pln = await request(app).get('/api/agent/segments/token-pln/tree').set(auth(token));
    const plnRoot = pln.body.tree.nodes[pln.body.tree.rootId];
    expect(plnRoot).toMatchObject({ type: 'CustomerIdInput', fields: [expect.objectContaining({ regex: '^[0-9]{11,12}$' })] });
    expect(pln.body.tree.nodes[plnRoot.nextId]).toMatchObject({ type: 'PackagesList', source: { kind: 'CATEGORY', category: 'PLN_TOKEN_PLN' } });
    // e-wallets: any phone number
    const dana = await request(app).get('/api/agent/segments/dana/tree').set(auth(token));
    expect(dana.body.tree.nodes.phone).toMatchObject({ type: 'PhoneNumberInput', allowedProviders: null });
    // a new tile is created on the fly
    expect(await prisma.segment.findUniqueOrThrow({ where: { slug: 'dana' } })).toMatchObject({ label: 'DANA', iconUrl: 'builtin:dana', groupLabel: 'E-Wallet', isActive: true });

    // re-import without Starlight: only that ML package goes, other tiles untouched
    const fewer = planOtomaxImport(exported().filter((r) => r.code !== 'VMLS1')).rows;
    const again = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send({ ...body(fewer), fileName: 'Produk.tsv' });
    expect(again.body.summary).toMatchObject({ ARCHIVED: 1, UNCHANGED: 4 });
    expect((await prisma.package.findUniqueOrThrow({ where: { code: 'VMLS1' } })).isActive).toBe(false);
    // seed demo packages (no OtomaX code) are never touched
    expect((await prisma.package.findUniqueOrThrow({ where: { code: 'ML_86' } })).isActive).toBe(true);
  });

  it('a game order sends user id + zone id as the destination', async () => {
    const { token, agent } = await registerAgent('Gamer');
    await giveSaldo(agent.id, 50000);
    const tree = await request(app).get('/api/agent/segments/mobile-legends/tree').set(auth(token));
    const nodes = tree.body.tree.nodes;
    expect(nodes.idinput.fields.map((f: { key: string }) => f.key)).toEqual(['customerId', 'secondaryId']);
    // Starlight was removed above: one category left, so the id input leads straight to the packages
    expect(nodes[nodes.idinput.nextId]).toMatchObject({ type: 'PackagesList', title: 'Mobile Legends' });
    const vml15 = (Object.values(tree.body.packages) as PackagePublic[]).find((p) => p.code === 'VML15')!;
    const steps: FlowStep[] = [
      { nodeId: 'idinput', type: 'CustomerIdInput', values: { customerId: '12345678', secondaryId: '1234' } },
      { nodeId: nodes.idinput.nextId, type: 'PackagesList', packageId: vml15.id },
    ];
    const trx = await request(app)
      .post('/api/agent/transactions')
      .set(auth(token))
      .send({ segmentId: tree.body.segment.id, treeVersion: tree.body.treeVersion, steps, clientTotal: vml15.hargaAgen, idempotencyKey: 'ml-' + Date.now() });
    expect(trx.status).toBe(201);
    expect(trx.body.transaction).toMatchObject({ customerId: '123456781234', total: 5200 });
  });
});

describe('large catalogs', () => {
  it('pages more than 50 categories, clips long labels, previews the tile', async () => {
    const admin = await adminToken();
    const rows = Array.from({ length: 60 }, (_, i) => ({
      provider: 'SMARTFREN',
      sku: `SFX${i}`,
      name: `Paket ${i}`,
      category: `Voucher Data Smartfren Sangat Panjang Sekali Nama Kategorinya Untuk Wilayah Nomor ${i} Khusus`,
      cost: 10000 + i,
    }));
    const preview = await request(app).post('/api/admin/product-updater/preview').set(auth(admin)).send(body(rows));
    expect(preview.body.tiles).toEqual([expect.objectContaining({ slug: 'paket-smartfren', categories: 60, products: 60, errors: [] })]);
    const res = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(body(rows));
    expect(res.status).toBe(200);
    const seg = await prisma.segment.findUniqueOrThrow({ where: { slug: 'paket-smartfren' }, include: { publishedVersion: true } });
    const nodes = (seg.publishedVersion!.tree as { nodes: Record<string, { rows?: { label: string; childId: string }[] }> }).nodes;
    expect(nodes.cat.rows).toHaveLength(50);
    expect(nodes.cat.rows![49]).toMatchObject({ label: 'Kategori lainnya…', childId: 'cat_2' });
    expect(nodes.cat_2.rows).toHaveLength(11);
    expect(nodes.cat.rows!.every((r) => r.label.length <= 80)).toBe(true);
  });
});

describe('the file as the price list (meeting 26 Nov 2026)', () => {
  const TSEL = [
    { provider: 'TELKOMSEL', sku: 'TS5', name: 'Telkomsel 5K', category: 'PULSA', cost: 5200, agentPrice: 5600, commission: 50, kind: 'PULSA' },
    { provider: 'TELKOMSEL', sku: 'TSMS1', name: 'SMS 100x', category: 'SMS', cost: 2000, agentPrice: 2500, kind: 'SMS' },
    { provider: 'TELKOMSEL', sku: 'TSMS2', name: 'SMS 500x', category: 'SMS', cost: 4000, agentPrice: 4600, kind: 'SMS' },
    { provider: 'TELKOMSEL', sku: 'TTLP1', name: 'Nelpon 60 menit', category: 'TELEPON', cost: 6000, agentPrice: 6700, kind: 'TELEPON' },
  ];

  it('applies HARGA AGEN / KOMISI / JENIS as written and puts JENIS on the category chip', async () => {
    const admin = await adminToken();
    const res = await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(raw(TSEL));
    expect(res.status).toBe(200);
    expect(res.body.summary.NEW).toBe(4);
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'TS5' } })).toMatchObject({ hargaBeli: 5200, hargaAgen: 5600, commission: 50, kind: 'PULSA' });
    // no KOMISI → the Rp 25 default
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'TSMS1' } })).toMatchObject({ hargaAgen: 2500, commission: 25, kind: 'SMS' });

    const { token } = await registerAgent('Jenis');
    const tree = await request(app).get('/api/agent/segments/paket-telkomsel/tree').set(auth(token));
    const lists = Object.values(tree.body.tree.nodes as Record<string, { type: string; kind?: string; source?: { category: string } }>).filter((n) => n.type === 'PackagesList');
    expect(Object.fromEntries(lists.map((n) => [n.source!.category, n.kind ?? null]))).toEqual({
      TELKOMSEL_PULSA: 'PULSA',
      TELKOMSEL_SMS: 'SMS',
      TELKOMSEL_TELEPON: 'TELEPON',
    });
  });

  it('blank cells keep the current values; a new product without HARGA AGEN is an error', async () => {
    const admin = await adminToken();
    const res = await request(app)
      .post('/api/admin/product-updater/preview')
      .set(auth(admin))
      .send(raw([
        // a HARGA MODAL on a product the app has is ignored: nothing changes
        { provider: 'TELKOMSEL', sku: 'TS5', name: 'Telkomsel 5K', category: 'PULSA', cost: 5300 },
        // only the commission changes; modal blank keeps it
        { provider: 'TELKOMSEL', sku: 'TSMS1', name: 'SMS 100x', category: 'SMS', cost: null, commission: 40 },
        { provider: 'TELKOMSEL', sku: 'TSMS2', name: 'SMS 500x', category: 'SMS', cost: 4000, agentPrice: 4600, kind: 'SMS' },
        { provider: 'TELKOMSEL', sku: 'TTLP1', name: 'Nelpon 60 menit', category: 'TELEPON', cost: 6000, agentPrice: 6700 },
        { provider: 'TELKOMSEL', sku: 'TNEW', name: 'Baru tanpa harga', category: 'PULSA', cost: 9000 },
      ]));
    const byCode = Object.fromEntries(res.body.rows.map((r: { sku: string }) => [r.sku, r]));
    expect(byCode.TS5).toMatchObject({ status: 'UNCHANGED', oldCost: 5200, cost: 5200, agentPrice: 5600, commission: 50, kind: 'PULSA' });
    expect(byCode.TSMS1).toMatchObject({ status: 'PRICE_CHANGED', cost: 2000, agentPrice: 2500, oldCommission: 25, commission: 40, kind: 'SMS' });
    expect(byCode.TTLP1).toMatchObject({ status: 'UNCHANGED', kind: 'TELEPON' });
    expect(byCode.TNEW).toMatchObject({ status: 'ERROR', error: 'Harga agen kosong (produk baru)' });
  });

  it('never touches per-agent special prices or commissions', async () => {
    const admin = await adminToken();
    const { agent } = await registerAgent('Spesial');
    const ts5 = await prisma.package.findUniqueOrThrow({ where: { code: 'TS5' } });
    await setPricing('hargaAgen', ts5.id, 5400, agent.id);
    await setPricing('commission', ts5.id, 80, agent.id);
    await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(raw(TSEL.map((r) => (r.sku === 'TS5' ? { ...r, agentPrice: 5700, commission: 60 } : r))));
    expect(await prisma.package.findUniqueOrThrow({ where: { code: 'TS5' } })).toMatchObject({ hargaAgen: 5700, commission: 60 });
    const o = await prisma.agentPackageOverride.findUniqueOrThrow({ where: { agentId_packageId: { agentId: agent.id, packageId: ts5.id } } });
    expect(o).toMatchObject({ hargaAgen: 5400, commission: 80 });
  });

  it('warns when one category mixes JENIS, and "-" clears a JENIS', async () => {
    const admin = await adminToken();
    const mixed = TSEL.map((r) => (r.sku === 'TSMS2' ? { ...r, kind: 'TELEPON' } : r.sku === 'TS5' ? { ...r, kind: 'NONE' } : r));
    const res = await request(app).post('/api/admin/product-updater/preview').set(auth(admin)).send(raw(mixed));
    const byCode = Object.fromEntries(res.body.rows.map((r: { sku: string }) => [r.sku, r]));
    expect(byCode.TSMS1.warnings.join(' ')).toMatch(/Jenis berbeda/);
    expect(byCode.TS5).toMatchObject({ oldKind: 'PULSA', kind: null });
  });

  it('exports the products in the Detail Produk format without Harga Modal, and the export uploads back unchanged', async () => {
    const admin = await adminToken();
    const exp = await request(app).get('/api/admin/product-updater/export').set(auth(admin));
    expect(exp.status).toBe(200);
    const ts5 = exp.body.rows.find((r: { code: string }) => r.code === 'TS5');
    // KATEGORI is the chip label the app shows, so uploading it back keeps the label
    expect(ts5).toMatchObject({ operator: 'TELKOMSEL', category: 'Pulsa', hargaAgen: 5700, commission: 60, kind: 'PULSA' });
    expect(ts5).not.toHaveProperty('hargaModal');
    const tsel = exp.body.rows.filter((r: { operator: string }) => r.operator === 'TELKOMSEL');
    const back = await request(app)
      .post('/api/admin/product-updater/preview')
      .set(auth(admin))
      .send(raw(tsel.map((r: { operator: string; code: string; name: string; category: string; description: string; hargaAgen: number; commission: number; kind: string }) => ({
        provider: r.operator, sku: r.code, name: r.name, category: r.category, description: r.description, agentPrice: r.hargaAgen, commission: r.commission, kind: r.kind || undefined,
      }))));
    expect(back.body.summary.UNCHANGED).toBe(tsel.length);
    const staff = await adminToken('STAFF');
    expect((await request(app).get('/api/admin/product-updater/export').set(auth(staff))).status).toBe(403);
  });

  it('reads HARGA AGEN / KOMISI / JENIS added to an OtomaX export', () => {
    const rows = readOtomaxExport([
      ['Aktif', 'Kode', 'Nama', 'Provider', 'Nominal', 'Hrg Beli', 'Hrg Jual', 'Kosong', 'Gangguan', 'Harga Agen', 'Komisi', 'Jenis'],
      ['1', 'XR5', 'XL REGULER 5K', 'X', '5', '5850.0000', '6000.0000', '0', '0', '6300', '30', 'pulsa'],
      ['1', 'XR10', 'XL REGULER 10K', 'X', '10', '10800.0000', '11000.0000', '0', '0', '', '', ''],
    ]);
    const planned = planOtomaxImport(rows).rows;
    expect(planned.find((r) => r.sku === 'XR5')).toMatchObject({ cost: 5850, agentPrice: 6300, commission: 30, kind: 'PULSA' });
    expect(planned.find((r) => r.sku === 'XR10')).not.toHaveProperty('agentPrice');
  });

  it('an operator-routed tile carries openKind to the app', async () => {
    const admin = await adminToken();
    const created = await request(app).post('/api/admin/segments').set(auth(admin)).send({ slug: 'sms', label: 'SMS', iconUrl: 'builtin:sms', isActive: true, routeByOperator: true, openKind: 'SMS' });
    expect(created.status).toBe(201);
    const { token } = await registerAgent('Openkind');
    const home = await request(app).get('/api/agent/home').set(auth(token));
    expect(home.body.segments.find((s: { slug: string }) => s.slug === 'sms')).toMatchObject({ routeByOperator: true, openKind: 'SMS' });
  });
});

describe('a tile an admin turned off (23 Dec 2026)', () => {
  const VFF5 = { provider: null, tile: 'FF', sku: 'VFF5', name: 'Free Fire 5 Diamond', category: 'Diamond', cost: 1400, agentPrice: 1900 };
  const VFF12 = { ...VFF5, sku: 'VFF12', name: 'Free Fire 12 Diamond', cost: 2600, agentPrice: 3100 };
  const upload = async (admin: string, rows: unknown[]) => (await request(app).post('/api/admin/product-updater/apply').set(auth(admin)).send(body(rows)).expect(200)).body;
  const freeFire = () => prisma.segment.findUniqueOrThrow({ where: { slug: 'free-fire' } });
  const setStatus = async (admin: string, code: string, isActive: boolean) => {
    const p = await prisma.package.findUniqueOrThrow({ where: { code } });
    await request(app).put(`/api/admin/packages/${p.id}`).set(auth(admin)).send({ isActive }).expect(200);
  };

  it('stays off through an upload and a product status change, and its tree still follows', async () => {
    const admin = await adminToken();
    expect((await upload(admin, [VFF5])).segments).toMatchObject([{ slug: 'free-fire', published: true, isActive: true }]);
    await request(app).put(`/api/admin/segments/${(await freeFire()).id}`).set(auth(admin)).send({ isActive: false }).expect(200);

    expect((await upload(admin, [VFF5])).segments).toMatchObject([{ slug: 'free-fire', published: false, isActive: false }]);
    const versionBefore = (await freeFire()).publishedVersionId;
    expect((await upload(admin, [VFF5, { ...VFF12, category: 'Membership' }])).segments).toMatchObject([{ published: true, categories: 2, isActive: false }]);
    expect((await freeFire()).publishedVersionId).not.toBe(versionBefore);

    await setStatus(admin, 'VFF12', false);
    expect((await freeFire()).isActive).toBe(false);
    await setStatus(admin, 'VFF12', true);
    expect((await freeFire()).isActive).toBe(false);
  });

  it('a tile turned off because its products ran out comes back with the first Aktif one', async () => {
    const admin = await adminToken();
    await request(app).put(`/api/admin/segments/${(await freeFire()).id}`).set(auth(admin)).send({ isActive: true }).expect(200);
    await setStatus(admin, 'VFF5', false);
    expect((await freeFire()).isActive).toBe(true);
    await setStatus(admin, 'VFF12', false);
    expect((await freeFire()).isActive).toBe(false);
    await setStatus(admin, 'VFF5', true);
    expect((await freeFire()).isActive).toBe(true);
  });
});
