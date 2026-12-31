import { type ReactNode, useId } from 'react';
import styles from './choice.module.css';

/** One of a few options that are all in view, for example a filter. `titled` where they do not speak for themselves. */
export function Choice<Value extends string>({
  label,
  titled = false,
  value,
  options,
  onChange,
}: {
  label: string;
  titled?: boolean;
  value: Value;
  options: readonly (readonly [value: Value, label: string])[];
  onChange: (value: Value) => void;
}) {
  const name = useId();
  return (
    <fieldset className={titled ? styles.titled : styles.choice}>
      <legend className={titled ? styles.title : styles.legend}>{label}</legend>
      <div className={styles.group}>
        {options.map(([option, text]) => (
          <label key={option} className={styles.option}>
            <input type="radio" name={name} checked={option === value} onChange={() => onChange(option)} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Pages that belong together, as links with `tabClass`; the open one carries `aria-current`. */
export function Tabs({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav aria-label={label} className={styles.group}>
      {children}
    </nav>
  );
}

export const tabClass = styles.option;
