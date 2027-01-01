import { describe, expect, it } from 'vitest';
import { decimals, labelSpaces, nearest, readings, timeLabel, timeTicks, valueTicks } from './chart-scale.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIB = 2 ** 20;
const GIB = 2 ** 30;

describe('valueTicks', () => {
  it('goes from zero to the first clean step above the data', () => {
    expect(valueTicks([12, 74])).toEqual([0, 25, 50, 75]);
    expect(valueTicks([101])).toEqual([0, 50, 100, 150]);
    expect(valueTicks([0.07])).toEqual([0, 0.025, 0.05, 0.075]);
  });

  it('ends on the highest value where that is a clean step', () => {
    expect(valueTicks([60])).toEqual([0, 20, 40, 60]);
    expect(valueTicks([0.3])).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('shows at least the part it is told to, and more where the data goes beyond', () => {
    expect(valueTicks([3], { upTo: 100 })).toEqual([0, 50, 100]);
    expect(valueTicks([31], { upTo: 5 })).toEqual([0, 20, 40]);
  });

  it('counts whole things in whole steps', () => {
    expect(valueTicks([1.2], { steps: 'whole' })).toEqual([0, 1, 2]);
    expect(valueTicks([7], { steps: 'whole' })).toEqual([0, 5, 10]);
    expect(valueTicks([7])).toEqual([0, 2.5, 5, 7.5]);
  });

  it('counts bytes in powers of two', () => {
    expect(valueTicks([5.1 * GIB], { steps: 'binary' })).toEqual([0, 2 * GIB, 4 * GIB, 6 * GIB]);
    expect(valueTicks([700 * MIB], { steps: 'binary' })).toEqual([0, 256 * MIB, 512 * MIB, 768 * MIB]);
  });

  it('goes below zero where the data does', () => {
    expect(valueTicks([-5, 8])).toEqual([-5, 0, 5, 10]);
    expect(valueTicks([-3])).toEqual([-3, -2, -1, 0]);
  });

  it('stays close to the data where zero means nothing', () => {
    expect(valueTicks([20.1, 22.4], { fromZero: false })).toEqual([20, 21, 22, 23]);
  });

  it('has a height even if all values are the same', () => {
    expect(valueTicks([0])).toEqual([0, 0.5, 1]);
    expect(valueTicks([0], { steps: 'whole' })).toEqual([0, 1]);
    expect(valueTicks([0], { steps: 'binary' })).toEqual([0, 1]);
    expect(valueTicks([21.3], { fromZero: false })).toEqual([20, 21, 22, 23]);
    // Steps of one would vanish in a number of this size.
    expect(valueTicks([1.301e12], { fromZero: false })).toEqual([1_300_999_998_000, 1.301e12, 1_301_000_002_000]);
  });

  it('reaches up to a limit, unless the data would then lie flat on the ground', () => {
    expect(valueTicks([40], { limit: 90 })).toEqual([0, 50, 100]);
    expect(valueTicks([30], { limit: 90 })).toEqual([0, 50, 100]);
    expect(valueTicks([29], { limit: 90 })).toEqual([0, 10, 20, 30]);
  });

  it('reaches down to a limit, too', () => {
    expect(valueTicks([20, 23], { fromZero: false, limit: 18 })).toEqual([18, 20, 22, 24]);
    expect(valueTicks([20, 23], { fromZero: false, limit: 5 })).toEqual([20, 21, 22, 23]);
  });
});

describe('decimals', () => {
  it('are as many as the finest of the values has', () => {
    expect(decimals([0, 50, 100])).toBe(0);
    expect(decimals([21, 21.25, 21.5])).toBe(2);
    expect(decimals([0, 0.025, 0.05, 0.075])).toBe(3);
    expect(decimals([0, 0.0000002])).toBe(7);
    expect(decimals([0, 1e21])).toBe(0);
  });
});

describe('readings', () => {
  const of = (values: (number | null)[], gapMs?: number) => readings({ from: 100, stepMs: 10, values, gapMs });

  it('reads each value over the whole of its step', () => {
    expect(of([1, 2])).toEqual([
      { at: 100, until: 110, value: 1 },
      { at: 110, until: 120, value: 2 },
    ]);
  });

  it('reads steps without a value as one gap, however many they are', () => {
    expect(of([1, null, null, null, 5, null, 7])).toEqual([
      { at: 100, until: 110, value: 1 },
      { at: 110, until: 140, value: null },
      { at: 140, until: 150, value: 5 },
      { at: 150, until: 160, value: null },
      { at: 160, until: 170, value: 7 },
    ]);
  });

  it('takes no pause between two measurements for a gap', () => {
    const list = of([1, null, null, 4, null, null, null, 8], 30);
    expect(list.map(({ value }) => value)).toEqual([1, 4, null, 8]);
    expect(list[2]).toEqual({ at: 140, until: 170, value: null });
  });

  it('has a gap before the first value and after the last', () => {
    expect(of([null, null, 3, null, null])).toEqual([
      { at: 100, until: 120, value: null },
      { at: 120, until: 130, value: 3 },
      { at: 130, until: 150, value: null },
    ]);
  });

  it('waits for the value of the newest step, which has only begun', () => {
    expect(of([1, 2, null]).map(({ value }) => value)).toEqual([1, 2]);
    expect(of([1, null, null, null], 30).map(({ value }) => value)).toEqual([1]);
    expect(of([1, null, null, null, null], 30).map(({ value }) => value)).toEqual([1, null]);
  });

  it('is one gap where nothing was measured at all', () => {
    expect(of([null])).toEqual([{ at: 100, until: 110, value: null }]);
    expect(of([null, null, null], 500)).toEqual([{ at: 100, until: 130, value: null }]);
  });
});

describe('nearest', () => {
  const list = readings({
    from: 0,
    stepMs: 10,
    values: [1, null, null, null, 5, 6, null, null, null, null],
    gapMs: 40,
  });

  it('is the one that covers the time, and the closer one between two', () => {
    expect(list.map(({ at }) => at)).toEqual([0, 40, 50]);
    expect(nearest(list, 9)).toBe(0);
    expect(nearest(list, 24)).toBe(0);
    expect(nearest(list, 26)).toBe(1);
    expect(nearest(list, 50)).toBe(2);
  });

  it('is the first or the last one outside of the window', () => {
    expect(nearest(list, -500)).toBe(0);
    expect(nearest(list, 500)).toBe(2);
  });
});

describe('timeTicks', () => {
  const berlin = { locale: 'de-DE', timeZone: 'Europe/Berlin' };
  const labels = (from: number, span: number, zone = berlin) => timeTicks(from, from + span, zone).map((t) => t.label);
  /** What a tick says about its time, and when that is. */
  const moments = (from: number, span: number, zone = berlin) =>
    Object.fromEntries(timeTicks(from, from + span, zone).map((t) => [t.label, new Date(t.at).toISOString()]));

  it('marks every third hour of a day, and names the new day', () => {
    const from = Date.UTC(2026, 11, 24, 13, 32);
    expect(labels(from, DAY)).toEqual(['15 Uhr', '18 Uhr', '21 Uhr', 'Fr', '3 Uhr', '6 Uhr', '9 Uhr', '12 Uhr']);
    expect(moments(from, DAY)).toMatchObject({ '15 Uhr': '2026-12-24T14:00:00.000Z', Fr: '2026-12-24T23:00:00.000Z' });
  });

  it('marks the same hours where whole steps make the window a little longer than a day', () => {
    const from = Date.UTC(2026, 11, 24, 13, 55);
    expect(labels(from, DAY + HOUR / 6)).toEqual([
      ...['15 Uhr', '18 Uhr', '21 Uhr', 'Fr', '3 Uhr', '6 Uhr', '9 Uhr', '12 Uhr', '15 Uhr'],
    ]);
  });

  it('can do without every other one where there is little room, but not without the new day', () => {
    const ticks = timeTicks(Date.UTC(2026, 11, 24, 13, 32), Date.UTC(2026, 11, 25, 13, 32), berlin);
    expect(ticks.filter((t) => !t.minor).map((t) => t.label)).toEqual(['18 Uhr', 'Fr', '6 Uhr', '12 Uhr']);
  });

  it('knows the nights in which the clocks change', () => {
    expect(moments(Date.UTC(2026, 9, 24, 16), DAY)).toMatchObject({
      So: '2026-10-24T22:00:00.000Z',
      '3 Uhr': '2026-10-25T02:00:00.000Z',
      '6 Uhr': '2026-10-25T05:00:00.000Z',
    });
    expect(moments(Date.UTC(2027, 2, 27, 16), DAY)).toMatchObject({
      So: '2027-03-27T23:00:00.000Z',
      '3 Uhr': '2027-03-28T01:00:00.000Z',
      '6 Uhr': '2027-03-28T04:00:00.000Z',
    });
  });

  it('marks full hours in zones that are half an hour off, too', () => {
    const india = { locale: 'de-DE', timeZone: 'Asia/Kolkata' };
    expect(moments(Date.UTC(2026, 11, 24, 0, 10), 4 * HOUR, india)).toEqual({
      '6 Uhr': '2026-12-24T00:30:00.000Z',
      '7 Uhr': '2026-12-24T01:30:00.000Z',
      '8 Uhr': '2026-12-24T02:30:00.000Z',
      '9 Uhr': '2026-12-24T03:30:00.000Z',
    });
  });

  it('writes the minutes, too, where a language has no word for the hour', () => {
    const from = Date.UTC(2026, 11, 24, 16, 32);
    expect(labels(from, DAY / 2, { ...berlin, locale: 'en-GB' })).toEqual(['18:00', '21:00', 'Fri', '03:00']);
    expect(labels(from, DAY / 2, { ...berlin, locale: 'en-US' })).toEqual(['6 PM', '9 PM', 'Fri', '3 AM']);
  });

  it('marks the days of a week where they begin', () => {
    const from = Date.UTC(2026, 11, 24, 13, 32);
    expect(labels(from, 7 * DAY)).toEqual(['25.12.', '26.12.', '27.12.', '28.12.', '29.12.', '30.12.', '31.12.']);
    expect(moments(from, 7 * DAY)['25.12.']).toBe('2026-12-24T23:00:00.000Z');
  });

  it('marks the Mondays of a month', () => {
    expect(labels(Date.UTC(2026, 10, 24, 13), 30 * DAY)).toEqual(['30.11.', '07.12.', '14.12.', '21.12.']);
  });

  it('marks every second month of a year, and names the new year', () => {
    const from = Date.UTC(2026, 6, 20, 13);
    expect(labels(from, 365 * DAY)).toEqual(['Sep', 'Nov', '2027', 'Mär', 'Mai', 'Jul']);
    expect(moments(from, 365 * DAY)).toMatchObject({
      2027: '2026-12-31T23:00:00.000Z',
      Jul: '2027-06-30T22:00:00.000Z',
    });
  });

  it('never has more than nine', () => {
    const from = Date.UTC(2026, 0, 31, 23, 55);
    const spans = Array.from({ length: 120 }, (_, i) => Math.round(1.07 ** i * HOUR));
    expect(Math.max(...spans.map((span) => labels(from, span).length))).toBe(9);
  });

  it('takes the zone of the device without another', () => {
    const from = Date.UTC(2026, 11, 24, 13, 32);
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    expect(timeTicks(from, from + DAY, { locale: 'de-DE' })).toEqual(
      timeTicks(from, from + DAY, { locale: 'de-DE', timeZone }),
    );
  });
});

describe('timeLabel', () => {
  const at = Date.UTC(2026, 11, 24, 12, 10);
  const berlin = { locale: 'de-DE', timeZone: 'Europe/Berlin' };
  const say = (stepMs: number, until: number, value: number | null, zone = berlin) =>
    timeLabel(stepMs, zone)({ at, until, value });

  it('names the start of a step within a day', () => {
    expect(say(600_000, at + 600_000, 7)).toBe('Do., 24.12., 13:10');
    expect(say(600_000, at + 600_000, 7, { ...berlin, locale: 'en-GB' })).toBe('Thu 24/12, 13:10');
  });

  it('names both ends of a gap', () => {
    expect(say(600_000, at + 2 * HOUR, null)).toMatch(/^Do., 24.12., 13:10\D+15:10/);
  });

  it('names the days that a longer step is about, though the server cuts them in UTC', () => {
    const midnight = Date.UTC(2026, 11, 24);
    const days = (count: number, timeZone: string) =>
      timeLabel(DAY, { ...berlin, timeZone })({ at: midnight, until: midnight + count * DAY, value: 7 });
    for (const zone of ['Europe/Berlin', 'America/New_York', 'Asia/Kolkata', 'UTC']) {
      expect(days(1, zone), zone).toBe('24.12.2026');
      expect(days(3, zone), zone).toMatch(/^24\.\D+26\.12\.2026$/);
    }
  });
});

describe('labelSpaces', () => {
  it('puts a label where there is more room beside its line', () => {
    expect(labelSpaces([10])).toEqual([{ after: true, room: 90 }]);
    expect(labelSpaces([95])).toEqual([{ after: false, room: 95 }]);
  });

  it('gives no space to two labels, and leaves the narrowest one free', () => {
    expect(labelSpaces([20, 25, 70])).toEqual([
      { after: false, room: 20 },
      { after: true, room: 45 },
      { after: true, room: 30 },
    ]);
  });

  it('needs none without a mark', () => {
    expect(labelSpaces([])).toEqual([]);
  });
});
