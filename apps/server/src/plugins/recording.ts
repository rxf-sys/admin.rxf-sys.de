import type { RecordingResponse } from '@rxf/contracts';
import {
  type Collector,
  type HttpClient,
  type HttpResponse,
  matchesRule,
  type PluginContext,
  PluginHttpError,
  type RecordingRule,
  type RecordingShape,
  type ServerPlugin,
} from '@rxf/sdk';
import { Anonymizer, identifying } from './anonymize.ts';

/** Far above a real recording; a device that answers without end must not fill the memory. */
const MAX_EXCHANGES = 1_000;
const MAX_TOTAL_CHARS = 16 * 1024 * 1024;
const MEDIA_TYPES = ['application/json', 'text/html', 'text/plain'];

type Exchange = RecordingResponse['exchanges'][number];

/** Requests a recording may send: those the plugin describes, and never more than its collectors may. */
export function recordingRules(plugin: ServerPlugin): RecordingRule[] {
  return (plugin.recording ?? []).filter((rule) =>
    plugin.requests.collect.some(
      (allowed) =>
        allowed.method === rule.method && allowed.path === rule.path && allowed.soapAction === rule.soapAction,
    ),
  );
}

/** Headers can carry cookies and host names; only these two matter to plugins, and only in this form. */
function headersOf(response: HttpResponse): Record<string, string> {
  const sent = (response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  const type = MEDIA_TYPES.find((known) => known === sent);
  const api = /^\d+\.\d+$/.exec(response.headers['api-version'] ?? '')?.[0];
  return { ...(type ? { 'content-type': type } : {}), ...(api ? { 'api-version': api } : {}) };
}

function bodyOf(
  { status, body }: HttpResponse,
  shape: RecordingShape,
  anonymizer: Anonymizer,
): Pick<Exchange, 'json' | 'text'> {
  const release = status >= 200 && status <= 299;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Pages and messages may contain anything; only Docker's answer to a ping is worth keeping.
    return { text: release && shape === 'keep' && body.trim() === 'OK' ? 'OK' : '' };
  }
  return { json: anonymizer.json(parsed, shape, { release }) };
}

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'COLLECTOR_FAILED';
};

/**
 * The last check before a recording is handed out: whether a stored secret, or an address, account or id from
 * the instance's config, shows up in clear text.
 */
export function leaks(recording: unknown, ctx: Pick<PluginContext<never>, 'config' | 'secrets'>): boolean {
  const text = JSON.stringify(recording);
  const configured = Object.values(ctx.config as Record<string, unknown>)
    .flat()
    .filter((value): value is string => typeof value === 'string' && identifying(value));
  // Compared in JSON form, so quotes and line breaks do not hide a value.
  return [...Object.values(ctx.secrets), ...configured].some(
    (value) => value.length >= 4 && text.includes(JSON.stringify(value).slice(1, -1)),
  );
}

/**
 * Runs the collectors once and keeps every answer, anonymized before it is stored. Origins, request headers
 * and request bodies are left out: they hold the host, the credentials and ids. `ctx.http` must be limited to
 * `recordingRules`; the results of the collectors are discarded.
 */
export async function recordCollectors(
  rules: readonly RecordingRule[],
  collectors: readonly Collector<never>[],
  ctx: PluginContext<never>,
): Promise<Pick<RecordingResponse, 'collectors' | 'exchanges'>> {
  const anonymizer = new Anonymizer();
  const exchanges: Exchange[] = [];
  const outcomes: RecordingResponse['collectors'] = [];
  let chars = 0;
  let finished = false;
  const keep = (exchange: Exchange) => {
    // A request that outlives its collector must not slip in after the final check.
    if (!finished) exchanges.push(exchange);
  };

  const recorder = (collector: string, runSignal: AbortSignal): HttpClient => ({
    ...ctx.http,
    async request(method, url, init = {}) {
      const { pathname, searchParams } = new URL(url);
      const rule = rules.find((candidate) => matchesRule(candidate, method, pathname, init.headers));
      if (!rule) throw new PluginHttpError('REQUEST_NOT_ALLOWED', 'the plugin does not describe this answer');
      const signal = init.signal ? AbortSignal.any([init.signal, runSignal]) : runSignal;
      if (exchanges.length >= MAX_EXCHANGES || chars > MAX_TOTAL_CHARS) {
        throw Object.assign(new Error('the device answers too much'), { code: 'RECORDING_TOO_LARGE' });
      }
      const sent = {
        collector,
        method,
        path: anonymizer.path(pathname, rule.path),
        query: anonymizer.query(searchParams),
      };
      try {
        const response = await ctx.http.request(method, url, { ...init, signal });
        chars += response.body.length;
        keep({
          ...sent,
          status: response.status,
          headers: headersOf(response),
          ...bodyOf(response, rule.answer, anonymizer),
        });
        return response;
      } catch (error) {
        keep({ ...sent, error: codeOf(error) });
        throw error;
      }
    },
  });

  for (const collector of collectors) {
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(collector.timeoutMs)]);
    try {
      await collector.run({ ...ctx, http: recorder(collector.id, signal), signal });
      outcomes.push({ id: collector.id, ok: true });
    } catch (error) {
      outcomes.push({ id: collector.id, ok: false, code: codeOf(error) });
    }
  }
  finished = true;
  return { collectors: outcomes, exchanges };
}
