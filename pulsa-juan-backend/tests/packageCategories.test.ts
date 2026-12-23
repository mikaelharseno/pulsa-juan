import { FlowStep, ListNode, listedPackageIds, PackagePublic, PackagesList, SegmentTree } from 'pulsa-juan-common';

import { splitKategori } from '../src/service/productUpdater.service';
import { adminToken, app, auth, giveSaldo, prisma, registerAgent, request, resetDb } from './helpers';

// A package has one main category (Package.category) and can have extra ones in the same tile, each with its own sortOrder.

const PULSA = 'TELKOMSEL_PULSA';
const DATA = 'TELKOMSEL_DATA';
const PROMO = 'TELKOMSEL_PROMO';
const HEMAT = 'TELKOMSEL_HEMAT';
const row = (sku: string, name: string, category: string, cost: number, kind = 'PULSA') => ({ provider: 'TELKOMSEL', sku, name, category, cost, agentPrice: cost + 500, kind });
const TELKOMSEL = [
  row('S5', 'Tsel 5.000', 'Pulsa', 5200),
  row('S10', 'Tsel 10.000', 'Pulsa', 10200),
  row('S20', 'Tsel 20.000', 'Pulsa', 20200),
  row('TDA', 'Data 1GB', 'Data', 9000, 'SMS'),
  row('TDB', 'Data 2GB', 'Data', 15000, 'SMS'),
];

let admin: string;
let agent: string;

beforeAll(async () => {
  await resetDb();
  admin = await adminToken();
  const registered = await registerAgent('Kategori');
  agent = registered.token;
  await giveSaldo(registered.agent.id, 500_000);
  await updater('apply', TELKOMSEL);
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function updater(action: 'preview' | 'apply', rows: unknown[]) {
  const res = await request(app).post(`/api/admin/product-updater/${action}`).set(auth(admin)).send({ fileName: 'telkomsel.csv', rows });
  expect([res.status, res.body.message]).toEqual([200, undefined]);
  return res.body;
}
const byCode = (code: string) => prisma.package.findUniqueOrThrow({ where: { code }, include: { extraCategories: true } });
async function save(code: string, body: object) {
  return request(app).put(`/api/admin/packages/${(await byCode(code)).id}`).set(auth(admin)).send(body);
}
async function move(code: string, category: string, direction: 'UP' | 'DOWN') {
  return request(app).post(`/api/admin/packages/${(await byCode(code)).id}/move`).set(auth(admin)).send({ category, direction });
}
/** Paket Telkomsel as the agent's app gets it. */
async function appTile() {
  const { body } = await request(app).get('/api/agent/segments/paket-telkomsel/tree').set(auth(agent));
  const tree = body.tree as SegmentTree;
  const packages = body.packages as Record<string, PackagePublic>;
  const rows = (tree.nodes.cat as ListNode).rows;
  const listOf = (label: string) => tree.nodes[rows.find((r) => r.label === label)!.childId] as PackagesList;
  return { body, rows, listOf, labels: rows.map((r) => r.label), codes: (label: string) => listedPackageIds(listOf(label), packages).map((id) => packages[id].code) };
}

describe('extra categories from the Paket page', () => {
  it('a tile without extra categories is sent by category, as before', async () => {
    const tile = await appTile();
    expect(tile.labels).toEqual(['Pulsa', 'Data']);
    expect(tile.listOf('Pulsa').source).toEqual({ kind: 'CATEGORY', category: PULSA });
    expect(Object.values(tile.body.packages as Record<string, PackagePublic>).some((p) => 'extraCategories' in p)).toBe(false);
  });

  it('one product shows in two categories; the new button comes last and has no JENIS', async () => {
    const res = await save('S10', { extraCategories: [{ category: PROMO }] });
    expect(res.status).toBe(200);
    expect(res.body.extraCategories).toEqual([{ category: PROMO, sortOrder: 6 }]);
    const tile = await appTile();
    expect(tile.labels).toEqual(['Pulsa', 'Data', 'Promo']);
    expect(tile.codes('Pulsa')).toEqual(['S5', 'S10', 'S20']);
    expect(tile.codes('Promo')).toEqual(['S10']);
    expect(tile.rows[2].sublabel).toBe('1 paket · mulai Rp 10.700');
    expect(tile.listOf('Pulsa').kind).toBe('PULSA');
    expect(tile.listOf('Promo').kind).toBeUndefined();
    // installed apps only know the main category, so this list is sent as ids
    expect(tile.listOf('Promo').source).toEqual({ kind: 'IDS', packageIds: [(await byCode('S10')).id] });
    expect(tile.listOf('Pulsa').source.kind).toBe('CATEGORY');
  });

  it('an order from the extra category goes through at the same price', async () => {
    const tile = await appTile();
    const promo = tile.rows[2];
    const order = (packageId: string) => {
      const steps: FlowStep[] = [
        { nodeId: 'phone', type: 'PhoneNumberInput', phoneNumber: '081234567890' },
        { nodeId: 'cat', type: 'ListNode', rowId: promo.id },
        { nodeId: promo.childId, type: 'PackagesList', packageId },
      ];
      return request(app).post('/api/agent/transactions').set(auth(agent)).send({ segmentId: tile.body.segment.id, treeVersion: tile.body.treeVersion, steps, clientTotal: 10700, idempotencyKey: `kat-${packageId}` });
    };
    const ok = await order((await byCode('S10')).id);
    expect(ok.status).toBe(201);
    expect(ok.body.transaction.total).toBe(10700);
    // S5 is not in Promo
    expect((await order((await byCode('S5')).id)).status).toBe(400);
  });

  it('each category keeps its own order, and an equal position puts the main category first', async () => {
    await save('S5', { extraCategories: [{ category: PROMO, sortOrder: 9 }] });
    expect((await appTile()).codes('Promo')).toEqual(['S10', 'S5']);
    expect((await appTile()).codes('Pulsa')).toEqual(['S5', 'S10', 'S20']);
    // Data starts at 4: an extra category at 4 comes after it, at 3 before it
    await save('S5', { extraCategories: [{ category: PROMO, sortOrder: 4 }] });
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data', 'Promo']);
    await save('S5', { extraCategories: [{ category: PROMO, sortOrder: 3 }] });
    expect((await appTile()).labels).toEqual(['Pulsa', 'Promo', 'Data']);
    await save('S5', { extraCategories: [] });
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data', 'Promo']);
  });

  it('refuses another tile, the main category and a category given twice', async () => {
    const refused = async (extraCategories: object[]) => {
      const res = await save('S10', { extraCategories });
      expect(res.status).toBe(400);
      return res.body.message ?? res.body.error?.message ?? JSON.stringify(res.body);
    };
    expect(await refused([{ category: 'XL_PROMO' }])).toContain('awali dengan TELKOMSEL_');
    expect(await refused([{ category: PULSA }])).toContain('sudah dipilih');
    expect(await refused([{ category: PROMO }, { category: PROMO }])).toContain('sudah dipilih');
    expect((await byCode('S10')).extraCategories).toHaveLength(1);
  });

  it('a save without extraCategories keeps them; Nonaktif takes the button away and Aktif brings it back', async () => {
    await save('S10', { isActive: false, isDisrupted: false });
    expect((await byCode('S10')).extraCategories).toHaveLength(1);
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data']);
    await save('S10', { isActive: true, isDisrupted: true });
    expect((await appTile()).codes('Promo')).toEqual(['S10']);
    await save('S10', { isActive: true, isDisrupted: false });
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data', 'Promo']);
  });

  it('a new main category drops the extra one it equals', async () => {
    await save('S20', { extraCategories: [{ category: HEMAT }, { category: PROMO }] });
    await save('S20', { category: HEMAT, isActive: true });
    expect((await byCode('S20')).extraCategories.map((e) => e.category)).toEqual([PROMO]);
    await save('S20', { category: PULSA, isActive: true, extraCategories: [] });
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data', 'Promo']);
  });

  it('the Paket page lists and counts a category with its extra packages', async () => {
    const list = await request(app).get('/api/admin/packages').query({ category: PROMO }).set(auth(admin));
    expect(list.body.packages.map((p: { code: string }) => p.code)).toEqual(['S10']);
    const cats = await request(app).get('/api/admin/packages/categories').set(auth(admin));
    expect(cats.body.categories).toEqual(expect.arrayContaining([{ category: PULSA, count: 3 }, { category: PROMO, count: 1 }]));
  });
});

describe('moving a product one place up or down', () => {
  const pulsaAndPromo = async () => {
    const tile = await appTile();
    return [tile.codes('Pulsa').join(' '), tile.codes('Promo').join(' ')];
  };

  it('changes only the category it is moved in', async () => {
    await save('S5', { extraCategories: [{ category: PROMO }] });
    expect(await pulsaAndPromo()).toEqual(['S5 S10 S20', 'S10 S5']);
    expect((await move('S5', PROMO, 'UP')).status).toBe(204);
    expect(await pulsaAndPromo()).toEqual(['S5 S10 S20', 'S5 S10']);
    await move('S5', PULSA, 'DOWN');
    expect(await pulsaAndPromo()).toEqual(['S10 S5 S20', 'S5 S10']);
    await move('S5', PULSA, 'UP');
    expect(await pulsaAndPromo()).toEqual(['S5 S10 S20', 'S5 S10']);
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data', 'Promo']);
  });

  it('the first cannot go up and the last cannot go down', async () => {
    await move('S5', PULSA, 'UP');
    await move('S20', PULSA, 'DOWN');
    expect((await pulsaAndPromo())[0]).toBe('S5 S10 S20');
    expect((await move('TDA', PULSA, 'UP')).status).toBe(404);
  });

  it('moves one place even when every product has the same Urutan', async () => {
    await prisma.package.updateMany({ where: { category: PULSA }, data: { sortOrder: 1 } });
    await move('S20', PULSA, 'UP');
    expect((await pulsaAndPromo())[0]).toBe('S5 S20 S10');
    await move('S20', PULSA, 'DOWN');
    expect((await pulsaAndPromo())[0]).toBe('S5 S10 S20');
    expect((await byCode('S5')).sortOrder).toBe(1);
  });
});

describe('extra categories in the Detail Produk file', () => {
  const withKategori = (code: string, category: string) => TELKOMSEL.map((r) => (r.sku === code ? { ...r, category } : r));
  const previewRow = (body: { rows: { sku: string; status: string; categoryLabel: string; warnings: string[] }[] }, sku: string) => body.rows.find((r) => r.sku === sku)!;

  it('splits a KATEGORI cell', () => {
    expect(splitKategori('TELKOMSEL', 'Pulsa')).toEqual(['Pulsa']);
    expect(splitKategori('TELKOMSEL', ' Pulsa | Promo|| pulsa ')).toEqual(['Pulsa', 'Promo']);
    expect(splitKategori('TELKOMSEL', 'Grab / OVO')).toEqual(['Grab / OVO']);
  });

  it('a file without the extra categories warns and removes them', async () => {
    const preview = await updater('preview', TELKOMSEL);
    expect(previewRow(preview, 'S10')).toMatchObject({ status: 'DETAILS_CHANGED', warnings: ['Kategori tambahan dihapus: Promo'] });
    expect((await byCode('S10')).extraCategories).toHaveLength(1);
    await updater('apply', TELKOMSEL);
    expect(await prisma.packageExtraCategory.count()).toBe(0);
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data']);
  });

  it('"Pulsa | Promo" adds one, keeps its position in later uploads, and exports back unchanged', async () => {
    const rows = withKategori('S10', 'Pulsa | Promo');
    const preview = await updater('preview', rows);
    expect(preview.summary).toMatchObject({ DETAILS_CHANGED: 1, UNCHANGED: 4 });
    expect(previewRow(preview, 'S10').categoryLabel).toBe('Pulsa | Promo');
    expect(preview.tiles[0]).toMatchObject({ categories: 3, products: 5, errors: [] });
    await updater('apply', rows);
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data', 'Promo']);
    expect((await byCode('S10')).extraCategories).toEqual([expect.objectContaining({ category: PROMO, sortOrder: 6 })]);

    await prisma.packageExtraCategory.updateMany({ data: { sortOrder: 40 } });
    expect((await updater('apply', rows)).summary.UNCHANGED).toBe(5);
    expect((await byCode('S10')).extraCategories[0].sortOrder).toBe(40);

    const { body } = await request(app).get('/api/admin/product-updater/export').set(auth(admin));
    const exported = body.rows.filter((r: { operator: string }) => r.operator === 'TELKOMSEL');
    expect(exported.find((r: { code: string }) => r.code === 'S10').category).toBe('Pulsa | Promo');
    const back = await updater('preview', exported.map((r: { operator: string; code: string; name: string; category: string; hargaAgen: number; kind: string }) => ({ provider: r.operator, sku: r.code, name: r.name, category: r.category, agentPrice: r.hargaAgen, kind: r.kind })));
    expect(back.summary.UNCHANGED).toBe(5);
  });

  it('the order of the extra categories is not a change; swapping the main one is', async () => {
    await updater('apply', withKategori('S10', 'Pulsa | Promo | Hemat'));
    expect((await updater('preview', withKategori('S10', 'Pulsa | Hemat | Promo'))).summary.UNCHANGED).toBe(5);
    await updater('apply', withKategori('S10', 'Promo | Pulsa'));
    expect(await byCode('S10')).toMatchObject({ category: PROMO, extraCategories: [{ category: PULSA }] });
    expect((await appTile()).codes('Pulsa')).toEqual(['S5', 'S20', 'S10']);
  });

  it('a product removed by the file leaves its extra categories too', async () => {
    await updater('apply', TELKOMSEL.filter((r) => r.sku !== 'S10'));
    expect((await appTile()).labels).toEqual(['Pulsa', 'Data']);
    expect(DATA).toBe((await byCode('TDA')).category);
  });
});
