import { ExcessiveAccessError, type StreamContext, type StreamHandler } from '@rxf/sdk';
import * as z from 'zod/mini';
import { HaError, type HaInfo, haConfig, tokenRejected } from './api.ts';
import type { HaConfig } from './config.ts';
import { apply, type HaState, snapshot, statesEvent } from './states.ts';

const envelope = z.object({
  type: z.string(),
  id: z.optional(z.number()),
  success: z.optional(z.boolean()),
  result: z.optional(z.unknown()),
  event: z.optional(z.unknown()),
});
const currentUser = z.object({ is_admin: z.boolean(), is_owner: z.boolean() });

function checked<T>(schema: z.ZodMiniType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HaError('UNEXPECTED_ANSWER', `unexpected ${what} from Home Assistant`);
  return parsed.data;
}

/** One connection: sign in, check the rights of the token, then follow the chosen entities. */
export function open(ctx: StreamContext<HaConfig>): StreamHandler {
  const chosen = ctx.config.entities;
  const wanted = new Set(chosen);
  const states = new Map<string, HaState>();
  const answers = new Map<number, (result: unknown) => void>();
  let signedIn = false;
  let lastId = 0;
  let subscription: number | null = null;
  let info: HaInfo | null = null;

  const send = (type: string, more: Record<string, unknown> = {}) => {
    lastId += 1;
    ctx.send({ id: lastId, type, ...more });
    return lastId;
  };
  const ask = (type: string, then: (result: unknown) => void) => answers.set(send(type), then);
  const emit = () => {
    if (info) ctx.emit(snapshot(info, chosen, states));
  };

  const start = () => {
    ask('auth/current_user', (user) => {
      const { is_admin, is_owner } = checked(currentUser, user, 'user');
      if (is_admin || is_owner) {
        throw new ExcessiveAccessError('TOKEN_IS_ADMIN', 'the token belongs to an administrator');
      }
      ask('get_config', (answer) => {
        info = checked(haConfig, answer, 'configuration');
        // Without ids Home Assistant would send every entity there is.
        if (chosen.length > 0) subscription = send('subscribe_entities', { entity_ids: chosen });
        else emit();
      });
    });
  };

  return {
    message(data) {
      const { type, id, success, result, event } = checked(envelope, data, 'message');
      if (type === 'auth_required') ctx.send({ type: 'auth', access_token: ctx.secrets.token });
      else if (type === 'auth_invalid') throw tokenRejected();
      else if (type === 'auth_ok') {
        signedIn = true;
        start();
      } else if (type === 'result' && id !== undefined) {
        if (!success) throw new HaError('COMMAND_REFUSED', 'Home Assistant refused a request');
        const then = answers.get(id);
        answers.delete(id);
        then?.(result);
      } else if (type === 'event' && id !== undefined && id === subscription) {
        apply(states, wanted, checked(statesEvent, event, 'event'));
        emit();
      }
    },
    ping() {
      // While signing in, anything but the token counts as a failed attempt.
      if (signedIn) send('ping');
    },
  };
}
