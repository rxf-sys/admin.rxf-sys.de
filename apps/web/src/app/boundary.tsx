import { useQuery } from '@tanstack/react-query';
import { Component, type ReactNode, useEffect } from 'react';
import { t } from '../i18n.ts';
import { hasNewVersion, reloadOnce } from '../new-version.ts';
import ui from '../ui/ui.module.css';

interface LoadErrorProps {
  message: string;
  /** It would have filled the page, so nothing typed gets lost, and a new version may load by itself. */
  page?: boolean;
}

/** Stands in for a part that failed. In a tab from before a deploy the way out is the new version. */
export function LoadError({ message, page = false }: LoadErrorProps) {
  const newVersion = useQuery({ queryKey: ['new-version'], queryFn: hasNewVersion, retry: false });
  const outdated = newVersion.data === true;
  useEffect(() => {
    if (page && outdated) reloadOnce();
  }, [page, outdated]);
  if (newVersion.isPending) return <p className={ui.muted}>{t('app.loading')}</p>;
  if (!outdated) return <p className={ui.muted}>{message}</p>;
  return (
    <div className={ui.notice}>
      <p>{t('app.newVersion')}</p>
      <button type="button" className={`${ui.btn} ${ui.outline} ${ui.small}`} onClick={() => window.location.reload()}>
        {t('app.reload')}
      </button>
    </div>
  );
}

/** Keeps a part that fails, or whose code is missing, from taking the app down. */
export class PartBoundary extends Component<LoadErrorProps & { children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    const { children, ...error } = this.props;
    return this.state.failed ? <LoadError {...error} /> : children;
  }
}
