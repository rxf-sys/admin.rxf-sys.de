import * as z from 'zod/mini';

const integerString = z.string().check(z.regex(/^\d{1,15}$/));

/** One metric of every entity of an instance over the last `spanMs`, in about `points` equal steps. */
export const metricHistoryQuery = z.object({
  instanceId: z.string().check(z.regex(/^[0-9a-f-]{36}$/)),
  name: z.string().check(z.minLength(1), z.maxLength(100)),
  spanMs: integerString,
  points: integerString,
});

export const metricHistoryResponse = z.object({
  /** Start of the first step; the other steps follow without gaps up to now. */
  from: z.number(),
  /** Width of a step. It can be coarser than asked for: depends on what is still stored, and on how many series there are. */
  stepMs: z.number(),
  series: z.array(
    z.object({
      entityId: z.number(),
      unit: z.string(),
      /** The average of each step, null where nothing was measured. */
      values: z.array(z.nullable(z.number())),
    }),
  ),
});

export type MetricHistoryResponse = z.infer<typeof metricHistoryResponse>;
