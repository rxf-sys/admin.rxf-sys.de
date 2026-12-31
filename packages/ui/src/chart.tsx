import { useId, useState } from 'react';
import styles from './chart.module.css';
import { Cursor, type Entry } from './chart-cursor.tsx';
import {
  decimals,
  type History,
  labelSpaces,
  nearest,
  percent,
  type Reading,
  readings,
  timeLabel,
  timeTicks,
  type ValueScale,
  valueTicks,
  type Zone,
} from './chart-scale.ts';
import { Section } from './section.tsx';
import { Table } from './table.tsx';

export { Charts } from './chart-cursor.tsx';

export interface ChartMark {
  at: number;
  label: string;
}

export interface ChartTexts {
  /** On the button that switches to the table, and back. */
  table: string;
  chart: string;
  /** Above the columns of the table. */
  time: string;
  event: string;
  /** Where nothing was measured. */
  none: string;
}

export interface ChartProps extends History, Zone {
  /** What was measured. */
  name: string;
  /** A value with its unit. The marks of the scale need a fixed number of decimals; everything else says none. */
  format: (value: number, decimals?: number) => string;
  /** The newest value stands beside the name; the last step of the line is an average. */
  now?: number | null | undefined;
  scale?: Omit<ValueScale, 'limit'> | undefined;
  /** A value to compare with, and what it means. */
  limit?: { value: number; label: string } | undefined;
  /** What happened meanwhile, in the order of time. */
  marks?: readonly ChartMark[] | undefined;
  texts: ChartTexts;
}

/** How one measured value went over time (docs/design/README.md): as a line, or as a table of the same content. */
export function Chart({ name, format, now, scale, limit, marks = [], texts, ...data }: ChartProps) {
  const [asTable, setAsTable] = useState(false);
  const { from } = data;
  const until = from + data.values.length * data.stepMs;
  const list = readings(data);
  const inside = marks.filter(({ at }) => at >= from && at <= until);
  const placeOf = inside.map(({ at }) => nearest(list, at));
  const timeOf = timeLabel(data.stepMs, data);
  const entries = list.map((reading, index): Entry => {
    const events = inside.filter((_, i) => placeOf[i] === index);
    return {
      ...reading,
      text: reading.value === null ? texts.none : format(reading.value),
      time: timeOf(reading),
      events: counted(events.map(({ label }) => label)),
    };
  });
  const measured = list.some(({ value }) => value !== null);
  const other = asTable ? texts.chart : texts.table;
  const action = (
    <span className={styles.head}>
      {measured ? (
        <button
          type="button"
          className={styles.toggle}
          aria-label={`${other}: ${name}`}
          onClick={() => setAsTable(!asTable)}
        >
          {other}
        </button>
      ) : null}
      {typeof now === 'number' ? <span className={styles.now}>{format(now)}</span> : null}
    </span>
  );
  return (
    <Section title={name} action={action}>
      {!measured ? (
        <p className={styles.none}>{texts.none}</p>
      ) : asTable ? (
        <Rows name={name} entries={entries} limit={limit?.label} texts={texts} />
      ) : (
        <Plot
          name={name}
          from={from}
          until={until}
          zone={data}
          entries={entries}
          format={format}
          scale={scale}
          limit={limit}
          marks={inside}
        />
      )}
    </Section>
  );
}

/** What happened more than once in the same step stands there once, with a number. */
function counted(labels: readonly string[]): string[] {
  return [...new Set(labels)].map((label) => {
    const times = labels.filter((other) => other === label).length;
    return times > 1 ? `${times} × ${label}` : label;
  });
}

interface RowsProps {
  name: string;
  entries: readonly Entry[];
  limit: string | undefined;
  texts: ChartTexts;
}

function Rows({ name, entries, limit, texts }: RowsProps) {
  const eventful = entries.some(({ events }) => events.length > 0);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable area has to be reachable by keyboard
    <section className={styles.rows} aria-label={name} tabIndex={0}>
      <Table>
        {limit ? <caption>{limit}</caption> : null}
        <thead>
          <tr>
            <th scope="col">{texts.time}</th>
            <th scope="col">{name}</th>
            {eventful ? <th scope="col">{texts.event}</th> : null}
          </tr>
        </thead>
        <tbody>
          {entries.toReversed().map(({ at, time, text, events }) => (
            <tr key={at}>
              <th scope="row">{time}</th>
              <td>{text}</td>
              {eventful ? <td>{events.join(', ')}</td> : null}
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}

interface PlotProps extends Pick<ChartProps, 'name' | 'format' | 'scale' | 'limit'> {
  from: number;
  until: number;
  zone: Zone;
  entries: readonly Entry[];
  marks: readonly ChartMark[];
}

/** Everything has its place in percent, so the chart fits any width without being measured. */
function Plot({ name, from, until, zone, entries, format, scale, limit, marks }: PlotProps) {
  const limitId = useId();
  const values = entries.flatMap(({ value }) => value ?? []);
  const ticks = valueTicks(values, { ...scale, limit: limit?.value });
  const low = ticks[0] as number;
  const high = ticks.at(-1) as number;
  const digits = decimals(ticks);
  const ground = low <= 0 && high >= 0 ? 0 : low;
  const x = (at: number) => percent((at - from) / (until - from));
  const y = (value: number) => percent((high - value) / (high - low));

  const spaces = labelSpaces(marks.map(({ at }) => x(at)));
  const limitAt = limit ? y(limit.value) : 0;
  const lines = linesOf(entries).map((line) => line.map(([at, value]) => [x(at), y(value)] as const));
  const last = entries.at(-1)?.value === null ? undefined : lines.at(-1)?.at(-1);
  return (
    <div className={styles.frame}>
      {marks.length > 0 ? (
        <div className={styles.labels} aria-hidden="true">
          {marks.map(({ at, label }, index) => {
            const { after, room } = spaces[index] as (typeof spaces)[number];
            const side = after ? { left: `${x(at)}%` } : { right: `${x(from + until - at)}%` };
            return (
              <span
                key={`${at} ${label}`}
                className={after ? styles.after : styles.before}
                style={{ ...side, width: `${room}%` }}
              >
                <span>{label}</span>
              </span>
            );
          })}
        </div>
      ) : null}
      <div className={styles.values} aria-hidden="true">
        {ticks.toReversed().map((tick) => (
          <span key={tick}>{format(tick, digits)}</span>
        ))}
      </div>
      <Cursor name={name} describedBy={limit ? limitId : undefined} from={from} until={until} entries={entries}>
        <svg className={styles.drawing} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {ticks.map((tick) => (
            <line
              key={tick}
              className={tick === ground ? styles.axis : styles.grid}
              x2="100"
              y1={y(tick)}
              y2={y(tick)}
            />
          ))}
          {marks.map(({ at, label }) => (
            <line key={`${at} ${label}`} className={styles.mark} x1={x(at)} x2={x(at)} y1="-8" y2="100" />
          ))}
          {scale?.fromZero === false ? null : (
            <path className={styles.area} d={lines.map((line) => areaOf(line, y(ground))).join('')} />
          )}
          {limit && limitAt >= 0 && limitAt <= 100 ? (
            <line className={styles.limit} x2="100" y1={limitAt} y2={limitAt} />
          ) : null}
          <path className={styles.line} d={lines.map((line) => `M${along(line)}`).join('')} />
          {last ? (
            <>
              <path className={styles.ring} d={`M${last.join(' ')}h0`} />
              <path className={styles.dot} d={`M${last.join(' ')}h0`} />
            </>
          ) : null}
        </svg>
        {limit ? (
          <span
            id={limitId}
            className={`${styles.limitLabel} ${limitAt < 15 ? styles.below : ''}`}
            style={{ top: `${Math.min(Math.max(limitAt, 0), 100)}%` }}
          >
            {limitAt < 0 ? '↑ ' : limitAt > 100 ? '↓ ' : ''}
            {limit.label}
          </span>
        ) : null}
      </Cursor>
      <div className={styles.times} aria-hidden="true">
        {timeTicks(from, until, zone).map(({ at, label, minor }) => (
          <span key={at} className={minor ? styles.minor : undefined} style={{ left: `${x(at)}%` }}>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

type Point = readonly [x: number, y: number];

/** The pieces of the line between the gaps, through the middle of each step. */
function linesOf(list: readonly Reading[]): Point[][] {
  const pieces: Reading[][] = [[]];
  for (const reading of list) {
    if (reading.value === null) pieces.push([]);
    else pieces.at(-1)?.push(reading);
  }
  return pieces
    .filter((piece) => piece.length > 0)
    .map((piece) =>
      // A value on its own is as long as its step, or there would be nothing to see.
      piece.length === 1
        ? piece.flatMap(({ at, until, value }) => [
            [at, value as number],
            [until, value as number],
          ])
        : piece.map(({ at, until, value }) => [(at + until) / 2, value as number]),
    );
}

const along = (line: readonly Point[]) => line.map((point) => point.join(' ')).join('L');

const areaOf = (line: readonly Point[], ground: number) =>
  `M${line[0]?.[0]} ${ground}L${along(line)}L${line.at(-1)?.[0]} ${ground}Z`;
