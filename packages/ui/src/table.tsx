import type { ComponentProps } from 'react';
import styles from './table.module.css';

export function Table(props: Omit<ComponentProps<'table'>, 'className'>) {
  return <table className={styles.table} {...props} />;
}
