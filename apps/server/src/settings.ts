import { type InstanceSettings, instanceSettings, instanceSettingsRequest } from '@rxf/contracts';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { recordAudit } from './audit.ts';
import type { Db } from './db/database.ts';
import { settings } from './db/schema.ts';

const DEFAULTS: InstanceSettings = {
  name: 'rxf-sys Control',
  timeZone: null,
  retentionDays: { raw: 2, fiveMinutes: 30, hourly: 365 },
};

/** Settings of the whole instance (ADR 0004); keys that were never saved have their default. */
export function readSettings(db: Db): InstanceSettings {
  const stored = db.select().from(settings).all();
  return { ...DEFAULTS, ...Object.fromEntries(stored.map((row) => [row.key, JSON.parse(row.valueJson)])) };
}

type Change = { from: unknown; to: unknown };

/** Saves what differs from the current settings; returns it for the audit log. */
function saveSettings(db: Db, next: InstanceSettings): Record<string, Change> {
  const current = readSettings(db);
  const changes: Record<string, Change> = {};
  for (const key of ['name', 'timeZone', 'retentionDays'] as const) {
    const valueJson = JSON.stringify(next[key]);
    if (valueJson === JSON.stringify(current[key])) continue;
    changes[key] = { from: current[key], to: next[key] };
    db.insert(settings)
      .values({ key, valueJson })
      .onConflictDoUpdate({ target: settings.key, set: { valueJson } })
      .run();
  }
  return changes;
}

export function registerSettingsRoutes(app: FastifyInstance, deps: { db: Db; now: () => number }): void {
  const { db, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  api.get(
    '/api/settings',
    { config: { auth: { role: 'admin' } }, schema: { response: { 200: instanceSettings } } },
    async () => readSettings(db),
  );

  // Behind a re-authentication, because a shorter retention deletes history for good.
  api.put(
    '/api/settings',
    {
      config: { auth: { role: 'admin', elevated: true } },
      schema: { body: instanceSettingsRequest, response: { 200: instanceSettings } },
    },
    async (request) => {
      db.transaction(() => {
        const details = saveSettings(db, request.body);
        if (Object.keys(details).length === 0) return;
        const actor = { actorUserId: request.session?.userId ?? null, actorIp: request.ip };
        recordAudit(db, { event: 'settings.updated', result: 'success', ...actor, details }, now);
      });
      return readSettings(db);
    },
  );
}
