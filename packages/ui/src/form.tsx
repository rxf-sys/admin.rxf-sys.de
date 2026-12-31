import { type ComponentProps, type ReactNode, useId } from 'react';
import styles from './form.module.css';

export function Form({ children }: { children: ReactNode }) {
  return <div className={styles.form}>{children}</div>;
}

/** Fields side by side where there is room for them. */
export function FieldGrid({ children }: { children: ReactNode }) {
  return <div className={styles.grid}>{children}</div>;
}

/** Fields that belong together, under one name. */
export function FieldSet({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.label}>{legend}</legend>
      {children}
    </fieldset>
  );
}

/** What to do elsewhere before the form can be filled in. */
export function Steps({ children }: { children: ReactNode }) {
  return <ol className={styles.steps}>{children}</ol>;
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Stays when there is an error, because it says what belongs here. */
  hint?: string | undefined;
  error?: string | undefined;
}

/** Label, control, hint and error, wired so that screen readers announce them together. */
function Field({
  label,
  hint,
  error,
  control,
}: Pick<FieldProps, 'label' | 'hint' | 'error'> & {
  control: (wiring: Pick<ComponentProps<'input'>, 'id' | 'aria-invalid' | 'aria-describedby'>) => ReactNode;
}) {
  const id = useId();
  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      {control({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': described || undefined })}
      {hint ? (
        <span id={`${id}-hint`} className={styles.hint}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-error`} className={styles.error}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

type Rest<Tag extends 'input' | 'textarea'> = Omit<ComponentProps<Tag>, keyof FieldProps | 'id' | 'className'>;

export function TextField({ label, value, onChange, hint, error, ...input }: FieldProps & Rest<'input'>) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      control={(wiring) => (
        <input
          {...input}
          {...wiring}
          className={styles.input}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    />
  );
}

/** For lists, one entry per line, and for certificates. */
export function TextArea({ label, value, onChange, hint, error, ...area }: FieldProps & Rest<'textarea'>) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      control={(wiring) => (
        <textarea
          spellCheck={false}
          {...area}
          {...wiring}
          className={`${styles.input} ${styles.textarea}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    />
  );
}

export function SelectField<Value extends string>({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string;
  value: Value;
  options: readonly (readonly [value: Value, label: string])[];
  onChange: (value: Value) => void;
  hint?: string | undefined;
}) {
  return (
    <Field
      label={label}
      hint={hint}
      control={(wiring) => (
        <select
          {...wiring}
          className={styles.input}
          value={value}
          onChange={(event) => onChange(event.target.value as Value)}
        >
          {options.map(([option, text]) => (
            <option key={option} value={option}>
              {text}
            </option>
          ))}
        </select>
      )}
    />
  );
}

export function Checkbox({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label className={styles.checkbox}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={styles.checkboxText}>
        <span id={`${id}-label`}>{label}</span>
        {hint ? (
          <span id={`${id}-hint`} className={styles.hint}>
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}
