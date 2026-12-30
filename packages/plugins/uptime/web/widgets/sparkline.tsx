import type { Locale } from '@rxf/web-sdk';
import { translator } from '../i18n.ts';
import styles from '../uptime.module.css';

const WIDTH = 120;
const HEIGHT = 28;
const PAD = 2;

/**
 * Plain SVG sparkline (dataviz skill: one series, 2 px line, no axes) of values in equal steps, null where
 * nothing was measured. The trend is the point, so the accessible name states the range instead of every value.
 */
export function Sparkline({ values, locale }: { values: readonly (number | null)[]; locale: Locale }) {
  const t = translator(locale);
  const points = values.flatMap((value, step) => (value === null ? [] : [{ step, value }]));
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last || first === last) {
    return (
      <svg
        className={styles.spark}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={t('widget.sparklineEmpty')}
      >
        <line x1={PAD} x2={WIDTH - PAD} y1={HEIGHT / 2} y2={HEIGHT / 2} className={styles.sparkEmpty} />
      </svg>
    );
  }
  const min = Math.min(...points.map((p) => p.value));
  const max = Math.max(...points.map((p) => p.value));
  const range = Math.max(max - min, 1);
  const path = points
    .map((p, i) => {
      const x = PAD + ((p.step - first.step) / (last.step - first.step)) * (WIDTH - 2 * PAD);
      const y = HEIGHT - PAD - ((p.value - min) / range) * (HEIGHT - 2 * PAD);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      className={styles.spark}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={t('widget.sparkline', { min: Math.round(min), max: Math.round(max) })}
    >
      <path d={path} className={styles.sparkLine} />
    </svg>
  );
}
