import { defineServerPlugin, type PluginContext, PluginHttpError } from '@rxf/sdk';
import { createTransport } from 'nodemailer';
import { config, type EmailConfig } from './config.ts';

type Ctx = PluginContext<EmailConfig>;

const STEP_TIMEOUT_MS = 10_000;
const originOfServer = (cfg: EmailConfig) => `tcp://${cfg.host}:${cfg.port}`;

/** Carries a code only: the server's own words can repeat addresses or the user name. */
class SmtpError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`SMTP failed: ${code}`);
    this.name = 'SmtpError';
    this.code = code;
  }
}

function smtpError(error: unknown): Error {
  if (error instanceof PluginHttpError) return error;
  const { code = '', message = '' } = error as { code?: string; message?: string };
  if (code === 'EAUTH' || code === 'ENOAUTH') return new SmtpError('SMTP_AUTH_FAILED');
  if (code === 'EENVELOPE') return new SmtpError('SMTP_ADDRESS_REJECTED');
  if (code === 'EMESSAGE') return new SmtpError('SMTP_MESSAGE_REJECTED');
  if (code === 'ETIMEDOUT' || code === 'EABORT') return new SmtpError('SMTP_TIMEOUT');
  if (/altnames|does not match certificate/i.test(message)) return new SmtpError('TLS_HOSTNAME');
  if (/certificate has expired/i.test(message)) return new SmtpError('TLS_EXPIRED');
  if (/self-signed|unable to (get|verify)/i.test(message)) return new SmtpError('TLS_SELF_SIGNED');
  if (code === 'ETLS' || /ssl|tls|certificate/i.test(message)) return new SmtpError('TLS_INVALID');
  return new SmtpError('SMTP_FAILED');
}

function transportFor(ctx: Ctx) {
  const { host, port, security, username } = ctx.config;
  return createTransport({
    host,
    port,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    // Every connection comes from the guarded client; the library never resolves or connects itself.
    getSocket: (_options, callback) => {
      ctx.net.connect(originOfServer(ctx.config), { signal: ctx.signal }).then(
        (connection) => callback(null, { connection }),
        (error: Error) => callback(error),
      );
    },
    // With `forceAuth` a server that offers no login fails instead of taking the message without one.
    ...(username ? { auth: { user: username, pass: ctx.secrets.password ?? '' }, forceAuth: true } : {}),
    connectionTimeout: STEP_TIMEOUT_MS,
    greetingTimeout: STEP_TIMEOUT_MS,
    socketTimeout: STEP_TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

export default defineServerPlugin({
  config,
  targets: (cfg) => [{ origin: originOfServer(cfg), tls: { mode: 'system' } }],
  requests: { collect: [] },
  /** Connects, encrypts and signs in. The core sends the test message through `channel.send`. */
  async test(ctx) {
    try {
      await transportFor(ctx).verify();
      return { ok: true, capabilities: [{ id: 'login', status: 'ok' }] };
    } catch (error) {
      const { code } = smtpError(error) as SmtpError;
      return { ok: false, capabilities: [{ id: 'login', status: 'failed', code }] };
    }
  },
  channel: {
    async send(ctx, { title, text }) {
      const { from, to } = ctx.config;
      try {
        const { rejected } = await transportFor(ctx).sendMail({
          from,
          to,
          subject: title,
          text,
          // No out-of-office replies to alerts (RFC 3834).
          headers: { 'Auto-Submitted': 'auto-generated' },
          signal: ctx.signal,
        });
        return { refused: rejected.length };
      } catch (error) {
        throw smtpError(error);
      }
    },
  },
});
