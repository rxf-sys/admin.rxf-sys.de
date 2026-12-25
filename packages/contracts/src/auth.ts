import * as z from 'zod/mini';

export const roles = ['viewer', 'operator', 'admin'] as const;
export const role = z.enum(roles);

/** 3–64 characters from a conservative set, so names stay unambiguous in logs and the audit trail. */
export const username = z.string().check(z.minLength(3), z.maxLength(64), z.regex(/^[a-zA-Z0-9._-]+$/));
/** The policy (length after NFKC, common passwords) is checked on the server; this only bounds the input. */
const password = z.string().check(z.minLength(1), z.maxLength(1024));
const code = z.string().check(z.minLength(1), z.maxLength(64));

export const setupRequest = z.object({ code, username, password });
export const loginRequest = z.object({ username: z.string().check(z.minLength(1), z.maxLength(64)), password });
export const codeRequest = z.object({ code });
export const reauthRequest = z.object({ password, code });

/** Languages of the interface. */
export const locale = z.enum(['de', 'en']);
export const localeRequest = z.object({ locale });

/** `setup_required`: signed in with the password, but a second factor has to be enrolled first (ADR 0005). */
export const mfaState = z.enum(['done', 'pending', 'setup_required']);

export const sessionResponse = z.union([
  z.object({ authenticated: z.literal(false), setupOpen: z.boolean() }),
  z.object({
    authenticated: z.literal(true),
    /** `locale`: null until the person chooses a language. */
    user: z.object({ id: z.number(), username: z.string(), role, locale: z.nullable(locale) }),
    mfa: mfaState,
    csrfToken: z.string(),
    elevatedUntil: z.nullable(z.number()),
    /** What the shell shows to every role; the full settings are for admins (`/api/settings`). */
    instance: z.object({ name: z.string(), timeZone: z.nullable(z.string()) }),
  }),
]);

export const loginResponse = z.object({ mfa: mfaState });
export const totpEnrolmentResponse = z.object({ secret: z.string(), uri: z.string() });
export const backupCodesResponse = z.object({ backupCodes: z.array(z.string()) });
export const reauthResponse = z.object({ elevatedUntil: z.number() });

export const sessionListResponse = z.object({
  sessions: z.array(
    z.object({
      id: z.string(),
      createdAt: z.number(),
      lastSeenAt: z.number(),
      ip: z.nullable(z.string()),
      userAgent: z.nullable(z.string()),
      current: z.boolean(),
    }),
  ),
});

/**
 * Passkeys (ADR 0005). Options and responses are the WebAuthn JSON forms of @simplewebauthn; the server
 * validates their content, so the contract only bounds their shape.
 */
const webauthnJson = z.record(z.string(), z.unknown());

export const passkeyOptionsResponse = z.object({ options: webauthnJson });
export const passkeyRegisterRequest = z.object({
  response: webauthnJson,
  name: z.string().check(z.minLength(1), z.maxLength(60)),
});
export const passkeyRegisterResponse = z.object({ backupCodes: z.optional(z.array(z.string())) });
export const passkeyAssertionRequest = z.object({ response: webauthnJson });
export const passkeyListResponse = z.object({
  passkeys: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      createdAt: z.number(),
      lastUsedAt: z.nullable(z.number()),
      synced: z.boolean(),
    }),
  ),
});

/** Account management (ADR 0005), admins only. `mfa`: a second factor is enrolled. */
const accountStatus = z.enum(['active', 'disabled']);
export const accountResponse = z.object({
  id: z.number(),
  username: z.string(),
  role,
  status: accountStatus,
  mfa: z.boolean(),
  createdAt: z.number(),
});
export const accountListResponse = z.object({ users: z.array(accountResponse) });
export const createAccountRequest = z.object({ username, role });
export const updateAccountRequest = z.object({ role: z.optional(role), status: z.optional(accountStatus) });
/** The generated password is shown exactly once; the server keeps only its hash. */
export const accountCredentialsResponse = z.object({ user: accountResponse, password: z.string() });
export const changePasswordRequest = z.object({ password });

export type AccountResponse = z.infer<typeof accountResponse>;
export type Role = z.infer<typeof role>;
export type SessionResponse = z.infer<typeof sessionResponse>;
