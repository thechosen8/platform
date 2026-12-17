import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runProbe, selectedRuntimes } from './run-probe.ts';

// The SMTP mailer against a real mail server (Mailpit) that has a certificate and asks for a
// login, on both runtimes. Runs only when such a server is up; specs/003-accounts-profiles/
// research.md (wave 2, T017) has the two docker commands. CI has no mail server, so there the
// same cases run against the recording server of smtp.wire.test.ts.
//
//   MAILPIT_TLS_CA=<cert.pem> MAILPIT_TLS_USER=<user> MAILPIT_TLS_PASSWORD=<password>
//   MAILPIT_STARTTLS_PORT=<port> MAILPIT_STARTTLS_API_URL=http://127.0.0.1:<port>
//   MAILPIT_IMPLICIT_PORT=<port> MAILPIT_IMPLICIT_API_URL=http://127.0.0.1:<port>

const caPath = process.env['MAILPIT_TLS_CA'];
const user = process.env['MAILPIT_TLS_USER'];
const password = process.env['MAILPIT_TLS_PASSWORD'];
const hasLogin = Boolean(caPath && user && password);

const servers = [
  { name: 'STARTTLS required', secure: false, port: Number(process.env['MAILPIT_STARTTLS_PORT'] ?? ''), api: process.env['MAILPIT_STARTTLS_API_URL'] },
  { name: 'TLS from the first byte', secure: true, port: Number(process.env['MAILPIT_IMPLICIT_PORT'] ?? ''), api: process.env['MAILPIT_IMPLICIT_API_URL'] },
];

for (const server of servers) {
  const ready = hasLogin && Number.isInteger(server.port) && server.port > 0 && Boolean(server.api);
  describe.skipIf(!ready)(`SMTP mailer against Mailpit with a login, ${server.name}`, () => {
    for (const runtime of selectedRuntimes()) {
      it(`delivers on ${runtime}`, async () => {
        const to = `tls-${runtime}-${Date.now()}@chosen8.example`;
        const result = await runProbe(runtime, {
          options: {
            from: 'CHOSEN8 <no-reply@chosen8.example>',
            host: '127.0.0.1',
            port: server.port,
            secure: server.secure,
            user: user ?? '',
            password: password ?? '',
            trustedCertificate: readFileSync(caPath ?? '', 'utf8'),
          },
          to,
          subject: `TLS probe ${runtime}`,
        });
        expect(result).toMatchObject({ runtime, ok: true, logs: [] });
        expect(result.output).not.toContain(password);

        const search = await fetch(`${server.api}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
        const found = ((await search.json()) as { messages: Array<{ ID: string; Subject: string }> }).messages;
        expect(found.map((message) => message.Subject)).toEqual([`TLS probe ${runtime}`]);
        await fetch(`${server.api}/api/v1/messages`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ IDs: found.map((message) => message.ID) }),
        });
      }, 40_000);

      it(`is refused with a wrong password on ${runtime}, and nothing is delivered`, async () => {
        const to = `tls-wrong-${runtime}-${Date.now()}@chosen8.example`;
        const result = await runProbe(runtime, {
          options: {
            from: 'CHOSEN8 <no-reply@chosen8.example>',
            host: '127.0.0.1',
            port: server.port,
            secure: server.secure,
            user: user ?? '',
            password: 'fixture-wrong-password-9',
            trustedCertificate: readFileSync(caPath ?? '', 'utf8'),
          },
          to,
          subject: 'TLS probe wrong password',
        });
        expect(result.ok).toBe(false);
        const search = await fetch(`${server.api}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
        expect(((await search.json()) as { messages: unknown[] }).messages).toEqual([]);
      }, 40_000);
    }
  });
}
