import { describe, expect, it } from 'vitest';
import { createTokenCache } from './tokens.ts';

const HOUR = 3_600_000;
const MINUTE = 60_000;

function setup(expiresInMs = HOUR) {
  let time = 0;
  let loads = 0;
  const cache = createTokenCache(() => time);
  return {
    cache,
    at: (ms: number) => {
      time = ms;
    },
    get: () =>
      cache.get(async () => {
        loads += 1;
        return { value: `token-${loads}`, expiresInMs };
      }),
    loads: () => loads,
  };
}

describe('createTokenCache', () => {
  it('reuses a token and renews it five minutes before it expires', async () => {
    const t = setup();
    expect(await t.get()).toBe('token-1');
    t.at(HOUR - 5 * MINUTE - 1);
    expect(await t.get()).toBe('token-1');
    t.at(HOUR - 5 * MINUTE);
    expect(await t.get()).toBe('token-2');
  });

  it('uses a short token for half its life, and one without a lifetime only once', async () => {
    const short = setup(2 * MINUTE);
    await short.get();
    short.at(MINUTE - 1);
    expect(await short.get()).toBe('token-1');
    short.at(MINUTE);
    expect(await short.get()).toBe('token-2');

    const none = setup(0);
    await none.get();
    expect(await none.get()).toBe('token-2');
  });

  it('shares one request between calls at the same time', async () => {
    const t = setup();
    expect(await Promise.all([t.get(), t.get()])).toEqual(['token-1', 'token-1']);
    expect(t.loads()).toBe(1);
  });

  it('does not remember a failure', async () => {
    const t = setup();
    const failing = t.cache.get(async () => {
      throw new Error('refused');
    });
    await expect(failing).rejects.toThrow('refused');
    const failingAtOnce = t.cache.get(() => {
      throw new Error('refused at once');
    });
    await expect(failingAtOnce).rejects.toThrow('refused at once');
    expect(await t.get()).toBe('token-1');
  });

  it('drops a refused token, but not a newer one', async () => {
    const t = setup();
    await t.get();
    t.cache.drop('token-1');
    expect(await t.get()).toBe('token-2');
    t.cache.drop('token-1');
    expect(await t.get()).toBe('token-2');
  });
});
