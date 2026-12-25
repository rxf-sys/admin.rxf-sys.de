import { ALERTS_CARD, type BoardCard, type BoardLayout } from '@rxf/contracts';

/**
 * The cards to show, in order: first those the person arranged, then everything new since. Cards of removed
 * integrations drop out. Active alerts are never hidden, whatever the stored layout says.
 */
export function arrange(layout: BoardLayout | null, instanceIds: readonly string[]): BoardCard[] {
  const existing = new Set([ALERTS_CARD, ...instanceIds]);
  const arranged = (layout?.cards ?? []).filter((card) => existing.delete(card.id));
  const added = [...existing].map((id): BoardCard => ({ id, width: 'full', hidden: false }));
  // Alerts belong to the top as long as nobody put them elsewhere.
  const cards = added[0]?.id === ALERTS_CARD ? [added[0], ...arranged, ...added.slice(1)] : [...arranged, ...added];
  return cards.map((card) => (card.id === ALERTS_CARD ? { ...card, hidden: false } : card));
}

/** The same cards with one of them a step up (-1) or down (1). */
export function moved(cards: readonly BoardCard[], index: number, step: -1 | 1): BoardCard[] {
  const next = [...cards];
  const [card] = next.splice(index, 1);
  if (card) next.splice(index + step, 0, card);
  return next;
}
