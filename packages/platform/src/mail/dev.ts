import nodemailer from 'nodemailer';
import { assertSendable, type Mailer } from './mailer.ts';

/** The part of a mail transport the mailer uses. */
export interface SmtpTransport {
  sendMail(mail: {
    readonly from: string;
    /** As an object, so the mail library takes the address as it is and parses nothing out of it. */
    readonly to: { readonly name: string; readonly address: string };
    readonly subject: string;
    readonly text: string;
    readonly html: string;
  }): Promise<unknown>;
}

export interface DevTransportOptions {
  readonly host: string;
  readonly port: number;
  readonly secure: false;
  readonly ignoreTLS: true;
  readonly connectionTimeout: number;
}

export type SmtpTransportFactory = (options: DevTransportOptions) => SmtpTransport;

export interface DevMailerOptions {
  /** Sender of every message: an address, or `Name <address>`. */
  readonly from: string;
  /** Where Mailpit listens for SMTP. `127.0.0.1` outside the stack, `mailpit` inside it. */
  readonly host?: string | undefined;
  /** 1025, Mailpit's SMTP port, unless given. */
  readonly port?: number | undefined;
}

const CONNECTION_TIMEOUT_MS = 5000;

const nodemailerTransport: SmtpTransportFactory = (options) => nodemailer.createTransport(options);

/**
 * The development mailer: plain SMTP to the local Mailpit (deploy/compose.dev.yaml), which keeps
 * every message and delivers none. No TLS and no login, so it is of no use against a real mail
 * server; production uses the SMTP mailer (tasks T017).
 */
export function createDevMailer(options: DevMailerOptions, createTransport: SmtpTransportFactory = nodemailerTransport): Mailer {
  const transport = createTransport({
    host: options.host ?? '127.0.0.1',
    port: options.port ?? 1025,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
  });
  return {
    send: async (message) => {
      assertSendable(message);
      await transport.sendMail({
        from: options.from,
        to: { name: '', address: message.to },
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
}
