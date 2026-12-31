import { Tabs, tabClass } from '@rxf/ui';
import { Link, Outlet } from '@tanstack/react-router';
import { useIsAdmin } from '../session.ts';
import styles from './app.module.css';

/** A page in parts with an address each. Others than admins may open only one of them, so they see no tabs. */
export function TabbedPage({
  title,
  tabs,
}: {
  title: string;
  tabs: readonly (readonly [path: string, title: string])[];
}) {
  const isAdmin = useIsAdmin();
  return (
    <>
      <div className={styles.pageHead}>
        <h1>{title}</h1>
        {isAdmin ? (
          <Tabs label={title}>
            {tabs.map(([path, name]) => (
              <Link key={path} to={path} className={tabClass} activeOptions={{ exact: true }}>
                {name}
              </Link>
            ))}
          </Tabs>
        ) : null}
      </div>
      <Outlet />
    </>
  );
}
