import * as z from 'zod/mini';
import { displayName } from './names.ts';

/** True for names both the server and this browser can format dates with. */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch (error) {
    // Intl has no other way to say so.
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/** Days per tier (ADR 0004). The ranges do not overlap, so a coarser tier always reaches further back. */
export const retentionLimits = {
  raw: { min: 1, max: 14 },
  fiveMinutes: { min: 14, max: 90 },
  hourly: { min: 90, max: 1095 },
} as const;

const days = ({ min, max }: { min: number; max: number }) => z.int().check(z.minimum(min), z.maximum(max));

export const instanceSettings = z.object({
  name: displayName(40),
  /** IANA name; null shows times in the time zone of each browser. Older browsers may not know every name. */
  timeZone: z.nullable(z.string()),
  retentionDays: z.object({
    raw: days(retentionLimits.raw),
    fiveMinutes: days(retentionLimits.fiveMinutes),
    hourly: days(retentionLimits.hourly),
  }),
});

/** What the server accepts: only time zones it knows itself. */
export const instanceSettingsRequest = z.extend(instanceSettings, {
  timeZone: z.nullable(z.string().check(z.maxLength(64), z.refine(isTimeZone))),
});

export type InstanceSettings = z.infer<typeof instanceSettings>;
