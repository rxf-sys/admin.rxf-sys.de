import styles from './logo.module.css';

/**
 * The mark: two watch hands crossing to the x of rxf on a dial. The dial is dark in both themes, because the
 * gold has too little contrast on a light ground. `small` is for up to 32 px: no minute marks, wider hands.
 * The name always stands next to it, so it is hidden from assistive technology. favicon.svg repeats `small`.
 */
export function Logo({ size }: { size: 'small' | 'large' }) {
  const small = size === 'small';
  // Half the length and half the width of a hand, along the diagonals.
  const [l, w] = small ? [22, 6] : [24.4, 4];
  return (
    <svg className={small ? styles.small : styles.large} viewBox="-48 -48 96 96" aria-hidden="true">
      <circle className={styles.dial} r="48" />
      {/* One dash per mark; pathLength makes the circle 60 minutes long. */}
      {small ? (
        <circle
          className={styles.hours}
          r="39.5"
          strokeWidth="9"
          pathLength="60"
          strokeDasharray="1 4"
          strokeDashoffset=".5"
        />
      ) : (
        <>
          <circle
            className={styles.minutes}
            r="42.7"
            strokeWidth="2.6"
            pathLength="60"
            strokeDasharray=".18 .82"
            strokeDashoffset=".09"
          />
          <circle
            className={styles.hours}
            r="40.25"
            strokeWidth="7.5"
            pathLength="60"
            strokeDasharray=".42 4.58"
            strokeDashoffset=".21"
          />
        </>
      )}
      <path className={styles.shade} d={`M${-l} ${-l}L${w} ${-w}L${l} ${l}Z`} />
      <path className={styles.gold} d={`M${-l} ${-l}L${-w} ${w}L${l} ${l}Z`} />
      <path className={styles.light} d={`M${l} ${-l}L${-w} ${-w}L${-l} ${l}Z`} />
      <path className={styles.deep} d={`M${l} ${-l}L${w} ${w}L${-l} ${l}Z`} />
    </svg>
  );
}
