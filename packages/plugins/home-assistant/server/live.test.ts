import { type CollectResult, CredentialsRejectedError, ExcessiveAccessError, type StreamContext } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import type { HaConfig } from './config.ts';
import plugin from './index.ts';
import { open } from './live.ts';

const TOKEN = 'token-0123456789-0123456789';
const user = { id: 'u', name: 'rxf-dashboard', is_owner: false, is_admin: false };
const homeConfig = { version: '2026.12.3', latitude: 52.1, longitude: 13.2, recovery_mode: false, safe_mode: false };

/** Plays Home Assistant; messages as Home Assistant 2026.12 sends them. */
function connect(entities: string[]) {
  const sent: Record<string, unknown>[] = [];
  const emitted: CollectResult[] = [];
  const handler = open({
    config: { url: 'http://ha.test:8123', token: '', entities },
    secrets: { token: TOKEN },
    send: (message: Record<string, unknown>) => sent.push(message),
    emit: (snapshot: CollectResult) => emitted.push(snapshot),
  } as unknown as StreamContext<HaConfig>);
  const answer = (type: string, result: unknown, success = true) => {
    const { id } = sent.findLast((message) => message.type === type) ?? {};
    handler.message({ id, type: 'result', success, ...(success ? { result } : { error: { message: 'secret text' } }) });
  };
  const event = (body: unknown) => {
    const { id } = sent.findLast((message) => message.type === 'subscribe_entities') ?? {};
    handler.message({ id, type: 'event', event: body });
  };
  const signIn = () => {
    handler.message({ type: 'auth_required', ha_version: '2026.12.3' });
    handler.message({ type: 'auth_ok', ha_version: '2026.12.3' });
  };
  const follow = (config: unknown = homeConfig) => {
    signIn();
    answer('auth/current_user', user);
    answer('get_config', config);
  };
  const latest = (id: string) => emitted.at(-1)?.entities.find((entity) => entity.externalId === id);
  return { handler, sent, emitted, answer, event, signIn, follow, latest };
}

const types = (sent: Record<string, unknown>[]) => sent.map((message) => message.type);

/** How one entity is judged and described. */
function judged(id: string, state: string, attributes: Record<string, unknown> = {}) {
  const { follow, event, latest, emitted } = connect([id]);
  follow();
  event({ a: { [id]: { s: state, a: attributes, c: 'x', lc: 1798264920.3 } } });
  const entity = latest(id);
  return {
    status: entity?.status,
    reason: entity?.statusReason,
    attrs: entity?.attrs,
    metrics: emitted.at(-1)?.metrics,
  };
}

describe('connection', () => {
  it('signs in, checks the rights and only then follows the chosen entities', () => {
    const { handler, sent, answer, signIn, event, emitted } = connect(['light.desk']);
    handler.ping();
    expect(sent).toEqual([]);
    signIn();
    expect(sent).toEqual([
      { type: 'auth', access_token: TOKEN },
      { id: 1, type: 'auth/current_user' },
    ]);
    answer('auth/current_user', user);
    answer('get_config', homeConfig);
    expect(sent.at(-1)).toEqual({ id: 3, type: 'subscribe_entities', entity_ids: ['light.desk'] });
    answer('subscribe_entities', null);
    expect(emitted).toEqual([]);
    event({ a: { 'light.desk': { s: 'on', a: { friendly_name: 'Desk' }, c: 'x', lc: 1 } } });
    expect(emitted).toHaveLength(1);
    handler.ping();
    expect(sent.at(-1)).toEqual({ id: 4, type: 'ping' });
    handler.message({ id: 4, type: 'pong' });
    expect(emitted).toHaveLength(1);
  });

  it('sends nothing its allowlist does not name, and nothing that switches', () => {
    const { follow, handler, sent } = connect(['light.desk']);
    follow();
    handler.ping();
    const allowed = plugin.requests.stream?.[0]?.messages ?? [];
    expect(types(sent).filter((type) => !allowed.includes(String(type)))).toEqual([]);
    expect(allowed.filter((type) => /call|service|fire|execute|update/.test(type))).toEqual([]);
  });

  it('never subscribes without ids, which would mean every entity', () => {
    const { follow, sent, emitted } = connect([]);
    follow();
    expect(types(sent)).not.toContain('subscribe_entities');
    expect(emitted.at(-1)?.entities.map((entity) => entity.kind)).toEqual(['Host']);
  });

  it('stops on a rejected token', () => {
    const { handler } = connect(['light.desk']);
    handler.message({ type: 'auth_required' });
    expect(() => handler.message({ type: 'auth_invalid', message: 'Invalid access token' })).toThrow(
      CredentialsRejectedError,
    );
  });

  it.each([{ is_admin: true }, { is_owner: true }])('refuses the token of an administrator (%o)', (rights) => {
    const { signIn, answer, sent } = connect(['light.desk']);
    signIn();
    expect(() => answer('auth/current_user', { ...user, ...rights })).toThrow(ExcessiveAccessError);
    expect(types(sent)).not.toContain('subscribe_entities');
  });

  it('gives up on answers it does not understand, without repeating them', () => {
    const code = (run: () => void) => {
      try {
        run();
      } catch (error) {
        expect(String(error)).not.toContain('secret');
        return (error as { code: string }).code;
      }
      return null;
    };
    const { handler, signIn, answer, follow, event } = connect(['light.desk']);
    expect(code(() => handler.message('secret'))).toBe('UNEXPECTED_ANSWER');
    signIn();
    expect(code(() => answer('auth/current_user', { is_admin: 'secret' }))).toBe('UNEXPECTED_ANSWER');
    signIn();
    expect(code(() => answer('auth/current_user', null, false))).toBe('COMMAND_REFUSED');
    follow();
    expect(code(() => event({ a: { 'light.desk': 'secret' } }))).toBe('UNEXPECTED_ANSWER');
  });
});

describe('states', () => {
  it('applies differences, removed attributes and removed entities', () => {
    const { follow, event, latest } = connect(['sensor.temp', 'sensor.other']);
    follow();
    event({
      a: {
        'sensor.temp': {
          s: '21.5',
          a: { friendly_name: 'Living room', unit_of_measurement: '°C', device_class: 'temperature' },
          c: 'x',
          lc: 100,
        },
      },
    });
    expect(latest('sensor.temp')).toMatchObject({
      name: 'Living room',
      status: 'ok',
      attrs: { value: 21.5, unit: '°C', since: 100_000 },
    });
    expect(latest('sensor.other')).toMatchObject({ status: 'warn', statusReason: 'ENTITY_NOT_FOUND' });
    event({ c: { 'sensor.temp': { '+': { s: '22', lc: 200.5, c: 'y' } } } });
    expect(latest('sensor.temp')).toMatchObject({ name: 'Living room', attrs: { value: 22, since: 200_500 } });
    event({ c: { 'sensor.temp': { '+': { lu: 201 }, '-': { a: ['friendly_name', 'device_class'] } } } });
    expect(latest('sensor.temp')?.name).toBe('sensor.temp');
    expect(latest('sensor.temp')?.attrs).toEqual({
      domain: 'sensor',
      state: '22',
      since: 200_500,
      unit: '°C',
      value: 22,
    });
    event({ r: ['sensor.temp'] });
    expect(latest('sensor.temp')).toMatchObject({ statusReason: 'ENTITY_NOT_FOUND' });
  });

  it.each([
    ['light.desk', 'unavailable', undefined, 'warn', 'UNAVAILABLE'],
    ['light.desk', 'unknown', undefined, 'unknown', 'STATE_UNKNOWN'],
    ['binary_sensor.leak', 'on', 'moisture', 'crit', 'DANGER'],
    ['binary_sensor.leak', 'off', 'moisture', 'ok', undefined],
    ['binary_sensor.kitchen', 'on', 'heat', 'crit', 'DANGER'],
    ['lock.door', 'jammed', undefined, 'warn', 'PROBLEM'],
    ['binary_sensor.door', 'on', 'door', 'ok', undefined],
    ['binary_sensor.pump', 'on', 'problem', 'warn', 'PROBLEM'],
    ['sensor.battery', '19', 'battery', 'warn', 'BATTERY_LOW'],
    ['sensor.battery', '20', 'battery', 'ok', undefined],
    ['alarm_control_panel.home', 'triggered', undefined, 'crit', 'DANGER'],
  ])('%s %s (%s) is %s', (id, state, device_class, status, reason) => {
    const attributes = { ...(device_class ? { device_class } : {}), unit_of_measurement: '%' };
    expect(judged(id, state, attributes)).toMatchObject({ status, reason });
  });

  it('measures numbers with a unit, by class, and the room of a thermostat', () => {
    const metric = (id: string, state: string, attributes: Record<string, unknown>) =>
      judged(id, state, attributes).metrics?.map(({ name, unit, value }) => [name, unit, value]);
    expect(metric('sensor.power', '-12.5', { device_class: 'power', unit_of_measurement: 'W' })).toEqual([
      ['ha.power', 'W', -12.5],
    ]);
    expect(metric('sensor.count', '1e3', { state_class: 'total' })).toEqual([['ha.value', '', 1000]]);
    expect(metric('sensor.serial', '0012345', {})).toEqual([]);
    expect(metric('sensor.text', '0x10', { unit_of_measurement: 'W' })).toEqual([]);
    expect(metric('sensor.odd', '1', { device_class: 'Bad Class!', unit_of_measurement: 'W' })).toEqual([
      ['ha.value', 'W', 1],
    ]);
    expect(metric('sensor.evil', '1', { device_class: 'x_days_left', unit_of_measurement: 'd' })).toEqual([
      ['ha.value', 'd', 1],
    ]);
    const thermostat = { current_temperature: 20.5, temperature: 21, temperature_unit: '°C' };
    expect(metric('climate.room', 'heat', thermostat)).toEqual([['ha.temperature', '°C', 20.5]]);
    expect(judged('climate.room', 'heat', thermostat).attrs).toMatchObject({ value: 20.5, target: 21, state: 'heat' });
    expect(metric('climate.room', 'off', { current_temperature: null })).toEqual([]);
  });

  it('keeps neither entities nobody chose nor impossible times nor long texts', () => {
    const { follow, event, emitted, latest } = connect(['light.desk']);
    follow();
    const long = { s: 'on', a: { friendly_name: 'n'.repeat(400_000), unit_of_measurement: 'a\n' }, lc: 1e13 };
    event({ a: { 'light.desk': long, 'light.other': { s: 'on' }, ['__proto__']: { s: 'on' } } });
    event({ c: { 'light.other': { '+': { s: 'off' } } } });
    expect(emitted.at(-1)?.entities.map((entity) => entity.externalId)).toEqual(['home-assistant', 'light.desk']);
    expect(latest('light.desk')).toMatchObject({ name: 'n'.repeat(200), attrs: { since: null, unit: 'a' } });
  });

  it('passes on neither the location nor attributes nobody asked for', () => {
    const { follow, event, emitted } = connect(['camera.door', 'person.a']);
    follow();
    event({
      a: {
        'camera.door': { s: 'idle', a: { access_token: 'cam-secret', entity_picture: '/api/x?token=cam-secret' } },
        'person.a': { s: `home\u0000${'x'.repeat(300)}`, a: { latitude: 52.123, friendly_name: '\u202e\n' } },
      },
    });
    const text = JSON.stringify(emitted);
    expect(text).not.toMatch(/cam-secret|52\.1|13\.2/);
    const person = emitted.at(-1)?.entities.find((entity) => entity.externalId === 'person.a');
    expect(person?.name).toBe('person.a');
    expect(String(person?.attrs?.state)).toHaveLength(100);
  });

  it.each([
    [{ recovery_mode: true }, 'crit', 'RECOVERY_MODE'],
    [{ safe_mode: true }, 'warn', 'SAFE_MODE'],
  ])('reports %o of Home Assistant itself', (mode, status, statusReason) => {
    const { follow, latest } = connect([]);
    follow({ ...homeConfig, ...mode });
    expect(latest('home-assistant')).toMatchObject({ kind: 'Host', status, statusReason });
  });
});
