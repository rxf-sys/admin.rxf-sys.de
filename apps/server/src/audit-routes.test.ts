import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pruneAudit, recordAudit } from './audit.ts';
import { createSession } from './auth/sessions.ts';
import { Throttle } from './auth/throttle.ts';
import { startMaintenance } from './data/metrics.ts';
import { auditEvents, loginAttempts, pluginInstances, sessions, users } from './db/schema.ts';
import { type SignedInClient, signedInAdmin, type TestApp, testApp } from './test-support.ts';

const DAY = 24 * 60 * 60_000;

describe('audit log', () => {
  let t: TestApp;
  let admin: SignedInClient;

  beforeEach(async () => {
    t = testApp();
    admin = await signedInAdmin(t);
    t.database.db.delete(auditEvents).run();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await t.app.close();
  });

  const get = (url: string, token = admin.token, headers: Record<string, string> = {}) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: `__Host-rxf_session=${token}`, ...headers } });
  const add = (entry: Partial<Parameters<typeof recordAudit>[1]> = {}, ts = t.clock.now) =>
    recordAudit(t.database.db, { event: 'auth.login', result: 'success', actorUserId: 1, ...entry }, () => ts);
  const events = async (query: string) =>
    (await get(`/api/audit?${query}`)).json().entries.map((e: { event: string }) => e.event);

  it('names actor, account and instance, newest first', async () => {
    const { db } = t.database;
    const mara = db.insert(users).values({ username: 'mara', role: 'viewer', createdAt: 0 }).returning().get();
    db.insert(pluginInstances)
      .values({
        id: 'i-1',
        pluginId: 'uptime',
        name: 'Dienste',
        status: 'active',
        configJson: '{}',
        createdAt: 0,
        updatedAt: 0,
      })
      .run();
    add({ event: 'user.created', targetType: 'user', targetId: String(mara.id), actorIp: '10.0.0.2' });
    add({ event: 'instance.paused', targetType: 'plugin_instance', targetId: 'i-1', instanceId: 'i-1' });
    // An instance id that starts with digits must not be taken for an account.
    add({ event: 'instance.deleted', targetType: 'plugin_instance', targetId: `${mara.id}`, details: { name: 'Alt' } });
    add({ event: 'auth.login', result: 'failure', actorUserId: null, details: { username: 'ghost' } });
    const { entries, nextBefore } = (await get('/api/audit')).json();
    expect(nextBefore).toBeNull();
    expect(entries).toMatchObject([
      { event: 'auth.login', result: 'failure', actorId: null, actorName: null, details: { username: 'ghost' } },
      { event: 'instance.deleted', targetName: null, details: { name: 'Alt' } },
      { event: 'instance.paused', targetName: 'Dienste' },
      { event: 'user.created', actorName: 'robin', actorIp: '10.0.0.2', targetName: 'mara', ts: t.clock.now },
    ]);
  });

  it('filters by area, result, actor and time', async () => {
    add({}, 1000);
    add({ event: 'action.run', result: 'denied', actorUserId: 2 }, 2000);
    add({ event: 'instance.updated' }, 3000);
    expect(await events('area=action')).toEqual(['action.run']);
    expect(await events('result=success')).toEqual(['instance.updated', 'auth.login']);
    expect(await events('actor=2')).toEqual(['action.run']);
    expect(await events('from=2000&to=3000')).toEqual(['action.run']);
    expect(await events('area=user')).toEqual([]);
    for (const bad of ['area=%25', 'result=x', 'actor=1%20or%201', 'from=-1', 'before=abc']) {
      expect((await get(`/api/audit?${bad}`)).statusCode).toBe(400);
    }
  });

  it('pages through a long log without gaps or repeats', async () => {
    for (let i = 0; i < 120; i++) add({ details: { i } });
    const seen: number[] = [];
    let query = '';
    for (let page = 0; page < 3; page++) {
      const { entries, nextBefore } = (await get(`/api/audit?${query}`)).json();
      seen.push(...entries.map((e: { details: { i: number } }) => e.details.i));
      query = `before=${nextBefore}`;
      // New rows on top do not shift the pages below.
      add({ event: 'auth.logout' });
      if (page === 2) expect(nextBefore).toBeNull();
    }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => 119 - i));
  });

  it('exports the filtered log as CSV that a spreadsheet does not execute, and records the export', async () => {
    add({ event: 'auth.login', result: 'failure', actorUserId: null, details: { username: '=1+1' } }, 0);
    t.database.db.insert(users).values({ id: 7, username: '-cmd', role: 'viewer', createdAt: 0 }).run();
    add({ event: 'auth.logout', actorUserId: 7, details: { note: 'a "quoted", value' } }, 0);
    add({ event: 'user.created' });
    const res = await get('/api/audit/export?format=csv&area=auth', admin.token, { 'sec-fetch-site': 'same-origin' });
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="audit-2026-11-16.csv"');
    expect(res.headers['cache-control']).toBe('no-store');
    const lines = res.body.split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      '\uFEFFid,time,event,result,actorId,actorName,actorIp,targetType,targetId,targetName,details',
    );
    expect(lines[1]).toContain(`"1970-01-01T00:00:00.000Z","auth.logout","success","7","'-cmd"`);
    expect(lines[1]).toContain('"{""note"":""a \\""quoted\\"", value""}"');
    expect(lines[2]).toContain('"auth.login","failure","",""');
    const [latest] = (await get('/api/audit')).json().entries;
    expect(latest).toMatchObject({
      event: 'audit.exported',
      actorName: 'robin',
      details: { format: 'csv', area: 'auth' },
    });
  });

  it('defuses formulas for spreadsheets that split at ";", too', async () => {
    const { db } = t.database;
    const add2 = (id: string, name: string) =>
      db
        .insert(pluginInstances)
        .values({ id, pluginId: 'uptime', name, status: 'active', configJson: '{}', createdAt: 0, updatedAt: 0 })
        .run();
    const names = ['=1', 'a;=2', 'a; +3', '\n=4', ' -5', '＝6', 'plain - text'];
    names.forEach((name, i) => {
      add2(`i-${i}`, name);
      add({ event: 'instance.paused', instanceId: `i-${i}`, details: { name } });
    });
    const { body } = await get('/api/audit/export?format=csv&area=instance');
    for (const separator of [',', ';', '\t', '\n']) {
      for (const cell of body.split(separator)) expect(cell).not.toMatch(/^["\s]*[=+\-@＝＋－＠]/);
    }
    expect(body).toContain('"plain - text"');
    // The details are still the same JSON.
    expect(body).toContain('{""name"":""a\\u003b=2""}');
  });

  it('breaks the export off when the session ends, and lets other requests through meanwhile', async () => {
    const { db } = t.database;
    db.transaction(() => {
      for (let i = 0; i < 20_000; i++) add();
    });
    const download = get('/api/audit/export?format=json&area=auth').then(
      () => 'complete',
      () => 'broken off',
    );
    while (db.select().from(auditEvents).where(eq(auditEvents.event, 'audit.exported')).get() === undefined) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    db.delete(sessions).run();
    expect(await download).toBe('broken off');
  });

  it('offers no HEAD request, which would record an export for nothing', async () => {
    const res = await t.app.inject({ method: 'HEAD', url: '/api/audit/export?format=csv' });
    expect(res.statusCode).toBe(404);
  });

  it('exports valid JSON across batches, and an empty list as []', async () => {
    for (let i = 0; i < 1001; i++) add({ details: { i } });
    const all = (await get('/api/audit/export?format=json')).json();
    expect(all).toHaveLength(1001);
    expect(all.at(-1).details).toEqual({ i: 0 });
    expect((await get('/api/audit/export?format=json&area=setup')).json()).toEqual([]);
  });

  it('is for admins only, and other sites cannot trigger the export', async () => {
    const { db } = t.database;
    const user = db.insert(users).values({ username: 'op', role: 'operator', createdAt: 0 }).returning().get();
    const { token } = createSession(db, { userId: user.id, mfaDone: true, ip: null, userAgent: null }, t.clock.now);
    for (const url of ['/api/audit', '/api/audit/export?format=csv']) {
      expect((await get(url, token)).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
    const foreign = await get('/api/audit/export?format=csv', admin.token, { 'sec-fetch-site': 'cross-site' });
    expect(foreign.json().error.code).toBe('CROSS_SITE_REQUEST');
    expect(await events('area=audit')).toEqual([]);
  });

  it('forgets rows after 365 days, also when the metric job fails', async () => {
    const { db, sqlite } = t.database;
    // Failed sign-ins go with the same job, a day after the last one.
    new Throttle(db, () => t.clock.now - DAY - 1).recordAccountFailure('account:ghost');
    add({}, t.clock.now - 365 * DAY - 1);
    add({}, t.clock.now - 365 * DAY);
    expect(pruneAudit(db, t.clock.now)).toBe(1);

    vi.useFakeTimers();
    const errors: unknown[] = [];
    const stop = startMaintenance(
      { db, sqlite },
      () => t.clock.now,
      (error) => errors.push(error),
    );
    sqlite.exec('DROP TABLE metric_1h');
    t.clock.now += 1;
    vi.advanceTimersByTime(5 * 60_000);
    stop();
    expect(errors).toHaveLength(1);
    expect(db.select().from(auditEvents).all()).toEqual([]);
    expect(db.select().from(loginAttempts).all()).toEqual([]);
  });
});
