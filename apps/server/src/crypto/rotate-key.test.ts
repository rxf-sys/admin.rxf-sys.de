import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as OTPAuth from 'otpauth';
import { describe, expect, it } from 'vitest';
import { beginTotpEnrolment, confirmTotpEnrolment, verifyTotp } from '../auth/second-factor.ts';
import { type DatabaseHandle, openDatabase } from '../db/database.ts';
import { migrateDatabase } from '../db/migrate.ts';
import { auditEvents, pluginInstances, secrets, users, userTotp } from '../db/schema.ts';
import { testDatabase, testMasterKey } from '../test-support.ts';
import type { MasterKey } from './master-key.ts';
import { countForeignSecrets, KeyRotationError, rotateMasterKey } from './rotate-key.ts';
import { openSecret, sealSecret } from './secret-box.ts';

const NOW = Date.UTC(2026, 11, 23, 12);
const codeOf = (secret: string, at: number) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: at });

const at = (field: string) => ({ instanceId: 'pve-1', slot: 'config', field });

function putSecret(handle: DatabaseHandle, key: MasterKey, field: string, value: string): void {
  handle.db
    .insert(secrets)
    .values({ ...at(field), ...sealSecret(key, at(field), value), updatedAt: 7 })
    .run();
}

function readSecret(handle: DatabaseHandle, key: MasterKey, field: string): string {
  const row = handle.db
    .select()
    .from(secrets)
    .all()
    .find((r) => r.field === field);
  if (!row) throw new Error(`no secret ${field}`);
  return openSecret([key], at(field), row);
}

/** Two plugin secrets, one account with a confirmed TOTP secret and a pending replacement. */
function seed(handle: DatabaseHandle, key: MasterKey) {
  handle.db
    .insert(pluginInstances)
    .values({
      id: 'pve-1',
      pluginId: 'proxmox-ve',
      name: 'PVE',
      status: 'active',
      configJson: '{}',
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  putSecret(handle, key, 'tokenSecret', 'token-value-1');
  putSecret(handle, key, 'password', 'token-value-2');
  const { id } = handle.db
    .insert(users)
    .values({ username: 'robin', role: 'admin', createdAt: 1 })
    .returning({ id: users.id })
    .get();
  const confirmed = beginTotpEnrolment(handle.db, key, id, 'robin').secret;
  const check = { db: handle.db, userId: id, username: 'robin' };
  expect(confirmTotpEnrolment({ ...check, keys: [key], code: codeOf(confirmed, NOW), now: NOW })).toBe(true);
  const pending = beginTotpEnrolment(handle.db, key, id, 'robin').secret;
  return { check, confirmed, pending };
}

const rowsOf = (handle: DatabaseHandle) => ({
  secrets: handle.db.select().from(secrets).all(),
  totp: handle.db.select().from(userTotp).all(),
});

describe('master key rotation', () => {
  it('moves every secret to the new key; the old key opens nothing afterwards', () => {
    const handle = testDatabase();
    const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
    seed(handle, oldKey);

    expect(rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW })).toEqual({
      rotated: 4,
      alreadyCurrent: 0,
      backupFile: null,
    });
    expect(readSecret(handle, newKey, 'tokenSecret')).toBe('token-value-1');
    expect(readSecret(handle, newKey, 'password')).toBe('token-value-2');
    expect(() => readSecret(handle, oldKey, 'password')).toThrow(/no master key with id/);
  });

  it('keeps the confirmed and the pending second factor working, replay protection included', () => {
    const handle = testDatabase();
    const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
    const { check, confirmed, pending } = seed(handle, oldKey);
    rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW });

    const keys = [newKey];
    expect(verifyTotp({ ...check, keys, code: codeOf(confirmed, NOW), now: NOW })).toBe(false);
    const later = NOW + 60_000;
    expect(verifyTotp({ ...check, keys, code: codeOf(confirmed, later), now: later })).toBe(true);
    expect(confirmTotpEnrolment({ ...check, keys, code: codeOf(pending, later), now: later })).toBe(true);
  });

  it('does not touch the time a secret was last set', () => {
    const handle = testDatabase();
    const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
    seed(handle, oldKey);
    rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW });
    expect(rowsOf(handle).secrets.map((row) => row.updatedAt)).toEqual([7, 7]);
  });

  it('can be repeated after an interruption, also when both keys are in use', () => {
    const handle = testDatabase();
    const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
    seed(handle, oldKey);
    rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW });
    // The server came up with the old key file once more and stored a token.
    putSecret(handle, oldKey, 'late', 'token-value-3');

    expect(rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW })).toMatchObject({
      rotated: 1,
      alreadyCurrent: 4,
    });
    expect(readSecret(handle, newKey, 'late')).toBe('token-value-3');
    expect(readSecret(handle, newKey, 'password')).toBe('token-value-2');
  });

  it('changes nothing when one value cannot be opened, and names it without its content', () => {
    const handle = testDatabase();
    const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
    seed(handle, oldKey);
    putSecret(handle, testMasterKey(), 'zz-foreign', 'token-value-4');
    const before = rowsOf(handle);

    const rotate = () => rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW });
    expect(rotate).toThrow(KeyRotationError);
    expect(rotate).toThrow(/pve-1\/config\/zz-foreign/);
    expect(rowsOf(handle)).toEqual(before);
    expect(handle.db.select().from(auditEvents).all()).toEqual([]);
  });

  it('refuses the key that is already in use', () => {
    const handle = testDatabase();
    const key = testMasterKey();
    expect(() => rotateMasterKey(handle, { current: key, next: key, backupDir: null, now: NOW })).toThrow(
      /same as the current/,
    );
  });

  it('writes an audit entry with key ids and counts only', () => {
    const handle = testDatabase();
    const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
    seed(handle, oldKey);
    rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW });
    const [entry] = handle.db.select().from(auditEvents).all();
    expect(entry).toMatchObject({ event: 'key.rotated', result: 'success', ts: NOW });
    expect(JSON.parse(entry?.detailsJson ?? '')).toEqual({ via: 'cli', from: oldKey.id, to: newKey.id, values: 4 });
  });

  it('covers every table that stores a key id', () => {
    const columns = testDatabase()
      .sqlite.prepare(
        "SELECT m.name || '.' || c.name AS col FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name LIKE '%key_id' ORDER BY col",
      )
      .all();
    // A new entry here also needs a place in rotate-key.ts, or its values are lost with the old key.
    expect(columns).toEqual([
      { col: 'secrets.key_id' },
      { col: 'user_totp.key_id' },
      { col: 'user_totp.pending_key_id' },
    ]);
  });

  describe('on a database file', () => {
    function fileDatabase() {
      const dir = mkdtempSync(join(tmpdir(), 'rxf-rotate-'));
      const file = join(dir, 'rxf.db');
      const handle = openDatabase(file);
      migrateDatabase(handle, { backupDir: null });
      handle.sqlite.pragma('busy_timeout = 50');
      return { dir, file, handle };
    }

    it('refuses to run while another process has the database open', () => {
      const { file, handle } = fileDatabase();
      const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
      seed(handle, oldKey);
      const before = rowsOf(handle);
      const server = openDatabase(file);
      server.db.select().from(users).all();

      expect(() => rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW })).toThrow(
        /stop the server/,
      );
      expect(rowsOf(handle)).toEqual(before);
      server.sqlite.close();
      expect(rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir: null, now: NOW }).rotated).toBe(4);
      handle.sqlite.close();
    });

    it('copies the database first; the copy still opens with the old key', () => {
      const { dir, handle } = fileDatabase();
      const [oldKey, newKey] = [testMasterKey(), testMasterKey()];
      seed(handle, oldKey);
      const backupDir = join(dir, 'backups');
      const { backupFile } = rotateMasterKey(handle, { current: oldKey, next: newKey, backupDir, now: NOW });
      handle.sqlite.close();

      expect(readdirSync(backupDir)).toEqual([`pre-rotation-${NOW}.db`]);
      const copy = openDatabase(backupFile as string);
      expect(readSecret(copy, oldKey, 'password')).toBe('token-value-2');
      copy.sqlite.close();
    });
  });
});

describe('countForeignSecrets', () => {
  it('counts what the loaded key cannot open', () => {
    const handle = testDatabase();
    const key = testMasterKey();
    expect(countForeignSecrets(handle.db, key.id)).toBe(0);
    seed(handle, key);
    expect(countForeignSecrets(handle.db, key.id)).toBe(0);
    expect(countForeignSecrets(handle.db, testMasterKey().id)).toBe(4);
  });
});
