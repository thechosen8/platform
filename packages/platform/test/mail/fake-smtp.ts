import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, createServer as createTlsServer, TLSSocket } from 'node:tls';

// A mail server for tests that writes down every line a client sends and whether the connection
// was encrypted at that moment. That record is the proof for "the login is never sent in clear".

export interface Certificate {
  readonly key: string;
  readonly cert: string;
}

/** A self-signed certificate for 127.0.0.1, made with the openssl command in a temp folder that is removed at once. */
export function makeCertificate(): Certificate | null {
  const dir = mkdtempSync(join(tmpdir(), 'chosen8-smtp-cert-'));
  try {
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
      { stdio: 'ignore', timeout: 20_000 },
    );
    return { key: readFileSync(join(dir, 'key.pem'), 'utf8'), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type FakeSmtpMode =
  /** No TLS at all, and it still advertises AUTH: the worst case for a client. */
  | { readonly kind: 'plain' }
  /** Offers STARTTLS and takes a login only after it. */
  | { readonly kind: 'starttls'; readonly certificate: Certificate }
  /** TLS from the first byte. */
  | { readonly kind: 'implicit'; readonly certificate: Certificate };

export interface ReceivedLine {
  readonly line: string;
  readonly encrypted: boolean;
}

export interface FakeSmtpServer {
  readonly port: number;
  /** Every command line received, in order. Message content is not kept. */
  readonly lines: readonly ReceivedLine[];
  /** Envelopes of accepted messages. */
  readonly accepted: ReadonlyArray<{ readonly from: string; readonly to: string; readonly authenticatedAs: string | null }>;
  close(): Promise<void>;
}

export interface FakeSmtpOptions {
  readonly mode: FakeSmtpMode;
  /** The only login accepted. Without it the server takes mail without a login. */
  readonly login?: { readonly user: string; readonly password: string };
}

export async function startFakeSmtp(options: FakeSmtpOptions): Promise<FakeSmtpServer> {
  const lines: ReceivedLine[] = [];
  const accepted: Array<{ from: string; to: string; authenticatedAs: string | null }> = [];
  const sockets = new Set<Socket>();

  const serve = (socket: Socket, encrypted: boolean, greet: boolean): void => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffer = '';
    let inData = false;
    let authenticatedAs: string | null = null;
    let pendingLoginUser: string | null | undefined;
    let from = '';
    let to = '';
    const say = (text: string): void => void socket.write(`${text}\r\n`);
    const checkLogin = (user: string, password: string): void => {
      if (options.login && user === options.login.user && password === options.login.password) {
        authenticatedAs = user;
        say('235 2.7.0 accepted');
      } else {
        say('535 5.7.8 denied');
      }
    };
    if (greet) say('220 fake.chosen8.example ESMTP');

    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            accepted.push({ from, to, authenticatedAs });
            say('250 2.0.0 accepted');
          }
          continue;
        }
        lines.push({ line, encrypted });
        const upper = line.toUpperCase();
        if (pendingLoginUser !== undefined) {
          // AUTH LOGIN: the user name, then the password, each in base64.
          const value = Buffer.from(line, 'base64').toString('utf8');
          if (pendingLoginUser === null) {
            pendingLoginUser = value;
            say('334 UGFzc3dvcmQ6');
          } else {
            const user = pendingLoginUser;
            pendingLoginUser = undefined;
            checkLogin(user, value);
          }
        } else if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          const offers = ['250-fake.chosen8.example'];
          if (options.mode.kind === 'starttls' && !encrypted) offers.push('250-STARTTLS');
          if (options.mode.kind === 'plain' || encrypted) offers.push('250-AUTH PLAIN LOGIN');
          offers.push('250 SIZE 1048576');
          say(offers.join('\r\n'));
        } else if (upper === 'STARTTLS') {
          if (options.mode.kind !== 'starttls' || encrypted) {
            say('502 5.5.1 not available');
            continue;
          }
          say('220 2.0.0 go ahead');
          socket.removeListener('data', onData);
          const secure = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(options.mode.certificate) });
          secure.on('error', () => {});
          serve(secure, true, false);
          return;
        } else if (upper.startsWith('AUTH PLAIN')) {
          const [, user = '', password = ''] = Buffer.from(line.slice('AUTH PLAIN '.length), 'base64').toString('utf8').split('\0');
          checkLogin(user, password);
        } else if (upper.startsWith('AUTH LOGIN')) {
          const inline = line.slice('AUTH LOGIN'.length).trim();
          if (inline.length > 0) {
            pendingLoginUser = Buffer.from(inline, 'base64').toString('utf8');
            say('334 UGFzc3dvcmQ6');
          } else {
            pendingLoginUser = null;
            say('334 VXNlcm5hbWU6');
          }
        } else if (upper.startsWith('MAIL FROM:')) {
          if (options.login && authenticatedAs === null) {
            say('530 5.7.0 authentication required');
            continue;
          }
          from = line.slice('MAIL FROM:'.length).replace(/[<>]/g, '').split(' ')[0] ?? '';
          say('250 2.1.0 ok');
        } else if (upper.startsWith('RCPT TO:')) {
          to = line.slice('RCPT TO:'.length).replace(/[<>]/g, '').split(' ')[0] ?? '';
          say('250 2.1.5 ok');
        } else if (upper === 'DATA') {
          inData = true;
          say('354 go ahead');
        } else if (upper === 'QUIT') {
          say('221 2.0.0 bye');
          socket.end();
        } else if (upper === 'RSET' || upper === 'NOOP') {
          say('250 2.0.0 ok');
        } else {
          say('502 5.5.1 not implemented');
        }
      }
    };
    socket.on('data', onData);
  };

  const server: Server =
    options.mode.kind === 'implicit'
      ? createTlsServer({ key: options.mode.certificate.key, cert: options.mode.certificate.cert }, (socket) => serve(socket, true, true))
      : createServer((socket) => serve(socket, false, true));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fake SMTP server has no port');

  return {
    port: address.port,
    lines,
    accepted,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
