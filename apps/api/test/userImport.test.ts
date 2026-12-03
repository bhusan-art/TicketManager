import { readUserCsv } from '@ticketmanager/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { departments, users } from '../src/db/schema.js';
import {
  bearer,
  describeWithDb,
  makeUser,
  outbox,
  signIn,
  testServices,
  useTestDb,
} from './helpers.js';

describeWithDb('admin: import users from CSV', () => {
  const t = useTestDb();
  let ctx: ReturnType<typeof testServices>;
  let auth: { Authorization: string };

  beforeAll(() => {
    ctx = testServices(t.db);
  });
  beforeEach(async () => {
    const admin = await makeUser(t.db, { roles: ['admin', 'employee'] });
    auth = bearer((await signIn(ctx.app, admin.email)).token);
    await t.db.insert(departments).values({ name: 'Operations', code: 'OPS' });
  });

  const importCsv = (csv: string, opts: { apply?: boolean; sendInvites?: boolean } = {}) =>
    request(ctx.app)
      .post('/api/v1/admin/users/import')
      .set(auth)
      .send({ rows: readUserCsv(csv).rows, ...opts });

  const byEmail = async (email: string) =>
    (await t.db.select().from(users).where(eq(users.email, email)))[0];

  it('previews without saving, then adds people with managers from the same file', async () => {
    const csv = [
      'Email,Name,Employee ID,Department,Reporting manager,Roles,Type',
      'neha@real.co,Neha Joshi,EMP-2,ops,rahul@real.co,employee,contractual',
      'rahul@real.co,Rahul Mehta,EMP-1,Operations,,employee;manager,',
    ].join('\n');

    const preview = await importCsv(csv);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ applied: false, counts: { create: 2, error: 0 } });
    expect(await byEmail('neha@real.co')).toBeUndefined();

    const done = await importCsv(csv, { apply: true });
    expect(done.body).toMatchObject({ applied: true, counts: { create: 2 }, invitesSent: 2 });
    const rahul = await byEmail('rahul@real.co');
    const neha = await byEmail('neha@real.co');
    expect(rahul!.roles).toEqual(['employee', 'manager']);
    expect(neha).toMatchObject({
      managerId: rahul!.id,
      employeeCode: 'EMP-2',
      employmentType: 'contractual',
    });
    expect((await outbox(t.db)).map((m) => m.to[0]).sort()).toEqual([
      'neha@real.co',
      'rahul@real.co',
    ]);
  });

  it('replaces placeholder emails, unlinks old Google sign-in and keeps blank fields', async () => {
    const old = await makeUser(t.db, {
      email: 'demo1@example.com',
      name: 'Demo One',
      designation: 'Engineer',
      googleSub: 'google-123',
      password: null,
    });
    const coded = await makeUser(t.db, { email: 'demo2@example.com', employeeCode: 'E-7' });

    const res = await importCsv(
      [
        'current_email,email,name,employee_code,designation',
        'demo1@example.com,one@real.co,,,',
        ',two@real.co,,E-7,',
      ].join('\n'),
      { apply: true },
    );
    expect(res.body.counts).toMatchObject({ update: 2, error: 0 });
    expect(res.body.rows[0]).toMatchObject({
      previousEmail: 'demo1@example.com',
      changes: ['email'],
    });

    const one = (await t.db.select().from(users).where(eq(users.id, old.id)))[0]!;
    expect(one).toMatchObject({
      email: 'one@real.co',
      name: 'Demo One',
      designation: 'Engineer',
      googleSub: null,
    });
    expect((await t.db.select().from(users).where(eq(users.id, coded.id)))[0]!.email).toBe(
      'two@real.co',
    );
    // Only the user who never set a password gets a fresh set-password link.
    expect((await outbox(t.db)).map((m) => m.to[0])).toEqual(['one@real.co']);
  });

  it('lets two people swap addresses', async () => {
    const a = await makeUser(t.db, { email: 'a@x.co' });
    const b = await makeUser(t.db, { email: 'b@x.co' });
    const res = await importCsv('current_email,email\na@x.co,b@x.co\nb@x.co,a@x.co', {
      apply: true,
      sendInvites: false,
    });
    expect(res.body.counts.error).toBe(0);
    expect((await t.db.select().from(users).where(eq(users.id, a.id)))[0]!.email).toBe('b@x.co');
    expect((await t.db.select().from(users).where(eq(users.id, b.id)))[0]!.email).toBe('a@x.co');
  });

  it('saves nothing when any row has a problem, and says which rows', async () => {
    await makeUser(t.db, { email: 'taken@x.co', name: 'Taken' });
    const res = await importCsv(
      [
        'email,name,department,roles,manager_email',
        'ok@x.co,Fine,,,',
        'taken@x.co,Someone,,,',
        'bad-email,Bad,,,',
        'dup@x.co,Dup,Nowhere,boss,',
        'dup@x.co,Dup 2,,,nobody@x.co',
      ].join('\n'),
      { apply: true },
    );
    expect(res.body.applied).toBe(false);
    const errors = Object.fromEntries(
      res.body.rows.map((r: { line: number; errors: string[] }) => [r.line, r.errors]),
    );
    expect(errors[2]).toEqual([]);
    // An existing email without current_email updates that user rather than failing.
    expect(res.body.rows[1].action).toBe('update');
    expect(errors[4]).toEqual(['Email "bad-email" is not a valid email address']);
    expect(errors[5]).toEqual(['No department called "Nowhere"', 'Unknown role: boss']);
    expect(errors[6]).toEqual(['dup@x.co is also on line 5']);
    expect(await byEmail('ok@x.co')).toBeUndefined();
  });

  it('checks managers and the last admin', async () => {
    const plain = await makeUser(t.db, { email: 'plain@x.co' });
    const res = await importCsv(
      [
        'email,name,manager_email,roles',
        'new@x.co,New,plain@x.co,',
        `${(await t.db.select().from(users).where(eq(users.id, plain.id)))[0]!.email},,,employee`,
      ].join('\n'),
    );
    expect(res.body.rows[0].errors).toEqual(['The reporting manager must have the Manager role']);
    expect(res.body.rows[1].action).toBe('unchanged');

    const admins = await t.db.select().from(users);
    const admin = admins.find((u) => u.roles.includes('admin'))!;
    const demote = await importCsv(`email,roles\n${admin.email},employee`);
    expect(demote.body.rows[0].errors).toEqual(['There must be at least one active admin']);
  });

  it('exports everyone in the import layout', async () => {
    await makeUser(t.db, { email: 'z@x.co', name: 'Zed, Jr', whatsappNumber: '919876543210' });
    const res = await request(ctx.app).get('/api/v1/admin/users/export').set(auth);
    expect(res.status).toBe(200);
    const parsed = readUserCsv(res.body.csv);
    expect(parsed.error).toBeNull();
    expect(parsed.rows.find((r) => r.email === 'z@x.co')).toMatchObject({
      current_email: 'z@x.co',
      name: 'Zed, Jr',
      whatsapp: '91 98765 43210',
      roles: 'employee',
    });
  });

  it('PATCH with a new email unlinks Google sign-in', async () => {
    const u = await makeUser(t.db, { email: 'g@x.co', googleSub: 'sub-1' });
    const res = await request(ctx.app)
      .patch(`/api/v1/admin/users/${u.id}`)
      .set(auth)
      .send({ email: 'g2@x.co' });
    expect(res.body).toMatchObject({ email: 'g2@x.co', googleLinked: false });
  });
});
