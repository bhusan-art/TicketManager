import { todayIso } from '@ticketmanager/shared';
import request from 'supertest';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { categories } from '../src/db/schema.js';
import { bearer, describeWithDb, makeUser, signIn, testServices, useTestDb } from './helpers.js';

describeWithDb('chat on a claim or advance', () => {
  const t = useTestDb();
  let ctx: ReturnType<typeof testServices>;
  let rahul: Record<string, string>;
  let amit: Record<string, string>;
  let neha: Record<string, string>;
  let other: Record<string, string>;
  let travel: string;

  beforeAll(() => {
    ctx = testServices(t.db);
  });

  const as = (auth: Record<string, string>) => ({
    get: (path: string) => request(ctx.app).get(`/api/v1${path}`).set(auth),
    post: (path: string, body: object = {}) =>
      request(ctx.app).post(`/api/v1${path}`).set(auth).send(body),
  });

  // The server treats keys and messages as opaque text; real ones are made in the browser.
  let n = 0;
  const fakeKey = () => `v1.${(++n).toString(36)}A.iv.ct`;
  const scrambled = (text: string) => `v1.iv.${Buffer.from(text).toString('base64url')}`;
  const plain = (body: string) => Buffer.from(body.split('.')[2]!, 'base64url').toString();

  async function device(who: Record<string, string>) {
    const res = await as(who).post('/chat-keys/devices', {
      publicKey: fakeKey().replace(/\./g, '_'),
      label: 'Chrome on Windows',
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  /** Starts the chat key, wrapped for the given devices (the starter's own first). */
  async function startKey(
    who: Record<string, string>,
    path: string,
    own: string,
    others: string[] = [],
  ) {
    const res = await as(who).post(`${path}/chat/key`, {
      device: own,
      shares: [own, ...others].map((deviceId) => ({ deviceId, wrapped: fakeKey() })),
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  const say = (who: Record<string, string>, path: string, keyId: string, text: string) =>
    as(who).post(`${path}/chat`, { keyId, body: scrambled(text) });

  beforeEach(async () => {
    const manager = await makeUser(t.db, {
      email: 'amit@company.com',
      name: 'Amit Verma',
      roles: ['manager'],
    });
    await makeUser(t.db, { email: 'rahul@company.com', name: 'Rahul Das', managerId: manager.id });
    await makeUser(t.db, { email: 'neha@company.com', name: 'Neha Joshi', roles: ['accounts'] });
    await makeUser(t.db, { email: 'sita@company.com', name: 'Sita Rao' });
    rahul = bearer((await signIn(ctx.app, 'rahul@company.com')).token);
    amit = bearer((await signIn(ctx.app, 'amit@company.com')).token);
    neha = bearer((await signIn(ctx.app, 'neha@company.com')).token);
    other = bearer((await signIn(ctx.app, 'sita@company.com')).token);
    [{ id: travel }] = (await t.db
      .insert(categories)
      .values({ name: 'Travel' })
      .returning({ id: categories.id })) as [{ id: string }];
  });

  async function draftClaim() {
    const res = await as(rahul).post('/vouchers', {
      expenseKind: 'office',
      location: 'Head office',
      purpose: 'Pune trip',
      lines: [
        {
          categoryId: travel,
          expenseDate: todayIso(),
          description: 'Cab',
          amountPaise: 45_000,
          missingProofReason: 'No receipt given',
        },
      ],
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; version: number };
  }

  const titles = async (who: Record<string, string>) =>
    (await as(who).get('/notifications?unread=true')).body.data.map(
      (n: { title: string }) => n.title,
    ) as string[];

  it('lets the employee and reviewers talk on a submitted claim', async () => {
    const draft = await draftClaim();
    const rahulDev = await device(rahul);
    const amitDev = await device(amit);
    // No chat until it is submitted.
    expect((await as(rahul).get(`/vouchers/${draft.id}/chat`)).body.canPost).toBe(false);
    await as(rahul)
      .post(`/vouchers/${draft.id}/chat/key`, {
        device: rahulDev,
        shares: [{ deviceId: rahulDev, wrapped: fakeKey() }],
      })
      .expect(409);

    const v = (await as(rahul).post(`/vouchers/${draft.id}/submit`, { version: 1 })).body;
    const path = `/vouchers/${v.id}`;
    expect((await as(rahul).get(`${path}/chat?device=${rahulDev}`)).body).toMatchObject({
      canPost: true,
      hasKey: false,
      key: null,
    });
    // The key goes to everyone in the chat: Rahul's and Amit's devices.
    const recipients = (await as(rahul).get(`${path}/chat/recipients`)).body;
    expect(recipients.map((r: { deviceId: string }) => r.deviceId).sort()).toEqual(
      [rahulDev, amitDev].sort(),
    );
    const keyId = await startKey(rahul, path, rahulDev, [amitDev]);

    // Plain text is refused: messages must be encrypted, with the chat's key.
    await as(rahul).post(`${path}/chat`, { keyId, body: 'Is the cab bill ok?' }).expect(400);
    await say(rahul, path, '00000000-0000-4000-8000-000000000000', 'hi').expect(409);

    // The employee asks; the manager holding it hears about it, without the text.
    const first = await say(rahul, path, keyId, 'Is the cab bill ok?');
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      author: { name: 'Rahul Das' },
      authorRole: 'employee',
      keyId,
    });
    expect(await titles(amit)).toContain(`New message on ${v.number}`);
    const notices = (await as(amit).get('/notifications?unread=true')).body.data;
    expect(JSON.stringify(notices)).not.toContain(first.body.body);

    // A second message before Amit reads it does not pile up another notification.
    await say(rahul, path, keyId, 'It was a late night ride');
    expect((await titles(amit)).filter((x) => x.startsWith('New message'))).toHaveLength(1);

    // Reading the chat clears it, shows the messages in order and hands Amit's device its key.
    const thread = (await as(amit).get(`${path}/chat?device=${amitDev}`)).body;
    expect(thread.messages.map((m: { body: string }) => plain(m.body))).toEqual([
      'Is the cab bill ok?',
      'It was a late night ride',
    ]);
    expect(thread.key).toMatchObject({ keyId, via: 'device' });
    expect(await titles(amit)).not.toContain(`New message on ${v.number}`);
    // Someone else's device id gets no key.
    expect((await as(amit).get(`${path}/chat?device=${rahulDev}`)).body.key).toBeNull();

    await say(amit, path, keyId, 'Fine, approving').expect(201);
    expect(await titles(rahul)).toContain(`New message on ${v.number}`);

    // Polling for new messages only returns the newer ones.
    const after = thread.messages[1].id;
    const newer = (await as(rahul).get(`${path}/chat?after=${after}`)).body.messages;
    expect(newer.map((m: { body: string }) => plain(m.body))).toEqual(['Fine, approving']);

    // A second key for the same chat is refused.
    await as(amit)
      .post(`${path}/chat/key`, {
        device: amitDev,
        shares: [{ deviceId: amitDev, wrapped: fakeKey() }],
      })
      .expect(409);

    // Accounts sees it once it reaches them; outsiders never do.
    await as(neha).get(`${path}/chat`).expect(200);
    await as(other).get(`${path}/chat`).expect(404);
    await say(other, path, keyId, 'hi').expect(404);
  });

  it('only wraps the key for people in the chat, and keeps a copy for the starter', async () => {
    const draft = await draftClaim();
    const v = (await as(rahul).post(`/vouchers/${draft.id}/submit`, { version: 1 })).body;
    const path = `/vouchers/${v.id}`;
    const rahulDev = await device(rahul);
    const outsider = await device(other);
    await as(rahul)
      .post(`${path}/chat/key`, {
        device: rahulDev,
        shares: [
          { deviceId: rahulDev, wrapped: fakeKey() },
          { deviceId: outsider, wrapped: fakeKey() },
        ],
      })
      .expect(400);
    const amitDev = await device(amit);
    await as(rahul)
      .post(`${path}/chat/key`, {
        device: rahulDev,
        shares: [{ deviceId: amitDev, wrapped: fakeKey() }],
      })
      .expect(400);
    // A device that isn't the caller's own.
    await as(rahul)
      .post(`${path}/chat/key`, {
        device: amitDev,
        shares: [{ deviceId: amitDev, wrapped: fakeKey() }],
      })
      .expect(404);
  });

  it('passes keys on to new devices and to the Accounts team, including new members', async () => {
    const draft = await draftClaim();
    const v = (await as(rahul).post(`/vouchers/${draft.id}/submit`, { version: 1 })).body;
    const path = `/vouchers/${v.id}`;
    const rahulDev = await device(rahul);
    const keyId = await startKey(rahul, path, rahulDev);
    await say(rahul, path, keyId, 'Hello Accounts');

    // Amit signs in on a phone later: Rahul's app sees the gap and wraps the key for it.
    const amitPhone = await device(amit);
    let pending = (await as(rahul).get(`/chat-keys/pending?device=${rahulDev}`)).body;
    expect(pending.chats).toEqual([
      {
        access: expect.objectContaining({ keyId, via: 'device' }),
        targets: [{ deviceId: amitPhone, publicKey: expect.any(String) }],
      },
    ]);

    // Neha is the first Accounts user to open the app, so hers creates the team key.
    const nehaDev = await device(neha);
    expect((await as(neha).get(`/chat-keys/teams?device=${nehaDev}`)).body).toEqual([
      { team: 'accounts', publicKey: null, wrapped: null },
    ]);
    await as(rahul)
      .post('/chat-keys/teams/accounts', {
        device: rahulDev,
        publicKey: 'teamPub',
        wrapped: fakeKey(),
      })
      .expect(403);
    await as(neha)
      .post('/chat-keys/teams/accounts', {
        device: nehaDev,
        publicKey: 'teamPub',
        wrapped: fakeKey(),
      })
      .expect(201);
    await as(neha)
      .post('/chat-keys/teams/accounts', {
        device: nehaDev,
        publicKey: 'other',
        wrapped: fakeKey(),
      })
      .expect(409);
    expect((await as(neha).get(`${path}/chat?device=${nehaDev}`)).body.key).toBeNull();

    pending = (await as(rahul).get(`/chat-keys/pending?device=${rahulDev}`)).body;
    expect(pending.chats[0].targets).toEqual(
      expect.arrayContaining([
        { deviceId: amitPhone, publicKey: expect.any(String) },
        { team: 'accounts', publicKey: 'teamPub' },
      ]),
    );
    const shared = await as(rahul).post('/chat-keys/shares', {
      device: rahulDev,
      chats: [
        { keyId, deviceId: amitPhone, wrapped: fakeKey() },
        { keyId, team: 'accounts', wrapped: fakeKey() },
      ],
    });
    expect(shared.body).toEqual({ added: 2 });
    expect((await as(rahul).get(`/chat-keys/pending?device=${rahulDev}`)).body).toEqual({
      teams: [],
      chats: [],
    });
    expect((await as(amit).get(`${path}/chat?device=${amitPhone}`)).body.key.via).toBe('device');
    expect((await as(neha).get(`${path}/chat?device=${nehaDev}`)).body.key).toMatchObject({
      keyId,
      via: 'team',
      team: 'accounts',
    });

    // Someone who doesn't hold the key can't hand it out.
    const otherDev = await device(other);
    await as(other)
      .post('/chat-keys/shares', {
        device: otherDev,
        chats: [{ keyId, deviceId: otherDev, wrapped: fakeKey() }],
      })
      .expect(403);

    // Priya joins Accounts later: Neha's app passes the team key on, and Priya reads the chat.
    await makeUser(t.db, { email: 'priya@company.com', name: 'Priya Nair', roles: ['accounts'] });
    const priya = bearer((await signIn(ctx.app, 'priya@company.com')).token);
    const priyaDev = await device(priya);
    expect((await as(priya).get(`${path}/chat?device=${priyaDev}`)).body.key).toBeNull();
    const teamGaps = (await as(neha).get(`/chat-keys/pending?device=${nehaDev}`)).body.teams;
    expect(teamGaps).toEqual([
      {
        team: 'accounts',
        access: expect.any(String),
        devices: [{ deviceId: priyaDev, publicKey: expect.any(String) }],
      },
    ]);
    await as(neha)
      .post('/chat-keys/shares', {
        device: nehaDev,
        teams: [{ team: 'accounts', deviceId: priyaDev, wrapped: fakeKey() }],
      })
      .expect(200);
    const forPriya = (await as(priya).get(`${path}/chat?device=${priyaDev}`)).body;
    expect(forPriya.key).toMatchObject({ keyId, via: 'team', team: 'accounts' });
    expect(plain(forPriya.messages[0].body)).toBe('Hello Accounts');

    // A device the app forgot is gone: the app makes a new one.
    await as(priya).get(`/chat-keys/devices/${priyaDev}`).expect(200);
    await as(rahul).get(`/chat-keys/devices/${priyaDev}`).expect(404);
  });

  it('works on an advance too', async () => {
    const draft = await as(rahul).post('/advances', {
      purpose: 'Site visit',
      requestedPaise: 500_000,
      expectedDate: todayIso(),
    });
    const a = (await as(rahul).post(`/advances/${draft.body.id}/submit`, { version: 1 })).body;
    const path = `/advances/${a.id}`;
    const amitDev = await device(amit);
    const keyId = await startKey(amit, path, amitDev);
    await say(amit, path, keyId, 'Which site?').expect(201);
    expect(await titles(rahul)).toContain(`New message on ${a.number}`);
    const thread = (await as(rahul).get(`${path}/chat`)).body;
    expect(thread.messages).toHaveLength(1);
    expect(thread.hasKey).toBe(true);
    await as(other).get(`${path}/chat`).expect(404);
  });

  it('lists conversations for the chat panel, with unread ones first', async () => {
    const draft = await draftClaim();
    // Drafts never appear.
    expect((await as(rahul).get('/chats')).body.conversations).toHaveLength(0);

    const v = (await as(rahul).post(`/vouchers/${draft.id}/submit`, { version: 1 })).body;
    // The employee sees their submitted claim and can start a chat; the manager sees it waiting.
    const mine = (await as(rahul).get('/chats')).body;
    expect(mine.conversations).toEqual([
      expect.objectContaining({
        kind: 'voucher',
        id: v.id,
        number: v.number,
        purpose: 'Pune trip',
        employee: expect.objectContaining({ name: 'Rahul Das' }),
        lastMessage: null,
        key: null,
        unread: false,
      }),
    ]);
    expect(
      (await as(amit).get('/chats')).body.conversations.map((c: { id: string }) => c.id),
    ).toEqual([v.id]);
    // Not waiting on Accounts yet, and nobody wrote: Neha's panel is empty. Outsiders see nothing.
    expect((await as(neha).get('/chats')).body.conversations).toHaveLength(0);
    expect((await as(other).get('/chats')).body.conversations).toHaveLength(0);

    const amitDev = await device(amit);
    const rahulDev = await device(rahul);
    const keyId = await startKey(amit, `/vouchers/${v.id}`, amitDev, [rahulDev]);
    await say(amit, `/vouchers/${v.id}`, keyId, 'Which client?').expect(201);
    const after = (await as(rahul).get(`/chats?device=${rahulDev}`)).body;
    expect(after.unread).toBe(1);
    expect(after.conversations[0]).toMatchObject({
      id: v.id,
      unread: true,
      key: { keyId, via: 'device' },
      lastMessage: { keyId, author: { name: 'Amit Verma' } },
    });
    expect(plain(after.conversations[0].lastMessage.body)).toBe('Which client?');
    expect((await as(rahul).get('/chats/unread-count')).body).toEqual({ unread: 1 });

    // Opening the chat reads it.
    await as(rahul).get(`/vouchers/${v.id}/chat`).expect(200);
    expect((await as(rahul).get('/chats/unread-count')).body).toEqual({ unread: 0 });
    expect((await as(rahul).get('/chats')).body.conversations[0].unread).toBe(false);
  });
});
