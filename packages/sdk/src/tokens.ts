/** A short-lived access token as an authorization server issues it. */
export interface AccessToken {
  value: string;
  expiresInMs: number;
}

/**
 * Keeps the access token of one instance between runs (OAuth client credentials). It lives in memory only and
 * ends with the instance: the token is a secret, so it never belongs in the database, the log or an entity.
 */
export interface TokenCache {
  /** The current token, or a new one from `load`. Calls at the same time share one `load` and its failure. */
  get(load: () => Promise<AccessToken>): Promise<string>;
  /** Forgets a token the API refused. A newer one stays. */
  drop(value: string): void;
}

/** Renewed this long before it expires, so a run never starts with a token that ends midway. */
const RENEW_BEFORE_MS = 5 * 60_000;

export function createTokenCache(now: () => number): TokenCache {
  let current: { value: string; renewAt: number } | null = null;
  let pending: Promise<string> | null = null;

  async function renew(load: () => Promise<AccessToken>): Promise<string> {
    const { value, expiresInMs } = await load();
    // Tokens shorter than twice the margin are used for half their life.
    current = { value, renewAt: now() + expiresInMs - Math.min(RENEW_BEFORE_MS, expiresInMs / 2) };
    return value;
  }

  return {
    async get(load) {
      if (current && now() < current.renewAt) return current.value;
      if (!pending) {
        pending = renew(load);
        // Only after the assignment: a `load` that throws at once would otherwise stay the answer forever.
        const settled = () => {
          pending = null;
        };
        pending.then(settled, settled);
      }
      return pending;
    },
    drop(value) {
      if (current?.value === value) current = null;
    },
  };
}
