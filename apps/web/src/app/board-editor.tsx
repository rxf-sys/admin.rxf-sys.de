import { ALERTS_CARD, type BoardCard, boardResponse, queryKeys } from '@rxf/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { sendJson } from '../api.ts';
import { t } from '../i18n.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import ui from '../ui/ui.module.css';
import { moved } from './board.ts';
import styles from './board-editor.module.css';

interface Props {
  cards: readonly BoardCard[];
  nameOf: (id: string) => string;
  /** False while the default order applies, so there is nothing to reset. */
  arranged: boolean;
  onClose: () => void;
}

/** Arranges the overview with buttons, which work the same with a mouse, a finger, a keyboard and a screen reader. */
export default function BoardEditor({ cards: initial, nameOf, arranged, onClose }: Props) {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [cards, setCards] = useState<readonly BoardCard[]>(initial);
  const [announcement, setAnnouncement] = useState('');
  const save = useMutation({
    mutationFn: (layout: { cards: readonly BoardCard[] } | null) =>
      layout ? sendJson('PUT', '/api/board', boardResponse, layout) : sendJson('DELETE', '/api/board', boardResponse),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.board, saved);
      onClose();
    },
  });
  // The button that opened this is gone; the focus must not fall back to the top of the page.
  useEffect(() => heading.current?.focus(), []);

  function move(index: number, step: -1 | 1) {
    const next = moved(cards, index, step);
    setCards(next);
    const name = nameOf(cards[index]?.id ?? '');
    setAnnouncement(t('board.moved', { name, position: index + step + 1, count: next.length }));
  }
  const change = (id: string, part: Partial<BoardCard>) =>
    setCards(cards.map((card) => (card.id === id ? { ...card, ...part } : card)));

  return (
    <section className={ui.card} aria-labelledby="board-editor-title">
      <h2 id="board-editor-title" ref={heading} tabIndex={-1} className={ui.cardTitle}>
        {t('board.title')}
      </h2>
      <p className={ui.muted}>{t('board.intro')}</p>
      <ol className={styles.list} aria-labelledby="board-editor-title">
        {cards.map((card, index) => {
          const name = nameOf(card.id);
          return (
            <li key={card.id} className={styles.row} data-hidden={card.hidden}>
              <span className={styles.name}>{name}</span>
              <span className={styles.controls}>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.outline} ${ui.small}`}
                  aria-label={t('board.upNamed', { name })}
                  // Not `disabled`: at the end of the list the button would drop the focus.
                  aria-disabled={index === 0}
                  onClick={() => index > 0 && move(index, -1)}
                >
                  {t('board.up')}
                </button>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.outline} ${ui.small}`}
                  aria-label={t('board.downNamed', { name })}
                  aria-disabled={index === cards.length - 1}
                  onClick={() => index < cards.length - 1 && move(index, 1)}
                >
                  {t('board.down')}
                </button>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={card.width === 'half'}
                    aria-label={t('board.halfNamed', { name })}
                    onChange={(event) => change(card.id, { width: event.target.checked ? 'half' : 'full' })}
                  />
                  {t('board.half')}
                </label>
                {card.id === ALERTS_CARD ? null : (
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={!card.hidden}
                      aria-label={t('board.showNamed', { name })}
                      onChange={(event) => change(card.id, { hidden: !event.target.checked })}
                    />
                    {t('board.show')}
                  </label>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <p className={styles.announcement} role="status">
        {announcement}
      </p>
      <FormError message={save.isError ? errorText(save.error) : null} />
      <div className={ui.actions}>
        {arranged ? (
          <button
            type="button"
            className={`${ui.btn} ${ui.ghost}`}
            disabled={save.isPending}
            onClick={() => save.mutate(null)}
          >
            {t('board.reset')}
          </button>
        ) : null}
        <button type="button" className={`${ui.btn} ${ui.outline}`} onClick={onClose}>
          {t('board.cancel')}
        </button>
        <button
          type="button"
          className={`${ui.btn} ${ui.primary}`}
          disabled={save.isPending}
          onClick={() => save.mutate({ cards })}
        >
          {t('board.save')}
        </button>
      </div>
    </section>
  );
}
