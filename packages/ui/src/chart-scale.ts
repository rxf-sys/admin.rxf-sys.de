const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 31 * DAY;

export interface ValueScale {
  /** Shows at least the part up to here, e.g. 100 for a percentage. */
  upTo?: number | undefined;
  /** False where zero means nothing, e.g. for temperatures: the scale then stays close to the data. */
  fromZero?: boolean | undefined;
  /** `whole` for things one counts, `binary` for bytes. */
  steps?: 'decimal' | 'whole' | 'binary' | undefined;
  /** A value to compare with. */
  limit?: number | undefined;
}

/**
 * The marks of the value axis in a few even, clean steps; the scale goes from the first to the last one. A limit far
 * away from the data is left out: the data would lie flat on the ground.
 */
export function valueTicks(
  values: readonly number[],
  { upTo, fromZero = true, steps = 'decimal', limit }: ValueScale = {},
): number[] {
  const shown = [...values, ...(fromZero ? [0] : []), ...(upTo === undefined ? [] : [upTo])];
  let low = Math.min(...shown);
  let high = Math.max(...shown);
  if (limit !== undefined) {
    const lowest = Math.min(low, limit);
    const highest = Math.max(high, limit);
    if ((high - low) * 3 >= highest - lowest) [low, high] = [lowest, highest];
  }
  if (low === high) {
    high += 1;
    if (!fromZero) low -= 1;
  }
  // Below a billionth of the values the marks would be the same number.
  const finest = Math.max(-low, high) * 1e-9;
  // The small deduction is for sums like 0.1 + 0.2, which come out a trace too high.
  const wanted = Math.max((high - low) / 3, finest, steps === 'decimal' ? 0 : 1) * (1 - 1e-9);
  const step = steps === 'binary' ? 2 ** Math.ceil(Math.log2(wanted)) : decimalStep(wanted, steps === 'whole');
  const first = Math.floor(low / step + 1e-9);
  const last = Math.ceil(high / step - 1e-9);
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}

function decimalStep(wanted: number, whole: boolean): number {
  const power = 10 ** Math.floor(Math.log10(wanted));
  const steps = [1, 2, 2.5, 5, 10].map((n) => n * power);
  return steps.find((step) => step >= wanted && (!whole || Number.isInteger(step))) as number;
}

/** How many decimals it takes to write the values without rounding one of them. */
export function decimals(values: readonly number[]): number {
  // Very large numbers come with an exponent instead of decimals.
  return Math.max(...values.map((value) => (value.toFixed(9).replace(/0+$/, '').split('.')[1] ?? '').length));
}

/** What can be read off at one place: a value, or over which time there is none. */
export interface Reading {
  at: number;
  until: number;
  value: number | null;
}

export interface History {
  /** Start of the first step. */
  from: number;
  stepMs: number;
  /** One value for each step, null where nothing was measured. */
  values: readonly (number | null)[];
  /** Longer without a value is a gap; less is the time between two measurements. */
  gapMs?: number | undefined;
}

/** The values with the gaps between them. Steps without a value that make no gap are left out. */
export function readings({ from, stepMs, values, gapMs = 0 }: History): Reading[] {
  const list: Reading[] = [];
  const start = (step: number) => from + step * stepMs;
  let next = 0;
  const pause = (end: number, steps: number) => {
    if (steps * stepMs > Math.max(gapMs, stepMs)) list.push({ at: start(next), until: start(end), value: null });
  };
  values.forEach((value, step) => {
    if (value === null) return;
    // Between two values it counts from one to the other, at the start from the edge of the window.
    pause(step, next === 0 ? step : step - next + 1);
    list.push({ at: start(step), until: start(step + 1), value });
    next = step + 1;
  });
  pause(values.length, next === 0 ? Number.POSITIVE_INFINITY : values.length - next);
  return list;
}

/** A share of the width or the height, as SVG and CSS want it. */
export const percent = (share: number): number => Number((share * 100).toFixed(2));

/** Which reading is closest to a time. */
export function nearest(list: readonly Reading[], at: number): number {
  const next = list.findIndex(({ until }) => until > at);
  if (next === -1) return list.length - 1;
  const before = list[next - 1];
  return before && (list[next] as Reading).at - at > at - before.until ? next - 1 : next;
}

export interface Zone {
  locale: string;
  /** Without one, that of the device. */
  timeZone?: string | undefined;
}

export interface TimeTick {
  at: number;
  label: string;
  /** Can be left out where there is little room. */
  minor: boolean;
}

/** What the clocks of a zone show, written as if it were UTC, and back: hours and days are even only there. */
function clock(timeZone: string | undefined) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const shown = (at: number) => {
    const part = Object.fromEntries(parts.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
    const { year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0 } = part;
    return Date.UTC(year, month - 1, day, hour, minute, second);
  };
  const moment = (local: number) => {
    // The offset is that of the moment itself, which can differ from that of the first guess.
    const guess = local - (shown(local) - local);
    return local - (shown(guess) - guess);
  };
  return { shown, moment };
}

/** The marks of the time axis, where hours, days, weeks or months begin. At most nine of them. */
export function timeTicks(from: number, to: number, { locale, timeZone }: Zone): TimeTick[] {
  const { shown, moment } = clock(timeZone);
  const span = to - from;
  // The last 24 hours are a little longer than that, because they begin with a whole step.
  const even = [HOUR, 3 * HOUR, DAY, WEEK].find((size) => span < size * 9);
  const months = [1, 2].find((count) => span < count * MONTH * 9) ?? 12;
  // Counted from 1970, which began on a Thursday; weeks begin on a Monday.
  const nth = even
    ? (n: number) => n * even + (even === WEEK ? 4 * DAY : 0)
    : (n: number) => Date.UTC(1970, n * months);

  const say = (style: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...style, timeZone }).format;
  let label: (at: number, local: number) => string = say({ day: '2-digit', month: '2-digit' });
  // The first hour of a day tells which day it is, the first month of a year which year.
  if (even && even < DAY) {
    const [hour, day] = [say({ hour: 'numeric' }), say({ weekday: 'short' })];
    // "3 Uhr" instead of "03 Uhr", but "03:00" where the language has no word for it and "03" could be anything.
    const time = /\D/.test(hour(from))
      ? (at: number) => hour(at).replace(/^0/, '')
      : say({ hour: '2-digit', minute: '2-digit' });
    label = (at, local) => (local % DAY === 0 ? day(at) : time(at));
  } else if (!even) {
    const [month, year] = [say({ month: 'short' }), say({ year: 'numeric' })];
    label = (at, local) => (new Date(local).getUTCMonth() === 0 ? year(at) : month(at));
  }

  const start = shown(from);
  const end = shown(to);
  const ticks: TimeTick[] = [];
  for (let n = Math.floor(start / (even ?? months * MONTH)) - 1; nth(n) <= end; n++) {
    const local = nth(n);
    const at = moment(local);
    // The clocks skip an hour in spring.
    if (local < start || shown(at) !== local) continue;
    ticks.push({ at, label: label(at, local), minor: n % 2 !== 0 });
  }
  return ticks.length > 6 ? ticks : ticks.map((tick) => ({ ...tick, minor: false }));
}

/** Says when something was read: the start of a short step, the span of a gap, the dates of a long step. */
export function timeLabel(stepMs: number, { locale, timeZone }: Zone): (reading: Reading) => string {
  if (stepMs >= DAY) {
    const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone });
    // The server cuts days in UTC, so elsewhere each one also has some hours of the day before or after it.
    return ({ at, until }) => dates.formatRange(at + DAY / 2, until - DAY / 2);
  }
  const times = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
  return ({ at, until, value }) => (value === null ? times.formatRange(at, until) : times.format(at));
}

/**
 * Where the labels of marks fit, for their places in percent from left to right. Each takes the space on one side
 * of its line, up to the next line; the narrowest space stays free.
 */
export function labelSpaces(places: readonly number[]): { after: boolean; room: number }[] {
  const edges = [0, ...places, 100];
  const spaces = edges.slice(1).map((edge, i) => edge - (edges[i] as number));
  const free = spaces.indexOf(Math.min(...spaces));
  return places.map((_, i) => ({ after: i >= free, room: spaces[i < free ? i : i + 1] as number }));
}
