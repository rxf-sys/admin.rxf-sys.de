import type { ReactNode } from 'react';
import styles from './list.module.css';
import { Status, type StatusColor } from './status.tsx';

/** For a link inside a text. */
export const linkClass = styles.link ?? '';
/** For a link as the `title` of a row. */
export const titleLink = `${linkClass} ${styles.title}`;

/** With `columns`, short rows sit next to each other where there is room. */
export function List({ columns, children }: { columns?: boolean; children: ReactNode }) {
  return <ul className={`${styles.list} ${columns ? styles.columns : ''}`}>{children}</ul>;
}

/** A line of facts in small print. */
export function Detail({ children }: { children: ReactNode }) {
  return <span className={styles.detail}>{children}</span>;
}

/** A short value at the end of a row. */
export function Value({ children }: { children: ReactNode }) {
  return <span className={styles.value}>{children}</span>;
}

type Line = string | null | undefined | false;

interface RowProps {
  /** The colour of the dot in front of the state. */
  status?: StatusColor | undefined;
  /** The state in words. */
  state?: string;
  /** A name, or a link with `titleLink` as its class. */
  title?: ReactNode;
  /** One or more lines below the title; empty ones are left out. */
  sub?: Line | readonly Line[];
  children?: ReactNode;
}

const isText = (line: Line): line is string => typeof line === 'string' && line !== '';

function Lines({ title, sub }: Pick<RowProps, 'title' | 'sub'>) {
  const lines = new Set([sub].flat().filter(isText));
  return (
    <>
      {typeof title === 'string' ? <span className={styles.title}>{title}</span> : title}
      {[...lines].map((line) => (
        <Detail key={line}>{line}</Detail>
      ))}
    </>
  );
}

/**
 * One object: its state, its name and what else there is to say. The children are further cells: `Meters`, a
 * `Value`, or `Actions`, which take a line of their own. With a status but no state in words the row is short, on
 * a phone, too: only the dot shows, and the value has to say what it means.
 */
export function Row({ status, state, title, sub, children }: RowProps) {
  const shape = state ? '' : status ? styles.short : styles.plain;
  return (
    <li className={`${styles.row} ${shape}`}>
      {state || status ? <Status status={status}>{state}</Status> : null}
      <span className={styles.text}>
        <Lines title={title} sub={sub} />
      </span>
      {children}
    </li>
  );
}

/** A row for texts of any length, such as the messages of a server: they wrap. The children come below them. */
export function Entry({ status, state, title, sub, children }: RowProps) {
  return (
    <li className={styles.entry}>
      <Status status={status}>{state}</Status>
      <span className={styles.text}>
        <Lines title={title} sub={sub} />
        {children}
      </span>
    </li>
  );
}
