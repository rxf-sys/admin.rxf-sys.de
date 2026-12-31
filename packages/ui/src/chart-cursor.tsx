import {
  createContext,
  type Dispatch,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
  use,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import styles from './chart.module.css';
import { nearest, percent, type Reading } from './chart-scale.ts';
import { Stack } from './section.tsx';

/** Everything one can read at one place of a chart. */
export interface Words {
  text: string;
  time: string;
  events: readonly string[];
}

/** Where one reads right now, and in which chart. */
interface Place {
  at: number;
  chart: string;
}

const SharedPlace = createContext<[Place | null, Dispatch<SetStateAction<Place | null>>] | null>(null);

/** Charts of the same time, one below the other: where one reads in one of them, the line shows in all. */
export function Charts({ children }: { children: ReactNode }) {
  const place = useState<Place | null>(null);
  return (
    <SharedPlace value={place}>
      <Stack>{children}</Stack>
    </SharedPlace>
  );
}

interface CursorProps {
  name: string;
  describedBy: string | undefined;
  from: number;
  until: number;
  list: readonly Reading[];
  say: (index: number) => Words;
  children: ReactNode;
}

/**
 * The plot as a slider over everything there is to read. The browser moves it with the keys and says the value;
 * a pointer finds the closest reading by itself, because they are not equally wide.
 */
export function Cursor({ name, describedBy, from, until, list, say, children }: CursorProps) {
  const own = useState<Place | null>(null);
  const [anywhere, setPlace] = use(SharedPlace) ?? own;
  /** Where the keys are. They go on from there, even if it was not shown for a while. */
  const [reached, setReached] = useState<number | null>(null);
  const chart = useId();
  const plot = useRef<HTMLLabelElement>(null);
  const reading = anywhere?.chart === chart;
  // While another chart waits for its data, it can have a different window.
  const place = anywhere && (reading || (anywhere.at >= from && anywhere.at <= until)) ? anywhere : null;
  const index = nearest(list, place?.at ?? reached ?? until);
  const { at, until: end, value } = list[index] as Reading;
  const { text, time, events } = say(index);
  const middle = (at + end) / 2;

  const read = (next: number) => {
    const entry = list[next] as Reading;
    const there = (entry.at + entry.until) / 2;
    setReached(there);
    setPlace({ at: there, chart });
  };
  // Another chart may have taken over meanwhile.
  const stop = useCallback(() => setPlace((now) => (now?.chart === chart ? null : now)), [chart, setPlace]);
  useEffect(() => stop, [stop]);
  const follow = ({ currentTarget, clientX }: PointerEvent<HTMLElement>) => {
    const { left, width } = currentTarget.getBoundingClientRect();
    // Exactly there, and not in the middle of what is there: that can be a gap of hours, where others have values.
    const pointed = from + ((clientX - left) / width) * (until - from);
    setPlace({ at: Math.min(Math.max(pointed, from), until), chart });
  };
  /** A click gives the slider the focus, too, but then it is the pointer that reads. */
  const withKeys = () => Boolean(plot.current?.querySelector(':focus-visible'));

  // What covers something has to go: with Escape, wherever the focus is (WCAG 1.4.13), or with a touch beside it.
  useEffect(() => {
    if (!reading) return;
    const onKey = ({ key }: KeyboardEvent) => {
      if (key === 'Escape') stop();
    };
    const onPress = ({ target }: Event) => {
      if (!plot.current?.contains(target as Node)) stop();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
    };
  }, [reading, stop]);

  const left = (moment: number) => percent((moment - from) / (until - from));
  return (
    <label
      ref={plot}
      className={styles.plot}
      onPointerDown={follow}
      onPointerMove={follow}
      onPointerCancel={stop}
      onPointerLeave={({ pointerType }) => {
        // A lifted finger has left, too, but what it has found should stay to be read.
        if (pointerType === 'mouse' && !withKeys()) stop();
      }}
      // Otherwise a second click takes the focus away for a moment, and the value with it.
      onMouseDown={(event) => event.preventDefault()}
    >
      {place && value === null ? (
        <span className={styles.hole} style={{ left: `${left(at)}%`, width: `${left(from + end - at)}%` }} />
      ) : null}
      {children}
      {place && value !== null ? <span className={styles.cross} style={{ left: `${left(middle)}%` }} /> : null}
      {reading ? (
        <span
          className={styles.beside}
          style={{
            gridTemplateColumns:
              left(middle) > 50
                ? `1fr auto minmax(0, ${left(from + until - middle)}%)`
                : `minmax(0, ${left(middle)}%) auto 1fr`,
          }}
          aria-hidden="true"
        >
          <span className={styles.tip}>
            <strong>{text}</strong>
            <span>{time}</span>
            {events.map((event) => (
              <span key={event}>{event}</span>
            ))}
          </span>
        </span>
      ) : null}
      <input
        type="range"
        min={0}
        max={list.length - 1}
        value={index}
        aria-label={name}
        aria-valuetext={[text, time, ...events].join(', ')}
        aria-describedby={describedBy}
        onChange={({ currentTarget }) => read(currentTarget.valueAsNumber)}
        onFocus={() => {
          if (withKeys()) read(index);
        }}
        onBlur={() => {
          setReached(null);
          stop();
        }}
      />
    </label>
  );
}
