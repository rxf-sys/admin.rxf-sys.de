import * as z from 'zod/mini';

/** At least one character; none that is invisible or turns the direction of the text around. */
const VISIBLE = /^[^\p{Cc}\p{Zl}\p{Zp}\u200b\u202a-\u202e\u2066-\u2069]+$/u;

/** A trimmed name people give to something. */
export const displayName = (maxLength: number) => z.string().check(z.trim(), z.maxLength(maxLength), z.regex(VISIBLE));
