import type { BoardCard } from '@rxf/contracts';
import { describe, expect, it } from 'vitest';
import { arrange, moved } from './board.ts';

const card = (id: string, rest: Partial<BoardCard> = {}): BoardCard => ({ id, width: 'full', hidden: false, ...rest });
const ids = (cards: BoardCard[]) => cards.map((c) => c.id);

describe('arrange', () => {
  it('shows alerts first and then every instance until someone arranges them', () => {
    expect(arrange(null, ['a', 'b'])).toEqual([card('alerts'), card('a'), card('b')]);
  });

  it('keeps the chosen order, adds new instances at the end and drops removed ones', () => {
    const layout = { cards: [card('b', { width: 'half' }), card('gone'), card('alerts'), card('a', { hidden: true })] };
    expect(arrange(layout, ['a', 'b', 'new'])).toEqual([
      card('b', { width: 'half' }),
      card('alerts'),
      card('a', { hidden: true }),
      card('new'),
    ]);
  });

  it('never hides the alerts and puts them on top when a layout does not name them', () => {
    expect(arrange({ cards: [card('alerts', { hidden: true })] }, [])).toEqual([card('alerts')]);
    expect(ids(arrange({ cards: [card('a')] }, ['a', 'b']))).toEqual(['alerts', 'a', 'b']);
  });
});

describe('moved', () => {
  it('moves one card by a step and leaves the given list alone', () => {
    const cards = [card('a'), card('b'), card('c')];
    expect(ids(moved(cards, 1, -1))).toEqual(['b', 'a', 'c']);
    expect(ids(moved(cards, 1, 1))).toEqual(['a', 'c', 'b']);
    expect(ids(cards)).toEqual(['a', 'b', 'c']);
  });
});
