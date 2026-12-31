import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import styles from './chart.module.css';
import { Chart, type ChartProps, Charts } from './chart.tsx';

const MINUTE = 60_000;
/** Thursday, 13:00 in Berlin. */
const FROM = Date.UTC(2026, 11, 24, 12);
const DAY = 'Do., 24.12.';

const props: ChartProps = {
  name: 'CPU',
  from: FROM,
  stepMs: 10 * MINUTE,
  values: [10, 20, null, 40],
  format: (value) => `${value} %`,
  scale: { upTo: 100 },
  locale: 'de-DE',
  timeZone: 'Europe/Berlin',
  texts: { table: 'Als Tabelle', chart: 'Als Diagramm', time: 'Zeit', event: 'Ereignis', none: 'keine Daten' },
};

const draw = (more: Partial<ChartProps> = {}) => render(<Chart {...props} {...more} />).container;
const part = (root: Element, name: string) => root.querySelector(`.${styles[name]}`);
const path = (root: Element, name: string) => part(root, name)?.getAttribute('d');
const slider = (name = 'CPU') => screen.getByRole<HTMLInputElement>('slider', { name });
const spoken = (name?: string) => slider(name).getAttribute('aria-valuetext');

/** What a browser does when one presses an arrow key, to the left below zero; jsdom leaves that out. */
function press(times: number, name?: string) {
  if (times < 0) slider(name).stepDown(-times);
  else slider(name).stepUp(times);
  fireEvent.input(slider(name));
}

/** Points at a place of the plot, which is 400 px wide, so 100 px for each of the four steps. */
function pointAt(
  x: number,
  { name, type = 'pointerMove' }: { name?: string; type?: 'pointerMove' | 'pointerDown' } = {},
) {
  const plot = slider(name).closest('label') as HTMLElement;
  vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue({ left: 50, width: 400 } as DOMRect);
  fireEvent[type](plot, { clientX: 50 + x, pointerType: 'mouse' });
  return plot;
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('the drawing', () => {
  it('is a line through the middle of each step, interrupted where nothing was measured', () => {
    expect(path(draw(), 'line')).toBe('M12.5 90L37.5 80M75 60L100 60');
  });

  it('is filled down to zero, piece by piece', () => {
    expect(path(draw(), 'area')).toBe('M12.5 100L12.5 90L37.5 80L37.5 100ZM75 100L75 60L100 60L100 100Z');
  });

  it('is not filled where zero means nothing', () => {
    const root = draw({ values: [20, 21, 22, 23], scale: { fromZero: false } });
    expect(path(root, 'line')).toBe('M12.5 100L37.5 66.67L62.5 33.33L87.5 0');
    expect(part(root, 'area')).toBeNull();
    expect(part(root, 'axis')?.getAttribute('y1')).toBe('100');
  });

  it('is filled up to zero below it', () => {
    const root = draw({ values: [-10, -20], scale: {} });
    expect(path(root, 'area')).toBe('M25 0L25 50L75 100L75 0Z');
    expect(part(root, 'axis')?.getAttribute('y1')).toBe('0');
  });

  it('takes zero for a value like any other', () => {
    draw({ values: [0, 0] });
    expect(spoken()).toBe(`0 %, ${DAY}, 13:10`);
  });

  it('connects measurements that are further apart than a step', () => {
    expect(path(draw({ gapMs: 20 * MINUTE }), 'line')).toBe('M12.5 90L37.5 80L87.5 60');
  });

  it('ends in a dot, but not where nothing is measured any more', () => {
    expect(path(draw({ values: [10, 20, 30] }), 'dot')).toBe('M83.33 70h0');
    cleanup();
    expect(part(draw({ values: [10, 20, null, null] }), 'dot')).toBeNull();
  });

  it('has clean values at the side, highest first, and the times below', () => {
    const root = draw({ values: Array.from({ length: 24 }, () => 5) });
    expect([...(part(root, 'values')?.children ?? [])].map((tick) => tick.textContent)).toEqual([
      '100 %',
      '50 %',
      '0 %',
    ]);
    expect(part(root, 'times')?.textContent).toBe('13 Uhr14 Uhr15 Uhr16 Uhr17 Uhr');
    expect(screen.getByText('14 Uhr').style.left).toBe('25%');
  });

  it('has as many decimals at the side as the marks need, so that none is rounded', () => {
    const format = (value: number, decimals = 0) => `${value.toFixed(decimals)} °C`;
    const root = draw({ values: [21.1, 21.8], scale: { fromZero: false }, format, now: 21.8 });
    const marks = [...(part(root, 'values')?.children ?? [])].map(({ textContent }) => textContent);
    expect(marks).toEqual(['22.00 °C', '21.75 °C', '21.50 °C', '21.25 °C', '21.00 °C']);
    expect(part(root, 'now')?.textContent).toBe('22 °C');
  });

  it('writes only what one sees, however much was measured', () => {
    const format = vi.fn((value: number) => `${value} %`);
    draw({ values: Array.from({ length: 300 }, (_, i) => i % 50), format, now: 3 });
    // Three marks of the scale, the newest value beside the name, and what the slider says.
    expect(format).toHaveBeenCalledTimes(5);
  });

  it('marks the times that can go where there is little room', () => {
    const root = draw({ values: Array.from({ length: 144 }, () => 5) });
    const minor = [...root.querySelectorAll(`.${styles.minor}`)].map((tick) => tick.textContent);
    expect(minor).toEqual(['15 Uhr', '21 Uhr', '3 Uhr', '9 Uhr']);
  });

  it('says so where nothing was measured at all', () => {
    draw({ values: [null, null] });
    expect(screen.getByText('keine Daten')).toBeDefined();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('its name and value', () => {
  it('stand above it', () => {
    draw({ now: 41 });
    expect(screen.getByRole('heading', { name: 'CPU' })).toBeDefined();
    expect(screen.getByText('41 %')).toBeDefined();
  });

  it('leaves out a value it does not know', () => {
    expect(part(draw(), 'now')).toBeNull();
    cleanup();
    expect(part(draw({ now: null }), 'now')).toBeNull();
    cleanup();
    expect(part(draw({ now: 0 }), 'now')?.textContent).toBe('0 %');
  });
});

describe('reading it with the keys', () => {
  it('starts at the newest value, which is also the last one', () => {
    draw();
    expect(spoken()).toBe(`40 %, ${DAY}, 13:30`);
    expect(slider().max).toBe('3');
  });

  it('goes from one reading to the next, and a gap is one', () => {
    draw();
    press(-1);
    expect(spoken()).toBe(`keine Daten, ${DAY}, 13:20–13:30 Uhr`);
    press(-1);
    expect(spoken()).toBe(`20 %, ${DAY}, 13:10`);
    press(-5);
    expect(spoken()).toBe(`10 %, ${DAY}, 13:00`);
    press(1);
    expect(spoken()).toBe(`20 %, ${DAY}, 13:10`);
  });

  it('shows what it reads, from the moment it has the focus until it loses it', () => {
    const root = draw();
    expect(part(root, 'tip')).toBeNull();
    act(() => slider().focus());
    expect(part(root, 'tip')?.textContent).toBe(`40 %${DAY}, 13:30`);
    press(-3);
    expect(part(root, 'tip')?.textContent).toBe(`10 %${DAY}, 13:00`);
    act(() => slider().blur());
    expect(part(root, 'tip')).toBeNull();
    expect(part(root, 'cross')).toBeNull();
  });

  it('goes on where it was after Escape, and starts anew the next time', () => {
    const root = draw();
    act(() => slider().focus());
    press(-2);
    fireEvent.keyDown(slider(), { key: 'Escape' });
    expect(part(root, 'tip')).toBeNull();
    press(-1);
    expect(part(root, 'tip')?.textContent).toBe(`10 %${DAY}, 13:00`);
    act(() => slider().blur());
    act(() => slider().focus());
    expect(part(root, 'tip')?.textContent).toBe(`40 %${DAY}, 13:30`);
  });

  it('stays at its time when newer values arrive', () => {
    const { rerender } = render(<Chart {...props} />);
    press(-2);
    expect(spoken()).toBe(`20 %, ${DAY}, 13:10`);
    rerender(<Chart {...props} from={FROM + 10 * MINUTE} values={[20, null, 40, 50]} />);
    expect(spoken()).toBe(`20 %, ${DAY}, 13:10`);
  });

  it('stays at the edge when the window moves on past its time', () => {
    const { container, rerender } = render(<Chart {...props} />);
    press(-3);
    rerender(<Chart {...props} from={FROM + 10 * MINUTE} values={[20, null, 40, 50]} />);
    expect(part(container, 'tip')?.textContent).toBe(`20 %${DAY}, 13:10`);
    expect((part(container, 'cross') as HTMLElement).style.left).toBe('12.5%');
  });
});

describe('reading it with the pointer', () => {
  it('shows a line and the value at the nearest time', () => {
    const root = draw();
    // Close to the next step, so that every pixel counts.
    pointAt(190);
    expect(part(root, 'tip')?.textContent).toBe(`20 %${DAY}, 13:10`);
    expect((part(root, 'cross') as HTMLElement).style.left).toBe('37.5%');
    expect(spoken()).toBe(`20 %, ${DAY}, 13:10`);
  });

  it('shows how wide a gap is', () => {
    const root = draw();
    pointAt(230);
    expect(part(root, 'tip')?.textContent).toBe(`keine Daten${DAY}, 13:20–13:30 Uhr`);
    expect((part(root, 'hole') as HTMLElement).style.cssText).toBe('left: 50%; width: 25%;');
    expect(part(root, 'cross')).toBeNull();
  });

  it('keeps the value on the side where there is more room, and within the chart', () => {
    const root = draw();
    const columns = () => (part(root, 'beside') as HTMLElement).style.gridTemplateColumns;
    pointAt(130);
    expect(columns()).toBe('minmax(0px, 37.5%) auto 1fr');
    pointAt(390);
    expect(columns()).toBe('1fr auto minmax(0px, 12.5%)');
  });

  it('ends when the mouse leaves', () => {
    const root = draw();
    fireEvent.pointerLeave(pointAt(130), { pointerType: 'mouse' });
    expect(part(root, 'tip')).toBeNull();
    expect(spoken()).toBe(`40 %, ${DAY}, 13:30`);
  });

  it('goes on with the keys where the mouse leaves, if one has begun with them', () => {
    const root = draw();
    act(() => slider().focus());
    fireEvent.pointerLeave(pointAt(130), { pointerType: 'mouse' });
    expect(part(root, 'tip')?.textContent).toBe(`20 %${DAY}, 13:10`);
  });

  it('does not begin or go on because a click has given it the focus', () => {
    const root = draw();
    // Browsers do not show the focus a click gives. This one shows every focus.
    vi.spyOn(slider().closest('label') as HTMLElement, 'querySelector').mockReturnValue(null);
    act(() => slider().focus());
    expect(part(root, 'tip')).toBeNull();
    fireEvent.pointerLeave(pointAt(130), { pointerType: 'mouse' });
    expect(part(root, 'tip')).toBeNull();
  });

  it('keeps the focus where it is when pressed, or a second click would end it', () => {
    draw();
    expect(fireEvent.mouseDown(pointAt(130))).toBe(false);
  });

  it('stays after a touch, until something else is touched', () => {
    const root = draw();
    const plot = pointAt(130, { type: 'pointerDown' });
    fireEvent.pointerUp(plot, { pointerType: 'touch' });
    fireEvent.pointerLeave(plot, { pointerType: 'touch' });
    expect(part(root, 'tip')).not.toBeNull();
    pointAt(30, { type: 'pointerDown' });
    expect(part(root, 'tip')?.textContent).toBe(`10 %${DAY}, 13:00`);
    fireEvent.pointerDown(document.body);
    expect(part(root, 'tip')).toBeNull();
  });

  it('ends when the finger scrolls the page', () => {
    const root = draw();
    fireEvent.pointerCancel(pointAt(130, { type: 'pointerDown' }));
    expect(part(root, 'tip')).toBeNull();
  });

  it('ends with Escape, wherever the focus is', () => {
    const root = draw();
    pointAt(130);
    fireEvent.keyDown(document.body, { key: 'a' });
    expect(part(root, 'tip')).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(part(root, 'tip')).toBeNull();
  });
});

describe('several charts of the same time', () => {
  it('show the line together, and the value only where one reads', () => {
    render(
      <Charts>
        <Chart {...props} />
        <Chart {...props} name="RAM" values={[60, 61, 62, 63]} />
      </Charts>,
    );
    const [cpu, ram] = [slider(), slider('RAM')].map((input) => input.closest('label') as HTMLElement);
    pointAt(130);
    expect(part(cpu as HTMLElement, 'tip')).not.toBeNull();
    expect(part(ram as HTMLElement, 'tip')).toBeNull();
    expect((part(ram as HTMLElement, 'cross') as HTMLElement).style.left).toBe('37.5%');
    expect(spoken('RAM')).toBe(`61 %, ${DAY}, 13:10`);
    fireEvent.pointerLeave(cpu as HTMLElement, { pointerType: 'mouse' });
    expect(part(ram as HTMLElement, 'cross')).toBeNull();
  });

  it('show one value at a time, where one has read last', () => {
    const { container } = render(
      <Charts>
        <Chart {...props} />
        <Chart {...props} name="RAM" values={[60, 61, 62, 63]} />
      </Charts>,
    );
    const tips = () => [...container.querySelectorAll(`.${styles.tip} strong`)].map((value) => value.textContent);
    act(() => slider().focus());
    pointAt(130, { name: 'RAM' });
    expect(tips()).toEqual(['61 %']);
    press(-1);
    expect(tips()).toEqual(['10 %']);
    // Touching the other one is a touch beside this one, which must not end what has just begun there.
    pointAt(330, { name: 'RAM', type: 'pointerDown' });
    expect(tips()).toEqual(['63 %']);
    act(() => slider().blur());
    expect(tips()).toEqual(['63 %']);
  });

  const two = (cpu: Partial<ChartProps> = {}, ram: Partial<ChartProps> = {}) => (
    <Charts>
      <Chart {...props} {...cpu} />
      <Chart {...props} name="RAM" values={[60, 61, 62, 63]} {...ram} />
    </Charts>
  );
  const crossOf = (name: string) =>
    (part(slider(name).closest('label') as HTMLElement, 'cross') as HTMLElement | null)?.style.left;

  it('show the time one points at, also where one of them has a gap', () => {
    render(two({ values: [10, null, null, null] }));
    pointAt(130);
    expect(crossOf('RAM')).toBe('37.5%');
    pointAt(390);
    expect(crossOf('RAM')).toBe('87.5%');
    // A finger can go beyond the edge.
    pointAt(430);
    expect(crossOf('RAM')).toBe('87.5%');
    pointAt(-30);
    expect(crossOf('RAM')).toBe('12.5%');
  });

  it('show nothing for a time that one of them does not have', () => {
    render(two({}, { from: FROM + 20 * MINUTE, values: [60, 61] }));
    pointAt(130);
    expect(crossOf('RAM')).toBeUndefined();
    pointAt(230);
    expect(crossOf('RAM')).toBe('25%');
    cleanup();
    render(two({}, { values: [60, 61] }));
    pointAt(230);
    expect(crossOf('RAM')).toBeUndefined();
  });

  it('lose the line when the one it comes from is gone', () => {
    const { rerender } = render(two());
    pointAt(130);
    fireEvent.click(screen.getByRole('button', { name: 'Als Tabelle: CPU' }));
    expect(crossOf('RAM')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Als Diagramm: CPU' }));
    pointAt(130);
    expect(crossOf('RAM')).toBe('37.5%');
    rerender(two({ values: [null] }));
    expect(crossOf('RAM')).toBeUndefined();
  });

  it('keep the place of the keys in one while the mouse is over another', () => {
    render(two());
    act(() => slider().focus());
    press(-2);
    fireEvent.pointerLeave(pointAt(390, { name: 'RAM' }), { pointerType: 'mouse' });
    press(-1);
    expect(spoken()).toBe(`10 %, ${DAY}, 13:00`);
  });

  it('are read one by one without that', () => {
    render(
      <>
        <Chart {...props} />
        <Chart {...props} name="RAM" />
      </>,
    );
    pointAt(130);
    expect(part(slider('RAM').closest('label') as HTMLElement, 'cross')).toBeNull();
  });
});

describe('a limit', () => {
  const limit = { value: 90, label: 'Regel „CPU hoch“ ab 90 %' };

  it('is a line with its name, which belongs to the description of the chart', () => {
    const root = draw({ limit });
    expect(part(root, 'limit')?.getAttribute('y1')).toBe('10');
    expect(document.getElementById(slider().getAttribute('aria-describedby') as string)?.textContent).toBe(limit.label);
  });

  it('has its name outside of the plot, where it covers no value', () => {
    draw({ limit });
    expect(slider().closest('label')?.contains(screen.getByText(limit.label))).toBe(false);
  });

  it.each([
    [100, '0'],
    [0, '100'],
  ])('is a line at the edge of the scale, too (%d)', (value, y) => {
    expect(part(draw({ limit: { ...limit, value } }), 'limit')?.getAttribute('y1')).toBe(y);
  });

  it('comes into view even if no value is as high', () => {
    const root = draw({ limit, scale: {} });
    expect(part(root, 'limit')?.getAttribute('y1')).toBe('10');
  });

  it('that is out of sight only shows where it would be', () => {
    const far = { value: 5000, label: 'ab 5.000' };
    const root = draw({ limit: far, scale: {} });
    expect(part(root, 'limit')).toBeNull();
    expect(screen.getByText('↑ ab 5.000')).toBeDefined();
    cleanup();
    draw({ limit: { value: 2, label: 'unter 2' }, values: [50, 51, 52], scale: { fromZero: false } });
    expect(screen.getByText('↓ unter 2')).toBeDefined();
  });

  it('is no description where there is none', () => {
    draw();
    expect(slider().hasAttribute('aria-describedby')).toBe(false);
  });
});

describe('what happened meanwhile', () => {
  const marks = [{ at: FROM + 14 * MINUTE, label: 'Neustart' }];

  it('is marked at its time, with its name beside it', () => {
    const root = draw({ marks });
    expect(part(root, 'mark')?.getAttribute('x1')).toBe('35');
    expect(screen.getByText('Neustart').parentElement?.style.cssText).toBe('left: 35%; width: 65%;');
  });

  it('has its name on the other side near the end', () => {
    draw({ marks: [{ at: FROM + 36 * MINUTE, label: 'Neustart' }] });
    const room = screen.getByText('Neustart').parentElement;
    expect([room?.className, room?.style.cssText]).toEqual([styles.before, 'right: 10%; width: 90%;']);
  });

  it('is read together with the value', () => {
    const root = draw({ marks });
    press(-2);
    expect(spoken()).toBe(`20 %, ${DAY}, 13:10, Neustart`);
    expect(part(root, 'tip')?.textContent).toBe(`20 %${DAY}, 13:10Neustart`);
    press(-1);
    expect(spoken()).toBe(`10 %, ${DAY}, 13:00`);
  });

  it('is counted where the same happened several times within one step', () => {
    const at = [1, 2].map((minute) => FROM + minute * MINUTE);
    const root = draw({
      marks: [...at.map((time) => ({ at: time, label: 'Neustart' })), { at: FROM, label: 'Sicherung' }],
    });
    press(-3);
    expect(part(root, 'tip')?.textContent).toBe(`10 %${DAY}, 13:002 × NeustartSicherung`);
  });

  it('leaves nothing behind, even if the same has happened twice at once', () => {
    const [mark] = marks as [(typeof marks)[number]];
    const { container, rerender } = render(<Chart {...props} marks={[mark, mark]} />);
    expect(container.querySelectorAll(`.${styles.mark}`)).toHaveLength(2);
    rerender(<Chart {...props} marks={[{ at: FROM, label: 'Sicherung' }]} />);
    expect(container.querySelectorAll(`.${styles.mark}`)).toHaveLength(1);
    expect(screen.queryByText('Neustart')).toBeNull();
  });

  it('takes no room where nothing happened', () => {
    expect(part(draw(), 'labels')).toBeNull();
  });

  it('is left out where it is not in the window', () => {
    const root = draw({
      marks: [
        { at: FROM - 1, label: 'davor' },
        { at: FROM + 40 * MINUTE + 1, label: 'danach' },
      ],
    });
    expect(part(root, 'mark')).toBeNull();
    expect(root.textContent).not.toMatch(/davor|danach/);
  });
});

describe('the table', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Als Tabelle: CPU' }));
  const rows = () =>
    within(screen.getByRole('table'))
      .getAllByRole('row')
      .map((row) => [...row.children].map((cell) => cell.textContent));

  it('has everything one can read in the chart, newest first', () => {
    draw();
    open();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(rows()).toEqual([
      ['Zeit', 'CPU'],
      [`${DAY}, 13:30`, '40 %'],
      [`${DAY}, 13:20–13:30 Uhr`, 'keine Daten'],
      [`${DAY}, 13:10`, '20 %'],
      [`${DAY}, 13:00`, '10 %'],
    ]);
  });

  it('has the limit and what happened, too', () => {
    draw({
      limit: { value: 90, label: 'Regel „CPU hoch“ ab 90 %' },
      marks: [
        { at: FROM + 2 * MINUTE, label: 'Gestoppt' },
        { at: FROM + 4 * MINUTE, label: 'Gestartet' },
      ],
    });
    open();
    expect(screen.getByRole('table', { name: 'CPU' })).toBeDefined();
    expect(screen.getByRole('caption').textContent).toBe('Regel „CPU hoch“ ab 90 %');
    expect(rows()[0]).toEqual(['Zeit', 'CPU', 'Ereignis']);
    expect(rows().at(-1)).toEqual([`${DAY}, 13:00`, '10 %', 'Gestoppt, Gestartet']);
  });

  it('keeps the hour that comes twice when the clocks go back', () => {
    const night = { from: Date.UTC(2026, 9, 24, 23), stepMs: 60 * MINUTE };
    const { rerender } = render(<Chart {...props} {...night} values={[1, 2, 3, 4]} />);
    open();
    rerender(<Chart {...props} {...night} values={[1, 2, 3, 4, 5]} />);
    expect(rows().map(([time, value]) => `${time?.slice(-5)} ${value}`)).toEqual([
      ...['Zeit CPU', '04:00 5 %', '03:00 4 %', '02:00 3 %', '02:00 2 %', '01:00 1 %'],
    ]);
  });

  it('can be reached and scrolled with the keys', () => {
    draw();
    open();
    expect(screen.getByRole('region', { name: 'CPU' }).tabIndex).toBe(0);
  });

  it('gives way to the chart again', () => {
    draw();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Als Diagramm: CPU' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(slider()).toBeDefined();
  });
});
