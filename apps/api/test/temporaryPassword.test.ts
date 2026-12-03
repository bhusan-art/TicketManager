import request from 'supertest';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newTemporaryPassword } from '../src/auth/crypto.js';
import { auditLog, users } from '../src/db/schema.js';
import {
  bearer,
  describeWithDb,
  makeUser,
  outbox,
  signIn,
  testServices,
  useTestDb,
} from './helpers.js';

describe('newTemporaryPassword', () => {
  it('makes readable passwords that meet the rules and differ each time', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const p = newTemporaryPassword();
      expect(p).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).not.toMatch(/[01OlI]/);
      seen.add(p);
    }
    expect(seen.size).toBe(50);
  });
});

describeWithDb('temporary password, changed at first sign-in', () => {
  const t = useTestDb();
  let ctx: ReturnType<typeof testServices>;
  let auth: { Authorization: string };

  beforeAll(() => {
    ctx = testServices(t.db);
  });
  beforeEach(async () => {
    const admin = await makeUser(t.db, { roles: ['admin', 'employee'] });
    auth = bearer((await signIn(ctx.app, admin.email)).token);
  });

  const login = (email: string, password: string) =>
    request(ctx.app).post('/api/v1/auth/login').send({ email, password });

  it('creates a user with a temporary password, sends no email, and forces a new one', async () => {
    const res = await request(ctx.app)
      .post('/api/v1/admin/users')
      .set(auth)
      .send({
        email: 'rahul@company.com',
        name: 'Rahul',
        roles: ['employee'],
        firstSignIn: 'temporary_password',
      });
    expect(res.status).toBe(201);
    const temporary = res.body.temporaryPassword as string;
    expect(temporary).toMatch(/^\S{4}-\S{4}-\S{4}$/);
    expect(res.body).toMatchObject({ hasPassword: true, mustChangePassword: true });
    expect(await outbox(t.db)).toHaveLength(0);
    // Never stored or audited in the clear.
    const audit = await t.db.select().from(auditLog);
    expect(JSON.stringify(audit)).not.toContain(temporary);

    // Signing in with it gives no session, only a token to choose a password.
    const first = await login('rahul@company.com', temporary);
    expect(first.status).toBe(200);
    expect(first.body.passwordChangeRequired).toBe(true);
    expect(first.body.accessToken).toBeUndefined();
    expect(first.headers['set-cookie']).toBeUndefined();

    const reset = (password: string) =>
      request(ctx.app)
        .post('/api/v1/auth/password/reset')
        .send({ token: first.body.token, password });
    const same = await reset(temporary);
    expect(same.status).toBe(400);
    expect(same.body.error.message).toMatch(/different from the temporary/);

    expect((await reset('Rahul#2026new')).status).toBe(204);
    expect((await login('rahul@company.com', temporary)).status).toBe(401);
    const ok = await login('rahul@company.com', 'Rahul#2026new');
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
    const [row] = await t.db.select().from(users).where(eq(users.email, 'rahul@company.com'));
    expect(row!.mustChangePassword).toBe(false);
  });

  it('uses the password the admin typed, if it meets the rules', async () => {
    const weak = await request(ctx.app)
      .post('/api/v1/admin/users')
      .set(auth)
      .send({
        email: 'a@company.com',
        name: 'A',
        roles: ['employee'],
        firstSignIn: 'temporary_password',
        temporaryPassword: 'short',
      });
    expect(weak.status).toBe(400);
    const res = await request(ctx.app)
      .post('/api/v1/admin/users')
      .set(auth)
      .send({
        email: 'a@company.com',
        name: 'A',
        roles: ['employee'],
        firstSignIn: 'temporary_password',
        temporaryPassword: 'Welcome#2026',
      });
    expect(res.status).toBe(201);
    expect(res.body.temporaryPassword).toBe('Welcome#2026');
    expect((await login('a@company.com', 'Welcome#2026')).body.passwordChangeRequired).toBe(true);
  });

  it('still emails an invite by default, and nothing with firstSignIn none', async () => {
    await request(ctx.app)
      .post('/api/v1/admin/users')
      .set(auth)
      .send({ email: 'b@company.com', name: 'B', roles: ['employee'] });
    await request(ctx.app)
      .post('/api/v1/admin/users')
      .set(auth)
      .send({ email: 'c@company.com', name: 'C', roles: ['employee'], firstSignIn: 'none' });
    const mail = await outbox(t.db);
    expect(mail.map((m) => m.to)).toEqual([['b@company.com']]);
  });

  it('lets an admin give an existing user a temporary password, signing them out', async () => {
    const user = await makeUser(t.db);
    const before = await signIn(ctx.app, user.email);
    const res = await request(ctx.app)
      .post(`/api/v1/admin/users/${user.id}/temporary-password`)
      .set(auth)
      .send({});
    expect(res.status).toBe(200);
    const temporary = res.body.temporaryPassword as string;
    // Their old session can no longer refresh.
    const refresh = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', before.cookie);
    expect(refresh.status).toBe(401);
    expect((await login(user.email, temporary)).body.passwordChangeRequired).toBe(true);
  });

  it('is admin only', async () => {
    const user = await makeUser(t.db);
    const { token } = await signIn(ctx.app, user.email);
    const res = await request(ctx.app)
      .post(`/api/v1/admin/users/${user.id}/temporary-password`)
      .set(bearer(token))
      .send({});
    expect(res.status).toBe(403);
  });
});
