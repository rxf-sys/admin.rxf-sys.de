import type { PageProps } from '@rxf/web-sdk';
import styles from '../ha.module.css';
import { translator } from '../i18n.ts';
import { EntityList, Home } from '../list.tsx';
import { byName, groupOf, groups } from '../state.ts';

/** Every chosen entity, by what it is for. */
export default function EntitiesPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  return (
    <Home instanceId={instanceId} data={data} locale={locale}>
      {(entities) =>
        groups.map((group) => {
          const members = entities.filter((entity) => groupOf(entity) === group).sort(byName);
          return members.length === 0 ? null : (
            <section key={group} className={styles.group}>
              <h2 className={styles.heading}>{t(`group.${group}`)}</h2>
              <EntityList entities={members} locale={locale} />
            </section>
          );
        })
      }
    </Home>
  );
}
