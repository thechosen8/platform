import nodemailer from 'nodemailer';
import { createDevMailer, type SmtpTransport } from './dev.ts';
import { assertSendable, type Mailer } from './mailer.ts';

export interface SmtpMailerOptions {
  /** Sender of every message: an address, or `Name <address>`. */
  readonly from: string;
  readonly host: string;
  readonly port: number;
  /** TLS from the first byte (port 465). Otherwise the connection starts in clear and is upgraded with STARTTLS. */
  readonly secure: boolean;
  /**
   * False lets a connection that starts in clear stay in clear when the server offers no
   * STARTTLS. Only for a mail server on the same machine or network that has no TLS (the local
   * Mailpit), and never together with a login. True unless given.
   */
  readonly requireTls?: boolean | undefined;
  /** The login, both parts or neither. */
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  /** A certificate (PEM) to trust besides the system's, for a mail server with its own authority. */
  readonly trustedCertificate?: string | undefined;
  /** Receives one JSON line per failed delivery. */
  readonly log: (line: string) => void;
}

/** What the mail library is given. Built in one place so the tests can read every setting. */
export interface SmtpTransportOptions {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  /** Present, and true, on a connection that starts in clear, unless `requireTls` is false. */
  readonly requireTLS?: true;
  readonly auth?: { readonly user: string; readonly pass: string };
  readonly tls: { readonly rejectUnauthorized: true; readonly minVersion: 'TLSv1.2'; readonly ca?: string };
  readonly disableFileAccess: true;
  readonly disableUrlAccess: true;
  readonly connectionTimeout: number;
  readonly greetingTimeout: number;
  readonly socketTimeout: number;
}

export type SmtpMailerTransportFactory = (options: SmtpTransportOptions) => SmtpTransport;

const CONNECTION_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 30_000;

/**
 * The settings of the connection to the mail server (tasks T017).
 *
 * The connection is encrypted before anything is sent over it: either TLS from the first byte, or
 * `requireTLS`, with which the mail library gives up when the server offers no STARTTLS or the
 * upgrade fails. Without `requireTLS` it would use STARTTLS only when offered, and anyone between
 * the two servers could remove the offer and read a login, or a mail with a reset link.
 * `requireTls: false` switches that off for a server without TLS and is refused together with a
 * login. Certificate checking is never switched off.
 */
export function smtpTransportOptions(options: SmtpMailerOptions): SmtpTransportOptions {
  const hasUser = typeof options.user === 'string' && options.user.length > 0;
  const hasPassword = typeof options.password === 'string' && options.password.length > 0;
  if (hasUser !== hasPassword) {
    throw new RangeError('mail: the SMTP login needs both a user and a password, or neither');
  }
  const withLogin = hasUser && hasPassword;
  const requireTls = options.requireTls !== false;
  if (!requireTls && withLogin) {
    throw new RangeError('mail: a login is never sent without TLS; requireTls: false cannot be used with one');
  }
  return {
    host: options.host,
    port: options.port,
    secure: options.secure,
    ...(requireTls && !options.secure ? { requireTLS: true as const } : {}),
    ...(withLogin ? { auth: { user: options.user as string, pass: options.password as string } } : {}),
    tls: {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      ...(options.trustedCertificate ? { ca: options.trustedCertificate } : {}),
    },
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: CONNECTION_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  };
}

/**
 * A delivery the mail server did not accept. It carries the mail library's error code and nothing
 * else: the library's own message and response can contain the recipient, so they are dropped.
 */
export class MailDeliveryError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`mail: delivery failed (${code})`);
    this.name = 'MailDeliveryError';
    this.code = code;
  }
}

const CODE = /^[A-Z][A-Z0-9_]{0,39}$/;
const COMMAND = /^[A-Z][A-Z -]{0,39}$/;

function failureFields(err: unknown): { code: string; responseCode?: number; command?: string } {
  const source = (typeof err === 'object' && err !== null ? err : {}) as Record<string, unknown>;
  const code = typeof source['code'] === 'string' && CODE.test(source['code']) ? source['code'] : 'unknown';
  const responseCode = source['responseCode'];
  const command = source['command'];
  return {
    code,
    ...(typeof responseCode === 'number' && Number.isInteger(responseCode) && responseCode >= 100 && responseCode <= 599
      ? { responseCode }
      : {}),
    ...(typeof command === 'string' && COMMAND.test(command) ? { command } : {}),
  };
}

const nodemailerTransport: SmtpMailerTransportFactory = (options) => nodemailer.createTransport(options);

/**
 * The SMTP mailer for a real mail server (research R5). A failed delivery is logged as one line
 * with the error's code, the server's reply code and the SMTP command, and rejects with a
 * `MailDeliveryError`, so the caller can let the player ask again (spec FR-031). The login, the
 * recipient and the message never reach the log line or the error.
 */
export function createSmtpMailer(options: SmtpMailerOptions, createTransport: SmtpMailerTransportFactory = nodemailerTransport): Mailer {
  const transport = createTransport(smtpTransportOptions(options));
  return {
    send: async (message) => {
      assertSendable(message);
      try {
        await transport.sendMail({
          from: options.from,
          to: { name: '', address: message.to },
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
      } catch (err) {
        const fields = failureFields(err);
        options.log(JSON.stringify({ level: 'error', msg: 'mail_delivery_failed', ...fields }));
        throw new MailDeliveryError(fields.code);
      }
    },
  };
}

export interface MailerEnvironment extends SmtpMailerOptions {
  /** `NODE_ENV` as the process has it. */
  readonly nodeEnv: string | undefined;
}

export interface SelectedMailer {
  readonly kind: 'smtp' | 'development';
  readonly mailer: Mailer;
}

/**
 * Chooses the mailer. The development mailer (no TLS, no login, for the local Mailpit) is chosen
 * only when `NODE_ENV` is exactly `development` or `test` and neither a login nor TLS is
 * configured. Everything else, an unset or misspelt `NODE_ENV` included, gets the SMTP mailer, so
 * production can never run the development one.
 */
export function createMailerForEnvironment(environment: MailerEnvironment): SelectedMailer {
  const { nodeEnv, ...options } = environment;
  const transportOptions = smtpTransportOptions(options);
  const development = nodeEnv === 'development' || nodeEnv === 'test';
  if (development && !transportOptions.secure && transportOptions.auth === undefined) {
    return { kind: 'development', mailer: createDevMailer({ from: options.from, host: options.host, port: options.port }) };
  }
  return { kind: 'smtp', mailer: createSmtpMailer(options) };
}
