import type { Database } from '@chosen8/db/client';
import { describe, expect, it } from 'vitest';
import { createAccountMail, withAnswerFloor } from '../../src/auth/index.ts';
import type { Mailer, MailMessage } from '../../src/mail/index.ts';
import { newAddressInNotice } from '../../src/mail/index.ts';

// The account mails are started and not waited for (FR-010, FR-031), and what is logged about a
// failed one names neither the address nor the link. No database: the handle lookup is a stub.

/** A database that answers every profile lookup with one handle, or fails. */
function stubDb(handle: string | Error): Database {
  const rows = async () => {
    if (handle instanceof Error) throw handle;
    return [{ handle }];
  };
  return { select: () => ({ from: () => ({ where: rows }) }) } as unknown as Database;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('account mail', () => {
  it('returns before the mail is sent, and builds the page addresses from the site\'s origin', async () => {
    const sent: MailMessage[] = [];
    let release: () => void = () => {};
    const mailer: Mailer = {
      send: async (message) => {
        await new Promise<void>((resolve) => (release = resolve));
        sent.push(message);
      },
    };
    const mail = createAccountMail({ db: stubDb('lumen_fox'), mailer, baseUrl: 'https://play.chosen8.example/', log: () => {} });
    mail.verification({ userId: 'u1', to: 'a@example.test', token: 'tok-1' });
    await settle();
    expect(sent).toEqual([]);
    release();
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('a@example.test');
    expect(sent[0]?.text).toContain('https://play.chosen8.example/verify/tok-1');
    expect(sent[0]?.text).toContain('Hello lumen_fox,');

    const direct: MailMessage[] = [];
    const now = createAccountMail({ db: stubDb('lumen_fox'), mailer: { send: async (message) => void direct.push(message) }, baseUrl: 'https://play.chosen8.example', log: () => {} });
    now.passwordReset({ userId: 'u1', to: 'a@example.test', token: 'tok-2' });
    now.emailChangeNotice({ userId: 'u1', to: 'a@example.test', newEmail: 'b@example.test' });
    await settle();
    expect(direct[0]?.text).toContain('https://play.chosen8.example/reset/tok-2');
    expect(direct[1]?.text).toContain(newAddressInNotice('b@example.test'));
    expect(direct[1]?.text).not.toContain('http');
    // The notice to the owner of an address someone tried to sign up with again: two pages, no token.
    now.accountExists({ userId: 'u1', to: 'a@example.test' });
    await settle();
    expect(direct[2]?.to).toBe('a@example.test');
    expect(direct[2]?.text.match(/https?:\/\/\S+/g)).toEqual(['https://play.chosen8.example/signin', 'https://play.chosen8.example/reset']);
  });

  it('shows the new address in full in the notice to the old one (the one function that decides it)', () => {
    expect(newAddressInNotice('someone.new@example.test')).toBe('someone.new@example.test');
  });

  it.each(['someone@placeholder.invalid', 'abc@anonymous.placeholder.invalid', 'deleted-abc@PLACEHOLDER.INVALID'])('sends nothing to the placeholder %s', async (to) => {
    const sent: MailMessage[] = [];
    const mail = createAccountMail({ db: stubDb('x'), mailer: { send: async (message) => void sent.push(message) }, baseUrl: 'https://play.chosen8.example', log: () => {} });
    mail.verification({ userId: 'u1', to, token: 't' });
    mail.passwordReset({ userId: 'u1', to, token: 't' });
    mail.accountExists({ userId: 'u1', to });
    mail.emailChangeNotice({ userId: 'u1', to, newEmail: 'b@example.test' });
    await settle();
    expect(sent).toEqual([]);
  });

  it('logs a failed mail by its kind and the error\'s name, never the address, the link or the error\'s text', async () => {
    const lines: string[] = [];
    const failing: Mailer = { send: async () => Promise.reject(new RangeError('550 no such user a@example.test at https://play.chosen8.example/verify/tok-secret')) };
    const mail = createAccountMail({ db: stubDb('lumen_fox'), mailer: failing, baseUrl: 'https://play.chosen8.example', log: (line) => lines.push(line) });
    mail.verification({ userId: 'u1', to: 'a@example.test', token: 'tok-secret' });
    // The profile lookup failing ends in the same line.
    const broken = createAccountMail({ db: stubDb(new TypeError('connection to db.internal refused')), mailer: failing, baseUrl: 'https://play.chosen8.example', log: (line) => lines.push(line) });
    broken.passwordReset({ userId: 'u1', to: 'a@example.test', token: 'tok-secret' });
    // A log that throws does not become an unhandled rejection.
    const mute = createAccountMail({ db: stubDb('x'), mailer: failing, baseUrl: 'https://play.chosen8.example', log: () => { throw new Error('log is gone'); } });
    mute.verification({ userId: 'u1', to: 'a@example.test', token: 'tok-secret' });
    await settle();
    // In the order they failed, which is not the order they were started in.
    expect(lines.sort().map((line) => JSON.parse(line) as unknown)).toEqual([
      { level: 'error', msg: 'mail_not_sent', mail: 'password-reset', error: 'TypeError' },
      { level: 'error', msg: 'mail_not_sent', mail: 'verification', error: 'RangeError' },
    ]);
    for (const part of ['example.test', 'tok-secret', 'db.internal', '550']) expect(lines.join('\n')).not.toContain(part);
  });
});

describe('withAnswerFloor', () => {
  const quick = async () => new Response('ok');

  it('holds a POST to a listed path back to the floor, also when the handler fails, and leaves everything else alone', async () => {
    const handler = withAnswerFloor(quick, '/api/auth', ['/request-password-reset'], 150);
    const timed = async (request: Request) => {
      const started = Date.now();
      await handler(request).catch(() => {});
      return Date.now() - started;
    };
    expect(await timed(new Request('http://x.example/api/auth/request-password-reset', { method: 'POST' }))).toBeGreaterThanOrEqual(145);
    expect(await timed(new Request('http://x.example/api/auth/request-password-reset/', { method: 'POST' }))).toBeGreaterThanOrEqual(145);
    expect(await timed(new Request('http://x.example/api/auth/request-password-reset'))).toBeLessThan(100);
    expect(await timed(new Request('http://x.example/api/auth/sign-in/email', { method: 'POST' }))).toBeLessThan(100);

    const failing = withAnswerFloor(async () => Promise.reject(new Error('down')), '/api/auth', ['/request-password-reset'], 150);
    const started = Date.now();
    await expect(failing(new Request('http://x.example/api/auth/request-password-reset', { method: 'POST' }))).rejects.toThrow('down');
    expect(Date.now() - started).toBeGreaterThanOrEqual(145);
  });
});
