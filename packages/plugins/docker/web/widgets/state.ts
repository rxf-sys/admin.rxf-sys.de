import type { EntityResponse } from '@rxf/contracts';
import type { translator } from '../i18n.ts';

/** The state of a container in words, with its health while it runs. */
export function stateText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  const a = entity.attrs;
  switch (a.state) {
    case 'running':
      if (a.health === 'unhealthy') return t('state.unhealthy');
      if (a.health === 'starting') return t('state.starting');
      return a.health === 'healthy' ? t('state.healthy') : t('state.running');
    case 'restarting':
      return t('state.restarting');
    case 'paused':
      return t('state.paused');
    case 'exited':
      return a.exitCode === 0 ? t('state.exitedOk') : t('state.exited', { code: String(a.exitCode ?? '?') });
    case 'dead':
      return t('state.dead');
    default:
      return t('state.unknown');
  }
}
