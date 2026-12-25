import { isIP } from 'node:net';
import type { RecordingShape } from '@rxf/sdk';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAC = /^[0-9a-f]{2}(?:([:-])[0-9a-f]{2})(?:\1[0-9a-f]{2}){4}$/i;
const HEX_ID = /^[0-9a-f]{12,128}$/i;
const API_VERSION_SEGMENT = /^v\d+(?:\.\d+)?$/;
const MAX_KEPT = 100;
/** Parts of a text that point to someone's network: IPv4, IPv6, MAC, long ids and host names. */
const IDENTIFYING = [
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  /::|(?:[0-9a-f]{1,4}:){7}/i,
  /[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}/i,
  /[0-9a-f]{12}|[0-9a-f]{8}-[0-9a-f]{4}-/i,
  /[a-z0-9-]\.[a-z]{2,}(?![a-z0-9])/i,
  /@/,
];
const INSTANT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
/** Real answers nest a handful of levels; deeper ones are cut instead of exhausting the stack. */
const MAX_DEPTH = 40;

type Kind = 'uuid' | 'mac' | 'hex' | 'ipv4' | 'ipv6' | 'text';

function kindOf(value: string): Kind {
  if (UUID.test(value)) return 'uuid';
  if (MAC.test(value)) return 'mac';
  if (HEX_ID.test(value)) return 'hex';
  const ip = isIP(value);
  return ip === 4 ? 'ipv4' : ip === 6 ? 'ipv6' : 'text';
}

/** The n-th stand-in of a kind. It keeps the format, because plugins check ids and addresses before use. */
function standIn(kind: Kind, n: number, original: string): string {
  const hex = (length: number) => n.toString(16).padStart(length, '0');
  switch (kind) {
    case 'uuid':
      return `00000000-0000-4000-8000-${hex(12)}`;
    case 'mac':
      // 02 marks a locally administered address, so no vendor owns it.
      return `02${hex(10).replace(/../g, (byte) => `${original[2]}${byte}`)}`;
    case 'hex':
      return hex(original.length);
    case 'ipv4':
      // 198.18.0.0/15 is reserved for benchmarks (RFC 2544).
      return `198.${18 + ((n >> 16) & 1)}.${(n >> 8) & 255}.${n & 255}`;
    case 'ipv6':
      return `2001:db8::${n.toString(16)}`;
    default:
      return `text-${n}`;
  }
}

/** Whether a text points to a person or a network by its form: an address, an id, a host name or an account. */
export function identifying(value: string): boolean {
  return IDENTIFYING.some((pattern) => pattern.test(value));
}

/** How PVE and PBS say that a task ended without an error of its own; anything else is a message. */
const TASK_RESULT = /^(?:OK|unknown|unexpected status|WARNINGS: \d{1,6})$/;

/** What a shape lets through, or null. `keep` has a second lock: nothing long and nothing identifying. */
function released(value: string, shape: RecordingShape | undefined): string | null {
  if (shape === 'keep') return value.length <= MAX_KEPT && !identifying(value) ? value : null;
  if (shape === 'number') return /^\d{1,6}$/.test(value) ? value : null;
  if (shape === 'result') return TASK_RESULT.test(value) ? value : null;
  const day = shape === 'day' ? INSTANT.exec(value)?.[1] : undefined;
  return day ? `${day}T00:00:00Z` : null;
}

/**
 * Replaces device data by stand-ins (B3). Nothing textual survives unless the plugin's shape names its exact
 * position; equal values get equal stand-ins, so references inside one recording still fit together. Numbers,
 * booleans and null stay (owner decision 24.12.2026). One instance per recording: nothing maps back later.
 */
export class Anonymizer {
  readonly #known = new Map<string, string>();
  readonly #counts = new Map<Kind, number>();

  /** Values with slashes are replaced per segment, so `node/pve` still ends in the stand-in of `pve`. */
  text(value: string): string {
    return value
      .split('/')
      .map((segment) => this.#segment(segment))
      .join('/');
  }

  /**
   * An answer body. Without a shape every string is replaced, and so are the keys of nested objects. With
   * `release: false` (error answers) the shape only names keys, and no string stays.
   */
  json(value: unknown, shape?: RecordingShape, { release = true } = {}): unknown {
    return this.#walk(value, shape, release, 0);
  }

  #walk(value: unknown, shape: RecordingShape | undefined, release: boolean, depth: number): unknown {
    if (typeof value === 'string') return (release ? released(value, shape) : null) ?? this.text(value);
    if (typeof value !== 'object' || value === null) return value;
    if (depth >= MAX_DEPTH) return null;
    if (Array.isArray(value)) {
      const item = Array.isArray(shape) ? (shape as readonly RecordingShape[])[0] : undefined;
      return value.map((entry) => this.#walk(entry, item, release, depth + 1));
    }
    const fields =
      typeof shape === 'object' && !Array.isArray(shape) ? (shape as Record<string, RecordingShape>) : null;
    const freeKeys = fields === null || Object.hasOwn(fields, '*');
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => {
        const named = fields !== null && key !== '*' && Object.hasOwn(fields, key);
        const inner = named ? fields[key] : freeKeys ? fields?.['*'] : undefined;
        return [named || !freeKeys ? key : this.text(key), this.#walk(entry, inner, release, depth + 1)];
      }),
    );
  }

  /** The path of a request: what the rule spells out stays, what a wildcard matched is replaced. */
  path(pathname: string, rule: string): string {
    const pattern = rule.split('/');
    return pathname
      .split('/')
      .map((segment, i) => {
        // Docker puts its API version in front; further down such a segment is a name.
        if (segment === pattern[i] || (i === 1 && API_VERSION_SEGMENT.test(segment))) return segment;
        return encodeURIComponent(this.text(decodeURIComponent(segment)));
      })
      .join('/');
  }

  query(params: URLSearchParams): Record<string, string> {
    return Object.fromEntries(
      [...params].map(([name, value]) => [name, /^(?:\d{1,6}|true|false)$/.test(value) ? value : this.text(value)]),
    );
  }

  #segment(value: string): string {
    if (value === '') return value;
    const kind = kindOf(value);
    const key = kind === 'text' ? value : value.toLowerCase();
    const known = this.#known.get(key);
    if (known !== undefined) return known;
    const n = (this.#counts.get(kind) ?? 0) + 1;
    this.#counts.set(kind, n);
    const replacement = standIn(kind, n, value);
    this.#known.set(key, replacement);
    return replacement;
  }
}
