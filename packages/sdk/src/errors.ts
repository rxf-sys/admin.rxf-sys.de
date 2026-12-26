export const httpErrorCodes = [
  'TARGET_NOT_ALLOWED',
  'REQUEST_NOT_ALLOWED',
  'TARGET_BLOCKED',
  'DNS_NOT_FOUND',
  'CONNECTION_REFUSED',
  'HTTP_TIMEOUT',
  'TLS_SELF_SIGNED',
  'TLS_INVALID',
  'TLS_PIN_MISMATCH',
  'TLS_EXPIRED',
  'TLS_NOT_YET_VALID',
  'TLS_HOSTNAME',
  'CONNECT_TIMEOUT',
  'NET_UNREACHABLE',
  'DNS_TIMEOUT',
  'ICMP_UNAVAILABLE',
  'ICMP_NO_REPLY',
  'NETWORK_ERROR',
] as const;

export type HttpErrorCode = (typeof httpErrorCodes)[number];

/** A refused or failed device request. The message never contains credentials or request headers. */
export class PluginHttpError extends Error {
  readonly code: HttpErrorCode;

  constructor(code: HttpErrorCode, message: string) {
    super(message);
    this.name = 'PluginHttpError';
    this.code = code;
  }
}

export type StreamErrorCode =
  /** The device did not accept the live connection, e.g. a wrong path or a proxy without WebSockets. */
  | 'STREAM_REFUSED'
  /** The device or the network ended the connection; also a message above the size limit. */
  | 'STREAM_CLOSED'
  /** Something other than JSON text arrived. */
  | 'STREAM_BAD_MESSAGE'
  /** Far more messages than a device has reason to send, or it stopped reading ours. */
  | 'STREAM_FLOOD'
  | 'STREAM_SILENT'
  | 'STREAM_NO_STATE'
  | 'STREAM_LIMIT';

/** A live connection that ended or never came about (ADR 0010). The message never contains device data. */
export class StreamError extends Error {
  readonly code: StreamErrorCode;

  constructor(code: StreamErrorCode, message: string) {
    super(message);
    this.name = 'StreamError';
    this.code = code;
  }
}

/**
 * The device refused the stored credentials. A plugin throws this only when it is sure, because the core then
 * stops the instance until an admin changes or restarts it: each further attempt counts as a failed sign-in, and
 * devices like the FRITZ!Box answer those by locking the account out.
 */
export class CredentialsRejectedError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CredentialsRejectedError';
    this.code = code;
  }
}

/**
 * The access works but allows more than it should, e.g. a raw Docker socket. A plugin throws this to refuse
 * it, in the test as well as in every run; the core reports it as a security problem, not as an outage.
 */
export class ExcessiveAccessError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ExcessiveAccessError';
    this.code = code;
  }
}
