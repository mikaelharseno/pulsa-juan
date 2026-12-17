import { app, auth, prisma, registerAgent, request, resetDb } from './helpers';

// 17 Dec 2026: a fresh install of app 1.8.0 got 304 "not modified" for /agent/config and showed no banks on
// Pilih Pembayaran. The API now always answers in full and tells phones not to keep a saved copy.

beforeAll(async () => {
  await resetDb();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('API answers are never 304 and never kept on the phone', () => {
  it('/agent/config answers 200 with the banks even when the phone sends an old ETag', async () => {
    const first = await request(app).get('/api/agent/config');
    expect(first.status).toBe(200);
    expect(first.headers.etag).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');

    const again = await request(app).get('/api/agent/config').set('If-None-Match', 'W/"9cd-anything"');
    expect(again.status).toBe(200);
    expect(again.body.bankAccounts.length).toBeGreaterThan(0);
  });

  it('a signed-in request such as /agent/home has no ETag either', async () => {
    const { token } = await registerAgent('Nora');
    const home = await request(app).get('/api/agent/home').set(auth(token));
    expect(home.status).toBe(200);
    expect(home.headers.etag).toBeUndefined();
    expect(home.headers['cache-control']).toBe('no-store');
  });
});
