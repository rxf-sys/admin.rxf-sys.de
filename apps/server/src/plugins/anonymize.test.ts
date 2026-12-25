import { describe, expect, it } from 'vitest';
import { Anonymizer, identifying } from './anonymize.ts';

describe('Anonymizer', () => {
  it('keeps the format of ids and addresses, and gives equal values equal stand-ins', () => {
    const a = new Anonymizer();
    const uuid = '88f7af54-98f8-306a-a1c7-c9349722b1f6';
    expect(a.text(uuid)).toBe('00000000-0000-4000-8000-000000000001');
    expect(a.text(uuid.toUpperCase())).toBe('00000000-0000-4000-8000-000000000001');
    expect(a.text('74:AC:b9:00:00:01')).toBe('02:00:00:00:00:01');
    expect(a.text('74-ac-b9-00-00-02')).toBe('02-00-00-00-00-02');
    expect(a.text('f'.repeat(64))).toBe('1'.padStart(64, '0'));
    expect(a.text('192.168.2.1')).toBe('198.18.0.1');
    expect(a.text('192.168.2.1')).toBe('198.18.0.1');
    expect(a.text('192.168.2.2')).toBe('198.18.0.2');
    expect(a.text('fd00::1')).toBe('2001:db8::1');
    expect(a.text('home-assistant')).toBe('text-1');
    expect(a.text('')).toBe('');
  });

  it('replaces values with slashes per segment', () => {
    const a = new Anonymizer();
    expect(a.json({ id: 'node/pve', node: 'pve' }, {})).toEqual({ id: 'text-1/text-2', node: 'text-2' });
    expect(a.text('/immich')).toBe('/text-3');
    expect(a.text('192.168.2.0/24')).toBe('198.18.0.1/text-4');
  });

  it('keeps only strings whose exact position the shape names; numbers, booleans and null stay', () => {
    const a = new Anonymizer();
    const answer = {
      data: [{ status: 'online', name: 'pve', vmid: 101, shared: true, level: null, extra: { status: 'online' } }],
      status: 'online',
    };
    expect(a.json(answer, { data: [{ status: 'keep' }] })).toEqual({
      data: [
        {
          status: 'online',
          name: 'text-1',
          vmid: 101,
          shared: true,
          level: null,
          // `extra` is unknown, so its keys may be names as well.
          extra: { 'text-2': 'text-3' },
        },
      ],
      status: 'text-3',
    });
  });

  it('replaces the keys of maps except the listed ones', () => {
    const a = new Anonymizer();
    const shape = { Labels: { '*': 'mask', number: 'keep' }, Networks: { '*': {} } } as const;
    expect(
      a.json({ Labels: { owner: 'robin', number: '2' }, Networks: { lan: { Gateway: '10.0.0.1' } } }, shape),
    ).toEqual({
      Labels: { 'text-1': 'text-2', number: '2' },
      Networks: { 'text-3': { Gateway: '198.18.0.1' } },
    });
  });

  it('replaces a released field all the same when it holds an address, an id or a long text', () => {
    const a = new Anonymizer();
    for (const value of [
      '192.168.2.1',
      'fd00::1',
      '74:ac:b9:00:00:01',
      'a'.repeat(32),
      'me@example.org',
      'x '.repeat(60),
    ]) {
      expect(a.json(value, 'keep')).not.toBe(value);
    }
    expect(a.json('Up 3 days (healthy)', 'keep')).toBe('Up 3 days (healthy)');
    // `keep` covers a string, not whatever object a device puts there instead.
    expect(a.json({ secret: 'value' }, 'keep')).toEqual({ 'text-3': 'text-4' });
    expect(a.json({ secret: 'value' }, ['keep'])).toEqual({ 'text-3': 'text-4' });
  });

  it('knows texts that point to a network, also in the middle of a string', () => {
    for (const value of [
      '192.168.2.1:8443',
      '[fd00::1]:80',
      'Host 192.168.2.213 is not allowed',
      'router.example.de',
      'at 74-ac-b9-00-00-01',
      'id 88f7af54-98f8-306a-a1c7-c9349722b1f6',
      'robin@pve!token',
    ]) {
      expect(identifying(value), value).toBe(true);
      expect(new Anonymizer().json(value, 'keep')).not.toBe(value);
    }
    for (const value of [
      '29.1.3',
      '2026.12.0',
      '9.1.6-pve1',
      '4.1.13',
      'Exited (137) 1 day ago',
      'U7 Pro',
      'zfspool',
    ]) {
      expect(new Anonymizer().json(value, 'keep'), value).toBe(value);
    }
  });

  it('keeps digits for `number` and the day for `day`, nothing else', () => {
    const a = new Anonymizer();
    expect(a.json('12', 'number')).toBe('12');
    expect(a.json('robins-nas', 'number')).toBe('text-1');
    expect(a.json('2026-12-28T17:03:59Z', 'day')).toBe('2026-12-28T00:00:00Z');
    expect(a.json('2026-12-28T17:03:59.123+01:00', 'day')).toBe('2026-12-28T00:00:00Z');
    expect(a.json('2026-12-28T17:03:59Z robin', 'day')).toBe('text-2');
  });

  it('keeps how a task ended for `result`, but no error message', () => {
    const a = new Anonymizer();
    for (const value of ['OK', 'unknown', 'unexpected status', 'WARNINGS: 3'])
      expect(a.json(value, 'result')).toBe(value);
    expect(a.json('mount robins-nas failed', 'result')).toBe('text-1');
    expect(a.json('WARNINGS: 3 robin', 'result')).toBe('text-2');
  });

  it('releases no string of an error answer but keeps the described keys', () => {
    const shape = { errors: [{}], status: 'keep' } as const;
    expect(
      new Anonymizer().json({ errors: [{ code: 9109, message: 'x' }], status: 'x' }, shape, { release: false }),
    ).toEqual({
      errors: [{ code: 9109, message: 'text-1' }],
      status: 'text-1',
    });
  });

  it('survives hostile answers: inherited names, __proto__ and deep nesting', () => {
    const a = new Anonymizer();
    const answer = JSON.parse('{"__proto__":{"name":"x"},"constructor":"robin","*":"robin"}');
    const out = JSON.stringify(a.json(answer, { status: 'keep' }));
    expect(out).toBe('{"__proto__":{"text-1":"text-2"},"constructor":"text-3","*":"text-3"}');
    expect(({} as { name?: string }).name).toBeUndefined();
    const deep = JSON.parse(`${'['.repeat(50_000)}"robin"${']'.repeat(50_000)}`);
    expect(JSON.stringify(a.json(deep))).not.toContain('robin');
  });

  it('replaces what a wildcard matched in a path and free values in a query', () => {
    const a = new Anonymizer();
    const id = 'c'.repeat(64);
    expect(a.path(`/v1.52/containers/${id}/stats`, '/*/containers/*/stats')).toBe(
      `/v1.52/containers/${a.text(id)}/stats`,
    );
    // Only in front it is an API version.
    expect(a.path('/admin/v2/groups', '/admin/*/groups')).toBe(`/admin/${a.text('v2')}/groups`);
    expect(a.path('/admin/datastore/my%20store/groups', '/admin/datastore/*/groups')).toBe(
      `/admin/datastore/${a.text('my store')}/groups`,
    );
    expect(a.query(new URLSearchParams('page=2&all=true&name=robin&phone=491701234567'))).toEqual({
      page: '2',
      all: 'true',
      name: a.text('robin'),
      phone: a.text('491701234567'),
    });
  });
});
