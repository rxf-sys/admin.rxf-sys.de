import { Choice } from '@rxf/ui';
import { useState, useSyncExternalStore } from 'react';
import { keepChoice, readChoice } from '../browser-storage.ts';
import { t } from '../i18n.ts';
import { ErrorInView } from '../ui/Field.tsx';

function onChoice(changed: () => void) {
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
}

const useChoice = (key: string) => useSyncExternalStore(onChoice, () => readChoice(key));

/** For this browser, not for the account: a phone and a desk want different things. `boot.ts` puts both on the page. */
export function Appearance() {
  const theme = useChoice('rxf.theme');
  const density = useChoice('rxf.density');
  const [failed, setFailed] = useState(false);
  return (
    <>
      <Choice
        titled
        label={t('appearance.theme')}
        value={theme === 'dark' || theme === 'light' ? theme : 'system'}
        options={[
          ['dark', t('appearance.dark')],
          ['light', t('appearance.light')],
          ['system', t('appearance.system')],
        ]}
        onChange={(value) => setFailed(!keepChoice('rxf.theme', value === 'system' ? null : value))}
      />
      <Choice
        titled
        label={t('appearance.density')}
        value={density === 'dense' ? 'dense' : 'calm'}
        options={[
          ['calm', t('appearance.calm')],
          ['dense', t('appearance.dense')],
        ]}
        onChange={(value) => setFailed(!keepChoice('rxf.density', value === 'calm' ? null : value))}
      />
      <ErrorInView message={failed ? t('choice.notKept') : null} />
    </>
  );
}
