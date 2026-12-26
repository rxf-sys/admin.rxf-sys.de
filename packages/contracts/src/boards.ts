import * as z from 'zod/mini';

/** The card with the active alerts; every other card is an instance, named by its id. */
export const ALERTS_CARD = 'alerts';

const boardCard = z.object({
  id: z.string().check(z.regex(/^[A-Za-z0-9-]{1,64}$/)),
  /** `half` shares a row with its neighbour where the screen is wide enough. */
  width: z.enum(['half', 'full']),
  hidden: z.boolean(),
});

/** Cards in their order. Unknown ids stay harmless: an instance may be gone, or be new and not listed yet. */
export const boardLayout = z.object({
  cards: z.array(boardCard).check(
    z.maxLength(200),
    z.refine((cards) => new Set(cards.map((card) => card.id)).size === cards.length),
  ),
});
/** `null`: this person has not arranged anything. */
export const boardResponse = z.object({ layout: z.nullable(boardLayout) });

export type BoardCard = z.infer<typeof boardCard>;
export type BoardLayout = z.infer<typeof boardLayout>;
