import type { QueryDefinition } from '@rxf/sdk';
import * as z from 'zod/mini';
import { type Ctx, clean, FritzError, openSession, parseElements, ruleOf } from './api.ts';
import { type FritzConfig, originOfConfig } from './config.ts';

const PATH = '/calllist.lua';
const MAX_CALLS = 100;

const TYPES = new Map(
  Object.entries({
    1: 'incoming',
    2: 'missed',
    3: 'outgoing',
    9: 'incomingActive',
    10: 'rejected',
    11: 'outgoingActive',
  }),
);
const talked = (type: string) => type === 'incoming' || type === 'outgoing';

/** `26.12.26 10:15` as `2026-12-26T10:15`: the time on the clock of the box, which does not name its zone. */
function timeOf(value: string | undefined): string | null {
  const [, day, month, year, clock] =
    /^(\d\d)\.(\d\d)\.(\d\d) ([01]\d:[0-5]\d|2[0-3]:[0-5]\d)$/.exec(value ?? '') ?? [];
  const at = `20${year}-${month}-${day}T${clock}`;
  const date = new Date(`${at}Z`);
  // A date like 31.02. would roll over into the next month.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(at) ? at : null;
}

/** `1:05` in minutes, which is as exact as the box is. */
function minutesOf(value: string | undefined): number | null {
  const [, hours, minutes] = /^(\d{1,3}):([0-5]\d)$/.exec(value ?? '') ?? [];
  return hours === undefined ? null : Number(hours) * 60 + Number(minutes);
}

/** The other side; null when the caller hides it, or when the type does not say which side is the own one. */
function numberOf(type: string, { Caller, Called }: Record<string, string>): string | null {
  if (type === 'other') return null;
  return clean(type.startsWith('outgoing') ? Called : Caller, 40);
}

export function parseCalls(xml: string) {
  if (!/<root\b/.test(xml)) throw new FritzError('UNEXPECTED_ANSWER', 'the box sent no call list');
  // The last part is what follows the last call, or a call cut off in the middle.
  return xml
    .split('</Call>', MAX_CALLS + 1)
    .slice(0, -1)
    .map((part) => {
      const call = parseElements(part.slice(part.lastIndexOf('<Call>') + 1));
      const type = TYPES.get(call.Type ?? '') ?? 'other';
      return {
        type,
        name: clean(call.Name, 80),
        number: numberOf(type, call),
        device: clean(call.Device, 60),
        at: timeOf(call.Date),
        minutes: talked(type) ? minutesOf(call.Duration) : null,
      };
    });
}

async function readCalls(ctx: Ctx) {
  const read = openSession(ctx);
  // First something the user may read for sure: only then does a refusal mean the right is missing, not the password.
  await read('box');
  const url = (await read('calls')).NewCallListURL ?? '';
  // Only the session id is taken from the answer, so the box does not decide where the next request goes.
  const sid = /[?&]sid=([0-9a-f]{16})(?:&|$)/i.exec(url)?.[1];
  if (!sid || /^0+$/.test(sid)) throw new FritzError('UNEXPECTED_ANSWER', 'the box gave no access to the call list');
  const res = await ctx.http.request('GET', `${originOfConfig(ctx.config)}${PATH}?sid=${sid}&max=${MAX_CALLS}`, {
    signal: ctx.signal,
  });
  if (res.status !== 200) throw new FritzError('HTTP_STATUS', `the call list failed (HTTP ${res.status})`);
  return { calls: parseCalls(res.body) };
}

/**
 * Who called whom is personal data (ADR 0008, T15). It is read when someone asks for it, from operator up, and is
 * not stored. Own numbers and the paths of voice messages do not leave the server.
 */
export const queries: Record<string, QueryDefinition<FritzConfig>> = {
  'box.calls': {
    role: 'operator',
    target: 'Host',
    requests: [ruleOf('box'), ruleOf('calls'), { method: 'GET', path: PATH }],
    result: z.object({
      calls: z.array(
        z.object({
          type: z.string(),
          name: z.nullable(z.string()),
          number: z.nullable(z.string()),
          device: z.nullable(z.string()),
          at: z.nullable(z.string()),
          minutes: z.nullable(z.number()),
        }),
      ),
    }),
    run: readCalls,
  },
};
