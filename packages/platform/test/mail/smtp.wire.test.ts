import { afterEach, describe, expect, it } from 'vitest';
import { makeCertificate, startFakeSmtp, type FakeSmtpServer } from './fake-smtp.ts';
import { runProbe, selectedRuntimes } from './run-probe.ts';

// T017 on the wire, on both runtimes: the SMTP mailer runs in a Node and in a Bun process against
// a mail server that writes down every command and whether the connection was encrypted. No
// container is needed, so this also runs in CI.

const LOGIN = { user: 'fixture-mailer', password: 'fixture-smtp-password-7' };
const PLAIN_BASE64 = Buffer.from(`\0${LOGIN.user}\0${LOGIN.password}`).toString('base64');
const FROM = 'CHOSEN8 <no-reply@chosen8.example>';

const certificate = makeCertificate();
const needsCertificate = certificate === null && process.env['CI'] !== 'true';
if (certificate === null && process.env['CI'] === 'true') {
  throw new Error('openssl is needed to make the test certificate');
}

function loginLines(server: FakeSmtpServer) {
  return server.lines.filter(({ line }) => /^AUTH\b/i.test(line) || line.includes(PLAIN_BASE64));
}

function noSecretIn(text: string): void {
  for (const secret of [LOGIN.password, PLAIN_BASE64, Buffer.from(LOGIN.password).toString('base64')]) {
    expect(text).not.toContain(secret);
  }
}

describe('the SMTP mailer on the wire (T017)', () => {
  let server: FakeSmtpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  for (const runtime of selectedRuntimes()) {
    describe(runtime, () => {
      it('with a login, against a server that offers no STARTTLS: nothing is sent, and the login never leaves', async () => {
        server = await startFakeSmtp({ mode: { kind: 'plain' }, login: LOGIN });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: false, ...LOGIN },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result.runtime).toBe(runtime);
        expect(result.ok).toBe(false);
        expect(server.accepted).toEqual([]);
        expect(loginLines(server)).toEqual([]);
        // It did reach the server, so the refusal is the mailer's and not a dead port.
        expect(server.lines.some(({ line }) => /^EHLO/i.test(line))).toBe(true);
        expect(server.lines.every(({ line }) => !/^(MAIL|RCPT|DATA)/i.test(line))).toBe(true);
        expect(result.logs).toHaveLength(1);
        expect(JSON.parse(result.logs[0] ?? '{}')).toMatchObject({ level: 'error', msg: 'mail_delivery_failed' });
        noSecretIn(result.output);
      }, 40_000);

      it.skipIf(needsCertificate)('with a login over STARTTLS: the login and the message go only after the upgrade', async () => {
        if (certificate === null) throw new Error('no certificate');
        server = await startFakeSmtp({ mode: { kind: 'starttls', certificate }, login: LOGIN });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: false, ...LOGIN, trustedCertificate: certificate.cert },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result).toMatchObject({ runtime, ok: true, logs: [] });
        expect(server.accepted).toEqual([{ from: 'no-reply@chosen8.example', to: 'player@chosen8.example', authenticatedAs: LOGIN.user }]);
        expect(loginLines(server).length).toBeGreaterThan(0);
        expect(loginLines(server).every(({ encrypted }) => encrypted)).toBe(true);
        const clear = server.lines.filter(({ encrypted }) => !encrypted).map(({ line }) => line.split(' ')[0]?.toUpperCase());
        expect(clear).toEqual(['EHLO', 'STARTTLS']);
        noSecretIn(result.output);
      }, 40_000);

      it.skipIf(needsCertificate)('with a login and TLS from the first byte (port 465 style): delivered, everything encrypted', async () => {
        if (certificate === null) throw new Error('no certificate');
        server = await startFakeSmtp({ mode: { kind: 'implicit', certificate }, login: LOGIN });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: true, ...LOGIN, trustedCertificate: certificate.cert },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result).toMatchObject({ runtime, ok: true, logs: [] });
        expect(server.accepted).toHaveLength(1);
        expect(server.accepted[0]?.authenticatedAs).toBe(LOGIN.user);
        expect(server.lines.every(({ encrypted }) => encrypted)).toBe(true);
      }, 40_000);

      it.skipIf(needsCertificate)('refuses a certificate it was not told to trust, and sends no login', async () => {
        if (certificate === null) throw new Error('no certificate');
        server = await startFakeSmtp({ mode: { kind: 'starttls', certificate }, login: LOGIN });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: false, ...LOGIN },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result.ok).toBe(false);
        expect(server.accepted).toEqual([]);
        expect(loginLines(server)).toEqual([]);
        noSecretIn(result.output);
      }, 40_000);

      it('with a wrong password: refused by the server, logged without the password', async () => {
        if (certificate === null) return;
        server = await startFakeSmtp({ mode: { kind: 'implicit', certificate }, login: LOGIN });
        const wrong = 'fixture-wrong-password-9';
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: true, user: LOGIN.user, password: wrong, trustedCertificate: certificate.cert },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result).toMatchObject({ ok: false, code: 'EAUTH' });
        expect(server.accepted).toEqual([]);
        expect(result.output).not.toContain(wrong);
      }, 40_000);

      it('without a login, against a server that offers no STARTTLS: nothing is sent (finding 5)', async () => {
        server = await startFakeSmtp({ mode: { kind: 'plain' } });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: false },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result.runtime).toBe(runtime);
        expect(result.ok).toBe(false);
        expect(server.accepted).toEqual([]);
        expect(server.lines.some(({ line }) => /^EHLO/i.test(line))).toBe(true);
        expect(server.lines.every(({ line }) => !/^(MAIL|RCPT|DATA)/i.test(line))).toBe(true);
        expect(result.logs).toHaveLength(1);
      }, 40_000);

      it.skipIf(needsCertificate)('without a login over STARTTLS: the message goes only after the upgrade', async () => {
        if (certificate === null) throw new Error('no certificate');
        server = await startFakeSmtp({ mode: { kind: 'starttls', certificate } });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: false, trustedCertificate: certificate.cert },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result).toMatchObject({ runtime, ok: true, logs: [] });
        expect(server.accepted).toHaveLength(1);
        const clear = server.lines.filter(({ encrypted }) => !encrypted).map(({ line }) => line.split(' ')[0]?.toUpperCase());
        expect(clear).toEqual(['EHLO', 'STARTTLS']);
      }, 40_000);

      it('without a login and with requireTls: false, against a server without TLS (the development Mailpit): delivered in clear', async () => {
        server = await startFakeSmtp({ mode: { kind: 'plain' } });
        const result = await runProbe(runtime, {
          options: { from: FROM, host: '127.0.0.1', port: server.port, secure: false, requireTls: false },
          to: 'player@chosen8.example',
          subject: 'Wire probe',
        });

        expect(result).toMatchObject({ runtime, ok: true });
        expect(server.accepted).toEqual([{ from: 'no-reply@chosen8.example', to: 'player@chosen8.example', authenticatedAs: null }]);
        expect(loginLines(server)).toEqual([]);
      }, 40_000);
    });
  }
});
