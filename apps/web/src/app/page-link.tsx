import type { PageLinkProps, PageParams } from '@rxf/web-sdk';
import { Link } from '@tanstack/react-router';
import { createContext, useContext } from 'react';
import ui from '../ui/ui.module.css';

/** Address of a page, or of the instance itself; every parameter becomes exactly one segment. */
export function pageHref(instanceId: string, page = '', params: PageParams = {}): string {
  if (page === '') return `/p/${instanceId}`;
  const rest = page.split('/').map((part) => {
    if (!part.startsWith('$')) return part;
    const value = params[part.slice(1)];
    if (!value) throw new Error(`page ${page} needs the parameter ${part}`);
    return encodeURIComponent(value);
  });
  return `/p/${instanceId}/${rest.join('/')}`;
}

/** The instance whose pages `PageLink` leads to; the core sets it around widgets and pages. */
export const InstanceId = createContext('');

export function PageLink({ page, params, className = ui.linkish, children }: PageLinkProps) {
  const instanceId = useContext(InstanceId);
  return (
    <Link to={pageHref(instanceId, page, params)} className={className}>
      {children}
    </Link>
  );
}
