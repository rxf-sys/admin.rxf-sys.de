import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CredentialsRejectedError,
  defineConfig,
  defineServerPlugin,
  field,
  originOf,
  PluginHttpError,
  type PluginManifest,
} from '@rxf/sdk';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { Scheduler } from '../collect/scheduler.ts';
import { auditEvents } from '../db/schema.ts';
import type { RegisteredPlugin } from '../plugins.generated.ts';
import { elevate, type SignedInClient, signedInAdmin, type TestApp, testApp } from '../test-support.ts';

let device: Server;
let origin: string;
let certDir: string;

function selfSigned(name: string): { key: Buffer; cert: Buffer } {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      join(certDir, `${name}.key`),
      '-out',
      join(certDir, `${name}.crt`),
      '-days',
      '2',
      '-subj',
      '/CN=device',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(join(certDir, `${name}.key`)), cert: readFileSync(join(certDir, `${name}.crt`)) };
}

beforeAll(async () => {
  certDir = mkdtempSync(join(tmpdir(), 'rxf-pins-'));
  device = createServer(selfSigned('first'), (_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => device.listen(0, '127.0.0.1', resolve));
  origin = `https://127.0.0.1:${(device.address() as AddressInfo).port}`;
});

afterAll(() => {
  device.close();
});

const manifest: PluginManifest = {
  id: 'fixture',
  name: { de: 'Fixture', en: 'Fixture' },
  description: { de: 'Test', en: 'Test' },
  version: '0.1.0',
  core: '^2.0.0',
  icon: 'box',
  category: 'monitoring',
  multiInstance: true,
};

let listed: unknown = [];

/** A device plugin with a trust-on-first-use target, as Proxmox will have. */
const fixture = defineServerPlugin({
  config: defineConfig({
    url: field(z.string(), { label: { de: 'URL', en: 'URL' }, adminOnly: true }),
    zone: field(z.optional(z.string()), { label: { de: 'Zone', en: 'Zone' }, options: 'zones' }),
  }),
  targets: (cfg) => [{ origin: originOf(cfg.url), tls: { mode: 'tofu' } }],
  allowBlockedAddresses: () => true,
  requests: { collect: [{ method: 'GET', path: '/**' }] },
  async test(ctx) {
    try {
      await ctx.http.request('GET', `${ctx.config.url}/`);
      return { ok: true, capabilities: [{ id: 'read', status: 'ok' }] };
    } catch (error) {
      if (!(error instanceof PluginHttpError)) throw error;
      const tls = error.code === 'TLS_SELF_SIGNED' ? [await ctx.http.inspectTls(ctx.config.url)] : [];
      return { ok: false, capabilities: [{ id: 'read', status: 'failed', code: error.code }], tls };
    }
  },
  options: {
    async zones(ctx) {
      await ctx.http.request('GET', `${ctx.config.url}/zones`);
      if (listed instanceof Error) throw listed;
      return listed as { value: string; label: string }[];
    },
  },
});

const registry: RegisteredPlugin[] = [{ manifest, load: async () => ({ default: fixture as never }) }];

describe('stored TLS pins and options providers', () => {
  let t: TestApp;
  let app: FastifyInstance;
  let admin: SignedInClient;
  let instanceId: string;

  const headers = () => ({ cookie: `__Host-rxf_session=${admin.token}`, 'x-csrf-token': admin.csrf });
  const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject(
      payload === undefined ? { method, url, headers: headers() } : { method, url, headers: headers(), payload },
    );
  const test = async () => (await call('POST', `/api/instances/${instanceId}/test`)).json();

  beforeEach(async () => {
    t = testApp(undefined, registry);
    app = t.app;
    admin = await signedInAdmin(t);
    await elevate(t, admin);
    const created = await call('POST', '/api/instances', { pluginId: 'fixture', name: 'PVE', config: { url: origin } });
    instanceId = created.json().id;
  });

  afterEach(async () => {
    await app.close();
  });

  it('shows the certificate of a tofu target as pinnable, then trusts it after a fresh look', async () => {
    const before = await test();
    expect(before.ok).toBe(false);
    expect(before.capabilities[0].code).toBe('TLS_SELF_SIGNED');
    const cert = before.tls[0];
    expect(cert).toMatchObject({ origin: originOf(origin), pinnable: true, trusted: false });

    const trust = (leafSha256: string) => call('POST', `/api/instances/${instanceId}/trust`, { origin, leafSha256 });
    t.clock.now += 11 * 60_000;
    expect((await trust(cert.leafSha256)).json().error.code).toBe('REAUTH_REQUIRED');
    await elevate(t, admin);
    expect((await trust('0'.repeat(64))).json().error.code).toBe('CERTIFICATE_CHANGED');
    expect(
      (
        await call('POST', `/api/instances/${instanceId}/trust`, {
          origin: 'https://other:1',
          leafSha256: cert.leafSha256,
        })
      ).json().error.code,
    ).toBe('NOT_PINNABLE');
    expect((await trust(cert.leafSha256)).statusCode).toBe(200);

    expect((await test()).ok).toBe(true);
    const audits = t.database.db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.event === 'instance.certificate_trusted');
    expect(audits.map((row) => row.result)).toEqual(['denied', 'success']);
    expect(JSON.parse(audits[1]?.detailsJson ?? '{}')).toEqual({
      origin: originOf(origin),
      previous: null,
      current: cert.leafSha256,
    });
  });

  it('fails closed when the device presents another certificate after the pin', async () => {
    const cert = (await test()).tls[0];
    await elevate(t, admin);
    await call('POST', `/api/instances/${instanceId}/trust`, { origin, leafSha256: cert.leafSha256 });
    device.setSecureContext(selfSigned('second'));
    const after = await test();
    expect(after.capabilities[0].code).toBe('TLS_PIN_MISMATCH');
  });

  it('lists options from the device and checks what the plugin returns', async () => {
    const options = (id: string) => call('POST', `/api/instances/${instanceId}/options/${id}`);
    const cert = (await test()).tls[0];
    await elevate(t, admin);
    await call('POST', `/api/instances/${instanceId}/trust`, { origin, leafSha256: cert.leafSha256 });

    listed = [{ value: 'rxf-sys.de', label: 'rxf-sys.de' }];
    expect((await options('zones')).json()).toEqual({ options: [{ value: 'rxf-sys.de', label: 'rxf-sys.de' }] });
    listed = [{ value: 'x'.repeat(300), label: 'too long' }];
    expect((await options('zones')).json().error.code).toBe('INVALID_OPTIONS');
    listed = new PluginHttpError('HTTP_TIMEOUT', 'slow');
    expect((await options('zones')).json().error.code).toBe('HTTP_TIMEOUT');
    listed = new CredentialsRejectedError('TOKEN_INVALID', 'no');
    expect((await options('zones')).json().error.code).toBe('TOKEN_INVALID');
    // Once the device rejected the credentials, looking at the form must not try them again.
    const health = vi.spyOn(Scheduler.prototype, 'health').mockReturnValue('credentials-rejected');
    listed = [];
    expect((await options('zones')).json().error.code).toBe('CREDENTIALS_REJECTED');
    health.mockRestore();
    expect((await options('nope')).statusCode).toBe(404);
    // Inherited members of the provider object are no providers.
    expect((await options('constructor')).statusCode).toBe(404);
  });
});
