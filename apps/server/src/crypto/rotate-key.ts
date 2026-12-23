import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { and, count, eq, ne } from 'drizzle-orm';
import { recordAudit } from '../audit.ts';
import { pendingColumns, totpLocation } from '../auth/second-factor.ts';
import type { DatabaseHandle, Db } from '../db/database.ts';
import { secrets, userTotp } from '../db/schema.ts';
import type { MasterKey } from './master-key.ts';
import { openSecret, type SealedSecret, SecretDecryptError, type SecretLocation, sealSecret } from './secret-box.ts';

export class KeyRotationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyRotationError';
  }
}

export interface KeyRotation {
  /** Key the server used so far. */
  current: MasterKey;
  next: MasterKey;
  /** Where the copy from before the rotation goes; null skips it. */
  backupDir: string | null;
  now: number;
}

export interface KeyRotationResult {
  rotated: number;
  /** Values an interrupted earlier run had already moved. */
  alreadyCurrent: number;
  backupFile: string | null;
}

/**
 * A running server keeps the old key in memory and would go on sealing with it. Leaving WAL mode needs the
 * database for itself, so it fails while any other connection exists, even an idle one; the exclusive lock
 * then keeps others out until this connection closes. The next `openDatabase` switches back to WAL.
 */
function claimDatabase({ sqlite }: DatabaseHandle): void {
  sqlite.pragma('locking_mode = EXCLUSIVE');
  try {
    sqlite.pragma('journal_mode = DELETE');
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'SQLITE_BUSY') throw error;
    throw new KeyRotationError('the database is in use; stop the server first');
  }
  // The caller swaps the key file right after the commit, so the commit has to survive a power loss first.
  sqlite.pragma('synchronous = EXTRA');
  // Overwrites the replaced ciphertexts in the file. Backups and the freed journal can still hold old ones.
  sqlite.pragma('secure_delete = ON');
}

/**
 * Re-encrypts every secret with a new master key in one transaction (ADR 0006): either all values move or
 * none. Values already sealed with the new key are checked and kept, so an interrupted rotation can be
 * repeated with the same two keys.
 */
export function rotateMasterKey(handle: DatabaseHandle, rotation: KeyRotation): KeyRotationResult {
  const { current, next, backupDir, now } = rotation;
  if (current.id === next.id) throw new KeyRotationError('the new key is the same as the current one');
  claimDatabase(handle);

  let backupFile: string | null = null;
  if (backupDir) {
    mkdirSync(backupDir, { recursive: true });
    backupFile = join(backupDir, `pre-rotation-${now}.db`);
    // Renamed when complete, so an interrupted copy never passes for a backup.
    handle.sqlite.prepare('VACUUM INTO ?').run(`${backupFile}.partial`);
    renameSync(`${backupFile}.partial`, backupFile);
  }

  let rotated = 0;
  let alreadyCurrent = 0;
  /** Returns the value under the new key, or null when it is sealed with it already. */
  const reseal = (location: SecretLocation, sealed: SealedSecret): SealedSecret | null => {
    let value: string;
    try {
      value = openSecret([current, next], location, sealed);
    } catch (error) {
      if (!(error instanceof SecretDecryptError)) throw error;
      const name = `${location.instanceId}/${location.slot}/${location.field}`;
      throw new KeyRotationError(`nothing was changed: neither key opens ${name}; set it again or remove it first`);
    }
    if (sealed.keyId === next.id) {
      alreadyCurrent++;
      return null;
    }
    rotated++;
    return sealSecret(next, location, value);
  };

  handle.db.transaction(
    (tx) => {
      for (const { instanceId, slot, field, ...sealed } of tx.select().from(secrets).all()) {
        const moved = reseal({ instanceId, slot, field }, sealed);
        const row = and(eq(secrets.instanceId, instanceId), eq(secrets.slot, slot), eq(secrets.field, field));
        if (moved) tx.update(secrets).set(moved).where(row).run();
      }
      for (const row of tx.select().from(userTotp).all()) {
        const location = totpLocation(row.userId);
        const own = eq(userTotp.userId, row.userId);
        const { ciphertext, iv, tag, keyId } = row;
        if (ciphertext && iv && tag && keyId) {
          const moved = reseal(location, { ciphertext, iv, tag, keyId });
          if (moved) tx.update(userTotp).set(moved).where(own).run();
        }
        const { pendingCiphertext, pendingIv, pendingTag, pendingKeyId } = row;
        if (pendingCiphertext && pendingIv && pendingTag && pendingKeyId) {
          const pending = { ciphertext: pendingCiphertext, iv: pendingIv, tag: pendingTag, keyId: pendingKeyId };
          const moved = reseal(location, pending);
          if (moved) tx.update(userTotp).set(pendingColumns(moved)).where(own).run();
        }
      }
      const details = { via: 'cli', from: current.id, to: next.id, values: rotated };
      recordAudit(tx, { event: 'key.rotated', result: 'success', details }, () => now);
    },
    { behavior: 'exclusive' },
  );
  return { rotated, alreadyCurrent, backupFile };
}

/** How many stored values the loaded key cannot open, e.g. after a rotation without swapping the key file. */
export function countForeignSecrets(db: Db, keyId: string): number {
  const plugin = db.select({ n: count() }).from(secrets).where(ne(secrets.keyId, keyId)).get();
  // Unset columns are NULL, which never compares as different.
  const confirmed = db.select({ n: count() }).from(userTotp).where(ne(userTotp.keyId, keyId)).get();
  const pending = db.select({ n: count() }).from(userTotp).where(ne(userTotp.pendingKeyId, keyId)).get();
  return (plugin?.n ?? 0) + (confirmed?.n ?? 0) + (pending?.n ?? 0);
}
