import type { networkInterfaces } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { PluginHttpError } from './errors.ts';
import { createAddressGuard } from './guard.ts';

vi.mock('node:os', () => ({
  networkInterfaces: (): Partial<ReturnType<typeof networkInterfaces>> => ({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never],
    eth0: [
      { address: '172.30.10.20', family: 'IPv4', internal: false } as never,
      { address: 'fd00::20', family: 'IPv6', internal: false } as never,
    ],
  }),
}));

const codeOf = (run: () => void) => {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof PluginHttpError ? error.code : error;
  }
};

describe('createAddressGuard', () => {
  const guard = createAddressGuard({ allowBlocked: false });

  it.each([
    '127.0.0.1',
    '127.9.9.9',
    '0.0.0.0',
    '169.254.169.254',
    '::1',
    '::',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    // The container itself.
    '172.30.10.20',
    'fd00::20',
  ])('blocks %s', (address) => {
    expect(codeOf(() => guard.assertAllowed(address))).toBe('TARGET_BLOCKED');
  });

  it('leaves the devices of the LAN reachable', () => {
    for (const address of ['192.168.2.200', '10.0.0.5', '172.30.10.21', 'fd00::21']) {
      expect(codeOf(() => guard.assertAllowed(address))).toBeNull();
    }
  });

  it('refuses a name when only one of its addresses is blocked', async () => {
    const mixed = createAddressGuard({
      allowBlocked: false,
      lookup: ((_host: string, _options: unknown, callback: (error: null, list: object[]) => void) =>
        callback(null, [
          { address: '192.168.2.200', family: 4 },
          { address: '172.30.10.20', family: 4 },
        ])) as never,
    });
    await expect(mixed.resolve('devices.example')).rejects.toMatchObject({ code: 'TARGET_BLOCKED' });
  });
});
