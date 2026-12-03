import request from 'supertest';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { categories } from '../src/db/schema.js';
import { bearer, describeWithDb, makeUser, signIn, testServices, useTestDb } from './helpers.js';

const PDF = Buffer.from('%PDF-1.4\n%test\n');

describeWithDb('projects and employment types', () => {
  const t = useTestDb();
  let ctx: ReturnType<typeof testServices>;
  let admin: Record<string, string>;
  let accounts: Record<string, string>;
  let rahul: Record<string, string>;
  let neha: Record<string, string>;
  let managerId: string;
  let travel: string;

  beforeAll(() => {
    ctx = testServices(t.db);
  });

  const as = (auth: Record<string, string>) => ({
    get: (path: string) => request(ctx.app).get(`/api/v1${path}`).set(auth),
    post: (path: string, body: object = {}) =>
      request(ctx.app).post(`/api/v1${path}`).set(auth).send(body),
    patch: (path: string, body: object) =>
      request(ctx.app).patch(`/api/v1${path}`).set(auth).send(body),
    delete: (path: string) => request(ctx.app).delete(`/api/v1${path}`).set(auth),
    upload: (path: string) =>
      request(ctx.app).post(`/api/v1${path}`).set(auth).attach('file', PDF, 'bill.pdf'),
  });

  beforeEach(async () => {
    await makeUser(t.db, { email: 'admin@company.com', roles: ['admin'] });
    await makeUser(t.db, { email: 'neha@company.com', name: 'Neha Joshi', roles: ['accounts'] });
    const amit = await makeUser(t.db, { email: 'amit@company.com', roles: ['manager'] });
    managerId = amit.id;
    await makeUser(t.db, { email: 'rahul@company.com', name: 'Rahul Das', managerId });
    await makeUser(t.db, { email: 'priya@company.com', name: 'Priya Nair' });
    admin = bearer((await signIn(ctx.app, 'admin@company.com')).token);
    accounts = bearer((await signIn(ctx.app, 'neha@company.com')).token);
    rahul = bearer((await signIn(ctx.app, 'rahul@company.com')).token);
    neha = accounts;
    [{ id: travel }] = (await t.db
      .insert(categories)
      .values({ name: 'Travel' })
      .returning({ id: categories.id })) as [{ id: string }];
  });

  async function submit(auth: Record<string, string>, projectId: string | null, amount: number) {
    const res = await as(auth).post('/vouchers', {
      expenseKind: projectId ? 'project' : 'office',
      location: 'Pune site',
      purpose: 'Site visit',
      projectId,
      lines: [
        {
          categoryId: travel,
          expenseDate: '2026-11-18',
          description: 'Cab to site',
          amountPaise: amount,
        },
      ],
    });
    expect(res.status).toBe(201);
    await as(auth).upload(`/vouchers/${res.body.id}/lines/${res.body.lines[0].id}/attachments`);
    const v = (await as(auth).get(`/vouchers/${res.body.id}`)).body;
    const sent = await as(auth).post(`/vouchers/${v.id}/submit`, { version: v.version });
    expect(sent.status).toBe(200);
    return sent.body;
  }

  it('admins manage projects; everyone sees the active ones', async () => {
    const created = await as(admin).post('/projects', { name: 'Metro line', code: 'PRJ-104' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Metro line', code: 'PRJ-104', status: 'active' });
    await as(admin).post('/projects', { name: 'Metro line' }).expect(409);
    await as(admin).post('/projects', { name: 'Other', code: 'PRJ-104' }).expect(409);
    await as(rahul).post('/projects', { name: 'Mine' }).expect(403);

    const old = await as(admin).post('/projects', { name: 'Old site' });
    await as(admin).patch(`/projects/${old.body.id}`, { status: 'inactive' }).expect(200);
    expect(
      (await as(rahul).get('/projects')).body.data.map((p: { name: string }) => p.name),
    ).toEqual(['Metro line']);
    expect((await as(accounts).get('/projects?all=true')).body.data).toHaveLength(2);
  });

  it('lets Accounts manage projects and anyone add a missing one from a claim', async () => {
    const site = await as(accounts).post('/projects', { name: 'Pune depot', code: 'PRJ-7' });
    expect(site.status).toBe(201);
    expect(site.body.addedBy).toBeNull();
    await as(accounts)
      .patch(`/projects/${site.body.id}`, { name: 'Pune depot (phase 1)' })
      .expect(200);
    await as(rahul).patch(`/projects/${site.body.id}`, { name: 'x' }).expect(403);

    // An employee adds a project that isn't listed; it is usable at once and shows who added it.
    const added = await as(rahul).post('/projects/suggest', { name: 'Nashik survey' });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ status: 'active', addedBy: { name: 'Rahul Das' } });
    // The same name (any case) returns the existing project rather than a duplicate.
    const again = await as(rahul).post('/projects/suggest', { name: 'nashik SURVEY' });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(added.body.id);
    const listed = (await as(accounts).get('/projects?all=true')).body.data;
    expect(listed.find((p: { id: string }) => p.id === added.body.id).addedBy.name).toBe(
      'Rahul Das',
    );

    // A closed project can't be added back by an employee.
    await as(accounts).patch(`/projects/${added.body.id}`, { status: 'inactive' }).expect(200);
    await as(rahul).post('/projects/suggest', { name: 'Nashik survey' }).expect(409);
    await as(rahul).post('/projects/suggest', { name: ' ' }).expect(400);
  });

  it('deletes only projects no claim uses; used ones can be closed', async () => {
    const unused = (await as(accounts).post('/projects', { name: 'Typo project' })).body;
    const used = (await as(accounts).post('/projects', { name: 'Metro line' })).body;
    await submit(rahul, used.id, 10_000);

    const listed = (await as(accounts).get('/projects?all=true')).body.data;
    const claims = Object.fromEntries(
      listed.map((p: { name: string; claims: number }) => [p.name, p.claims]),
    );
    expect(claims).toEqual({ 'Typo project': 0, 'Metro line': 1 });
    // Employees don't see the counts.
    expect((await as(rahul).get('/projects')).body.data[0]).not.toHaveProperty('claims');

    await as(rahul).delete(`/projects/${unused.id}`).expect(403);
    const refused = await as(accounts).delete(`/projects/${used.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/1 claim uses "Metro line".*Close it instead/);

    await as(accounts).delete(`/projects/${unused.id}`).expect(204);
    await as(accounts).delete(`/projects/${unused.id}`).expect(404);
    await as(accounts).patch(`/projects/${used.id}`, { status: 'inactive' }).expect(200);
    const after = (await as(accounts).get('/projects?all=true')).body.data;
    expect(after).toEqual([expect.objectContaining({ name: 'Metro line', status: 'inactive' })]);
    expect((await as(rahul).get('/projects')).body.data).toEqual([]);
  });

  it('needs a project for a project expense and drops it for an office expense', async () => {
    const metro = (await as(admin).post('/projects', { name: 'Metro line' })).body;
    const line = {
      categoryId: travel,
      expenseDate: '2026-11-18',
      description: 'Cab',
      amountPaise: 1_000,
      missingProofReason: 'No bill',
    };
    const draft = (
      await as(rahul).post('/vouchers', {
        expenseKind: 'project',
        purpose: 'Visit',
        lines: [line],
      })
    ).body;
    const sent = await as(rahul).post(`/vouchers/${draft.id}/submit`, { version: draft.version });
    expect(sent.status).toBe(400);
    expect(sent.body.error.details.map((d: { path: string }) => d.path)).toEqual([
      'projectId',
      'location',
    ]);

    const office = await as(rahul).patch(`/vouchers/${draft.id}`, {
      version: draft.version,
      expenseKind: 'office',
      projectId: metro.id,
      location: 'Head office, Mumbai',
      purpose: 'Visit',
      lines: [line],
    });
    expect(office.status).toBe(200);
    expect(office.body).toMatchObject({
      expenseKind: 'office',
      project: null,
      location: 'Head office, Mumbai',
    });
    await as(rahul)
      .post(`/vouchers/${draft.id}/submit`, { version: office.body.version })
      .expect(200);
  });

  it('books a voucher to a project, refuses a closed one, and totals spend per project', async () => {
    const metro = (await as(admin).post('/projects', { name: 'Metro line', code: 'PRJ-104' })).body;
    const bridge = (await as(admin).post('/projects', { name: 'Bridge' })).body;
    const closed = (await as(admin).post('/projects', { name: 'Closed', status: 'inactive' })).body;

    const bad = await as(rahul).post('/vouchers', {
      expenseKind: 'project',
      location: 'Pune site',
      purpose: 'x',
      projectId: closed.id,
      lines: [],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0]).toMatchObject({ path: 'projectId' });

    const v1 = await submit(rahul, metro.id, 100_000);
    expect(v1.project).toEqual({ id: metro.id, name: 'PRJ-104 · Metro line' });
    const priya = bearer((await signIn(ctx.app, 'priya@company.com')).token);
    await submit(priya, metro.id, 50_000);
    await submit(priya, bridge.id, 20_000);
    await submit(rahul, null, 5_000);

    // A project closed after drafting blocks submission until another is chosen.
    const draft = (
      await as(rahul).post('/vouchers', {
        expenseKind: 'project',
        location: 'Pune site',
        purpose: 'Later',
        projectId: bridge.id,
        lines: [],
      })
    ).body;
    await as(admin).patch(`/projects/${bridge.id}`, { status: 'inactive' });
    const blocked = await as(rahul).post(`/vouchers/${draft.id}/submit`, {
      version: draft.version,
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.details.some((d: { path: string }) => d.path === 'projectId')).toBe(
      true,
    );

    const report = (await as(neha).get('/reports')).body;
    const byName = Object.fromEntries(
      report.byProject.map((r: { key: { name: string } | null }) => [r.key?.name ?? 'none', r]),
    );
    expect(byName['Metro line']).toMatchObject({
      code: 'PRJ-104',
      vouchers: 2,
      employees: 2,
      claimedPaise: 150_000,
    });
    expect(byName.Bridge).toMatchObject({ vouchers: 1, claimedPaise: 20_000 });
    expect(byName.none).toMatchObject({ vouchers: 1, claimedPaise: 5_000 });

    const filtered = (await as(neha).get(`/reports?projectId=${metro.id}`)).body;
    expect(filtered.totals).toMatchObject({ vouchers: 2, claimedPaise: 150_000 });
    const none = (await as(neha).get('/reports?projectId=none')).body;
    expect(none.totals).toMatchObject({ vouchers: 1, claimedPaise: 5_000 });

    // Queues filter by project too. Priya has no manager, so hers wait on Accounts.
    const queue = (await as(neha).get(`/approvals?projectId=${metro.id}`)).body;
    expect(queue.data.map((v: { project: { id: string } }) => v.project.id)).toEqual([metro.id]);
    expect(queue.data[0].employee.name).toBe('Priya Nair');
  });

  it('needs a reporting manager for contractual employees only', async () => {
    const noManager = await as(admin).post('/admin/users', {
      email: 'temp@company.com',
      name: 'Temp Worker',
      roles: ['employee'],
      employmentType: 'contractual',
      sendInvite: false,
    });
    expect(noManager.status).toBe(400);
    expect(noManager.body.error.details[0]).toMatchObject({
      path: 'managerId',
      message: 'Contractual employees need a reporting manager',
    });

    const created = await as(admin).post('/admin/users', {
      email: 'temp@company.com',
      name: 'Temp Worker',
      roles: ['employee'],
      employmentType: 'contractual',
      managerId,
      sendInvite: false,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ employmentType: 'contractual' });
    // Removing the manager of a contractual employee is refused...
    await as(admin).patch(`/admin/users/${created.body.id}`, { managerId: null }).expect(400);
    // ...but fine once they are regular.
    const regular = await as(admin).patch(`/admin/users/${created.body.id}`, {
      employmentType: 'regular',
      managerId: null,
    });
    expect(regular.status).toBe(200);
    expect(regular.body).toMatchObject({ employmentType: 'regular', manager: null });
    // A regular user without a manager cannot become contractual without one.
    await as(admin)
      .patch(`/admin/users/${created.body.id}`, { employmentType: 'contractual' })
      .expect(400);
  });

  it('sends an advance from a regular employee with no manager to Accounts', async () => {
    const priya = bearer((await signIn(ctx.app, 'priya@company.com')).token);
    const a = await as(priya).post('/advances', {
      purpose: 'Site trip',
      requestedPaise: 500_000,
      expectedDate: '2099-12-10',
    });
    expect(a.status).toBe(201);
    const sent = await as(priya).post(`/advances/${a.body.id}/submit`, { version: a.body.version });
    expect(sent.status).toBe(200);
    expect(sent.body.status).toBe('pending_accounts');
  });
});
