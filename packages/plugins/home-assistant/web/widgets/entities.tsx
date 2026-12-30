import { Stack } from '@rxf/ui';
import type { WidgetProps } from '@rxf/web-sdk';
import { translator } from '../i18n.ts';
import { EntityList, Home } from '../list.tsx';
import { byUrgency } from '../state.ts';

const SHOWN = { S: 5, M: 5, L: 12, XL: 12 } as const;

/** The chosen entities, those that need a look first. */
export default function EntitiesWidget({ instanceId, size, data, locale, PageLink }: WidgetProps) {
  const t = translator(locale);
  return (
    <Stack>
      <Home instanceId={instanceId} data={data} locale={locale}>
        {(entities) => (
          <>
            <EntityList entities={entities.toSorted(byUrgency).slice(0, SHOWN[size])} locale={locale} />
            {entities.length > SHOWN[size] ? (
              <PageLink page="entities">{t('widget.all', { count: entities.length })}</PageLink>
            ) : null}
          </>
        )}
      </Home>
    </Stack>
  );
}
