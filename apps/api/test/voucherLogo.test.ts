import request from 'supertest';
import { beforeAll, expect, it } from 'vitest';
import { auditLog, files } from '../src/db/schema.js';
import { getVoucherLogo } from '../src/settings/voucherLogo.js';
import {
  bearer,
  describeWithDb,
  makeUser,
  signIn,
  testApp,
  testServices,
  useTestDb,
} from './helpers.js';

/** The smallest valid PNG: one transparent pixel. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describeWithDb('Record Voucher logo', () => {
  const t = useTestDb();
  let app: ReturnType<typeof testApp>;
  beforeAll(() => {
    app = testApp({ services: testServices(t.db).services });
  });

  it('lets an admin upload a logo, used everywhere, and go back to the original', async () => {
    await makeUser(t.db, { email: 'admin@company.com', roles: ['admin'] });
    await makeUser(t.db, { email: 'rahul@company.com' });
    const admin = (await signIn(app, 'admin@company.com')).token;
    const rahul = (await signIn(app, 'rahul@company.com')).token;

    const original = await request(app).get('/api/v1/voucher-logo').expect(200);
    expect(original.headers['content-type']).toMatch(/^image\//);
    let info = await request(app).get('/api/v1/voucher-logo/info').expect(200);
    expect(info.body).toMatchObject({ custom: false, hasLogo: true });

    // Only an admin can change it, and only to a PNG or JPG.
    await request(app)
      .put('/api/v1/admin/settings/voucher-logo')
      .set(bearer(rahul))
      .attach('file', PNG, 'logo.png')
      .expect(403);
    const bad = await request(app)
      .put('/api/v1/admin/settings/voucher-logo')
      .set(bearer(admin))
      .attach('file', Buffer.from('%PDF-1.4 not a logo'), 'logo.png')
      .expect(400);
    expect(bad.body.error.message).toMatch(/PNG or JPG/);

    const put = await request(app)
      .put('/api/v1/admin/settings/voucher-logo')
      .set(bearer(admin))
      .attach('file', PNG, 'logo.png')
      .expect(200);
    expect(put.body).toMatchObject({ custom: true, hasLogo: true });
    expect(put.body.version).not.toBe(info.body.version);

    const served = await request(app).get('/api/v1/voucher-logo').expect(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(Buffer.from(served.body).equals(PNG)).toBe(true);
    await request(app)
      .get('/api/v1/voucher-logo')
      .set('If-None-Match', served.headers.etag!)
      .expect(304);
    expect((await getVoucherLogo(t.db))?.data.equals(PNG)).toBe(true);

    // Replacing it keeps only the newest file.
    await request(app)
      .put('/api/v1/admin/settings/voucher-logo')
      .set(bearer(admin))
      .attach('file', PNG, 'again.png')
      .expect(200);
    expect(await t.db.select({ id: files.id }).from(files)).toHaveLength(1);

    info = await request(app)
      .delete('/api/v1/admin/settings/voucher-logo')
      .set(bearer(admin))
      .expect(200);
    expect(info.body).toMatchObject({ custom: false, hasLogo: true });
    expect(await t.db.select({ id: files.id }).from(files)).toHaveLength(0);
    const back = await request(app).get('/api/v1/voucher-logo').expect(200);
    expect(Buffer.from(back.body).equals(Buffer.from(original.body))).toBe(true);

    const actions = (await t.db.select({ action: auditLog.action }).from(auditLog)).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(['settings.voucher_logo_updated', 'settings.voucher_logo_reset']),
    );
  });
});
