import { and, eq, isNull } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import type { MasterKey } from '../crypto/master-key.ts';
import { openSecret, type SealedSecret, type SecretLocation, sealSecret } from '../crypto/secret-box.ts';
import type { Db } from '../db/database.ts';
import { loginAttempts, userBackupCodes, users, userTotp, userWebauthnCredentials } from '../db/schema.ts';
import { secondFactorKey } from './throttle.ts';
import { groupCode, normalizeCode, randomBase32, sha256 } from './tokens.ts';

const ISSUER = 'rxf-sys Control';
const PERIOD_S = 30;
const TOTP_CODE = /^\d{6}$/;
const BACKUP_CODE_COUNT = 10;
/** 125 bits: from 112 bits on, a fast hash is enough, because a copied database cannot be searched (ASVS 5, V6). */
const BACKUP_CODE_LENGTH = 25;
/** Codes issued before 26.12.2026 (50 bits) work until the account renews them. */
const BACKUP_CODE_LENGTHS = [BACKUP_CODE_LENGTH, 10];

export function totpLocation(userId: number): SecretLocation {
  return { instanceId: `user-${userId}`, slot: 'auth', field: 'totp' };
}

/** A sealed secret in the columns of the pending enrolment. */
export function pendingColumns(sealed: SealedSecret) {
  return {
    pendingCiphertext: sealed.ciphertext,
    pendingIv: sealed.iv,
    pendingTag: sealed.tag,
    pendingKeyId: sealed.keyId,
  };
}

function totpFor(secret: string, username: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: ISSUER,
    label: username,
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_S,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
}

/**
 * Starts (or restarts) enrolment: a new secret, sealed (ADR 0006) and stored as pending. An already
 * confirmed secret stays in force until the new one is confirmed, so starting a replacement never
 * leaves the account without a second factor.
 */
export function beginTotpEnrolment(db: Db, key: MasterKey, userId: number, username: string) {
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  const sealed = sealSecret(key, totpLocation(userId), secret);
  const pending = pendingColumns(sealed);
  db.insert(userTotp)
    .values({ userId, ...pending })
    .onConflictDoUpdate({ target: userTotp.userId, set: pending })
    .run();
  return { secret, uri: totpFor(secret, username).toString() };
}

/**
 * RFC 6238 check with ±1 step. A step at or before the last accepted one is refused, so an observed
 * code cannot be replayed (lesson #3). Returns the matched step or null.
 */
function matchTotp(
  secret: string,
  username: string,
  code: string,
  now: number,
  lastStep: number | null,
): number | null {
  if (!TOTP_CODE.test(code)) return null;
  const delta = totpFor(secret, username).validate({ token: code, timestamp: now, window: 1 });
  if (delta === null) return null;
  const step = Math.floor(now / 1000 / PERIOD_S) + delta;
  return lastStep !== null && step <= lastStep ? null : step;
}

interface TotpCheck {
  db: Db;
  keys: readonly MasterKey[];
  userId: number;
  username: string;
  code: string;
  now: number;
}

/** Sign-in and re-authentication: only the confirmed secret counts. */
export function verifyTotp(check: TotpCheck): boolean {
  // Checked before the secret is opened: a backup code must still work when the master key was lost (ADR 0006).
  if (!TOTP_CODE.test(check.code)) return false;
  const row = check.db.select().from(userTotp).where(eq(userTotp.userId, check.userId)).get();
  if (!row?.confirmedAt || !row.ciphertext || !row.iv || !row.tag || !row.keyId) return false;
  const secret = openSecret(check.keys, totpLocation(check.userId), {
    ciphertext: row.ciphertext,
    iv: row.iv,
    tag: row.tag,
    keyId: row.keyId,
  });
  const step = matchTotp(secret, check.username, check.code, check.now, row.lastStep);
  if (step === null) return false;
  check.db.update(userTotp).set({ lastStep: step }).where(eq(userTotp.userId, check.userId)).run();
  return true;
}

/** Enrolment: a valid code for the pending secret promotes it to the confirmed one in a single update. */
export function confirmTotpEnrolment(check: TotpCheck): boolean {
  const row = check.db.select().from(userTotp).where(eq(userTotp.userId, check.userId)).get();
  if (!row?.pendingCiphertext || !row.pendingIv || !row.pendingTag || !row.pendingKeyId) return false;
  const pending = {
    ciphertext: row.pendingCiphertext,
    iv: row.pendingIv,
    tag: row.pendingTag,
    keyId: row.pendingKeyId,
  };
  const secret = openSecret(check.keys, totpLocation(check.userId), pending);
  const step = matchTotp(secret, check.username, check.code, check.now, null);
  if (step === null) return false;
  check.db
    .update(userTotp)
    .set({
      ...pending,
      confirmedAt: check.now,
      lastStep: step,
      pendingCiphertext: null,
      pendingIv: null,
      pendingTag: null,
      pendingKeyId: null,
    })
    .where(eq(userTotp.userId, check.userId))
    .run();
  return true;
}

/** Replaces all backup codes; the plain codes are returned once and only their hashes are stored. */
export function issueBackupCodes(db: Db, userId: number): string[] {
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, () => randomBase32(BACKUP_CODE_LENGTH));
  db.transaction((tx) => {
    tx.delete(userBackupCodes).where(eq(userBackupCodes.userId, userId)).run();
    tx.insert(userBackupCodes)
      .values(codes.map((code) => ({ userId, codeHash: sha256(code) })))
      .run();
  });
  return codes.map((code) => groupCode(code));
}

/** Uses up a matching, unused backup code. */
export function consumeBackupCode(db: Db, userId: number, input: string, now: number): boolean {
  const code = normalizeCode(input);
  if (!BACKUP_CODE_LENGTHS.includes(code.length)) return false;
  const result = db
    .update(userBackupCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(userBackupCodes.userId, userId),
        eq(userBackupCodes.codeHash, sha256(code)),
        isNull(userBackupCodes.usedAt),
      ),
    )
    .run();
  return result.changes > 0;
}

/**
 * Emergency reset (ADR 0005): removes TOTP, passkeys and backup codes, and the lock from wrong codes; the next
 * sign-in must enrol again.
 */
export function resetSecondFactor(db: Db, userId: number): void {
  db.transaction((tx) => {
    const user = tx.select({ username: users.username }).from(users).where(eq(users.id, userId)).get();
    if (user)
      tx.delete(loginAttempts)
        .where(eq(loginAttempts.key, secondFactorKey(user.username)))
        .run();
    tx.delete(userTotp).where(eq(userTotp.userId, userId)).run();
    tx.delete(userWebauthnCredentials).where(eq(userWebauthnCredentials.userId, userId)).run();
    tx.delete(userBackupCodes).where(eq(userBackupCodes.userId, userId)).run();
  });
}
