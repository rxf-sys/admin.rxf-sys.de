import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRetention } from './data/metrics.ts';
import { auditEvents, settings, users } from './db/schema.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp } from './test-support.ts';

const DAY = 24 * 60 * 60_000;
const defaults = {
  name: 'rxf-sys Control',
  timeZone: null,
  retentionDays: { raw: 2, fiveMinutes: 30, hourly: 365 },
};

describe('instance settings', () => {
  let t: TestApp;
  let admin: SignedInClient;

  beforeEach(async () => {
    t = testApp();
    admin = await signedInAdmin(t);
  });

  afterEach(async () => {
    await t.app.close();
  });

  const get = (url: string) =>
    t.app.inject({ method: 'GET', url, headers: { cookie: `__Host-rxf_session=${admin.token}` } });
  const put = (payload: unknown) =>
    t.app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf },
      payload: payload as object,
    });

  it('starts with the defaults and stores nothing', async () => {
    expect((await get('/api/settings')).json()).toEqual(defaults);
    expect((await get('/api/auth/session')).json().instance).toEqual({ name: 'rxf-sys Control', timeZone: null });
    expect(t.database.db.select().from(settings).all()).toEqual([]);
  });

  it('saves only what changed, and records old and new values', async () => {
    await elevate(t, admin);
    t.database.db.delete(auditEvents).run();
    const next = {
      name: '  Heimserver ',
      timeZone: 'Europe/Berlin',
      retentionDays: { raw: 7, fiveMinutes: 30, hourly: 730 },
    };
    const res = await put(next);
    expect(res.statusCode).toBe(200);
    const saved = { ...next, name: 'Heimserver' };
    expect(res.json()).toEqual(saved);
    expect((await get('/api/settings')).json()).toEqual(saved);
    expect((await get('/api/auth/session')).json().instance).toEqual({ name: 'Heimserver', timeZone: 'Europe/Berlin' });
    expect(readRetention(t.database.db)).toEqual({ rawMs: 7 * DAY, fiveMinMs: 30 * DAY, hourMs: 730 * DAY });

    // The same again changes nothing and is not worth an entry; null goes back to the time zone of the device.
    await put(saved);
    expect((await put({ ...saved, timeZone: null })).json().timeZone).toBeNull();
    const events = t.database.db.select().from(auditEvents).all();
    expect(events.map((e) => [e.event, e.actorUserId, JSON.parse(e.detailsJson)])).toEqual([
      [
        'settings.updated',
        1,
        {
          name: { from: 'rxf-sys Control', to: 'Heimserver' },
          timeZone: { from: null, to: 'Europe/Berlin' },
          retentionDays: { from: defaults.retentionDays, to: next.retentionDays },
        },
      ],
      ['settings.updated', 1, { timeZone: { from: 'Europe/Berlin', to: null } }],
    ]);
  });

  it('lets the longest range of a chart follow the hourly retention', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const url = `/api/metrics/history?instanceId=${instanceId}&name=x&spanMs=${400 * DAY}&points=100`;
    expect((await get(url)).json().error.code).toBe('INVALID_RANGE');
    await elevate(t, admin);
    await put({ ...defaults, retentionDays: { ...defaults.retentionDays, hourly: 730 } });
    expect((await get(url)).json()).toMatchObject({ stepMs: 4 * DAY, series: [] });
  });

  it('rejects unusable values', async () => {
    await elevate(t, admin);
    const days = defaults.retentionDays;
    for (const bad of [
      { name: '   ' },
      { name: 'x'.repeat(41) },
      { name: '\u200b' },
      { name: 'a\u202eb' },
      { timeZone: 'Europe/Atlantis' },
      { timeZone: '' },
      { retentionDays: { ...days, raw: 0 } },
      { retentionDays: { ...days, raw: 2.5 } },
      { retentionDays: { ...days, fiveMinutes: 13 } },
      { retentionDays: { ...days, hourly: 1096 } },
    ]) {
      expect((await put({ ...defaults, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(t.database.db.select().from(settings).all()).toEqual([]);
  });

  it('needs an admin, and a re-authentication to save', async () => {
    const res = await put(defaults);
    expect([res.statusCode, res.json().error.code]).toEqual([403, 'REAUTH_REQUIRED']);
    t.database.db.update(users).set({ role: 'operator' }).run();
    expect((await get('/api/settings')).statusCode).toBe(403);
    expect((await put(defaults)).statusCode).toBe(403);
    // Name and time zone are for everyone who is signed in, and for nobody else.
    expect((await get('/api/auth/session')).json().instance.name).toBe('rxf-sys Control');
    const anonymous = await t.app.inject({ method: 'GET', url: '/api/auth/session' });
    expect(anonymous.json()).toEqual({ authenticated: false, setupOpen: false });
  });
});
