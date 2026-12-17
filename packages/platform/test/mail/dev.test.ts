import { describe, expect, it } from 'vitest';
import { createDevMailer, type SmtpTransport, type SmtpTransportFactory } from '../../src/mail/dev.ts';
import { assertSendable, isOneAddress, type MailMessage } from '../../src/mail/mailer.ts';
import { createRecordingMailer } from '../../src/testing/index.ts';

const NUL = String.fromCharCode(0);
const RTL_OVERRIDE = String.fromCharCode(0x202e);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);

const MESSAGE: MailMessage = {
  to: 'player@chosen8.example',
  subject: 'Fixture subject',
  text: 'Fixture text',
  html: '<p>Fixture HTML</p>',
};

function fakeTransport(result: 'ok' | Error): {
  factory: SmtpTransportFactory;
  options: unknown[];
  sent: unknown[];
} {
  const options: unknown[] = [];
  const sent: unknown[] = [];
  const transport: SmtpTransport = {
    sendMail: async (mail) => {
      sent.push(mail);
      if (result !== 'ok') throw result;
      return {};
    },
  };
  return {
    options,
    sent,
    factory: (transportOptions) => {
      options.push(transportOptions);
      return transport;
    },
  };
}

describe('development mailer (research R5: sends to the local Mailpit)', () => {
  it('connects to Mailpit on the loopback address by default, without TLS and without a login', () => {
    const fake = fakeTransport('ok');
    createDevMailer({ from: 'CHOSEN8 <no-reply@chosen8.example>' }, fake.factory);
    expect(fake.options).toEqual([
      { host: '127.0.0.1', port: 1025, secure: false, ignoreTLS: true, connectionTimeout: 5000 },
    ]);
  });

  it('takes another host and port, for the server inside the development stack', () => {
    const fake = fakeTransport('ok');
    createDevMailer({ from: 'no-reply@chosen8.example', host: 'mailpit', port: 2525 }, fake.factory);
    expect(fake.options).toEqual([{ host: 'mailpit', port: 2525, secure: false, ignoreTLS: true, connectionTimeout: 5000 }]);
  });

  it('sends the message with the configured sender and both parts', async () => {
    const fake = fakeTransport('ok');
    const mailer = createDevMailer({ from: 'CHOSEN8 <no-reply@chosen8.example>' }, fake.factory);
    await mailer.send(MESSAGE);
    expect(fake.sent).toEqual([
      {
        from: 'CHOSEN8 <no-reply@chosen8.example>',
        to: { name: '', address: 'player@chosen8.example' },
        subject: 'Fixture subject',
        text: 'Fixture text',
        html: '<p>Fixture HTML</p>',
      },
    ]);
  });

  it('hands the recipient over as an address object, so the mail library parses nothing', async () => {
    const fake = fakeTransport('ok');
    const mailer = createDevMailer({ from: 'no-reply@chosen8.example' }, fake.factory);
    await mailer.send({ ...MESSAGE, to: `o'brien+tag@chosen8.example` });
    const sent = fake.sent[0] as { to: unknown };
    expect(sent.to).toEqual({ name: '', address: `o'brien+tag@chosen8.example` });
    expect(typeof sent.to).toBe('object');
  });

  it('rejects when the message was not accepted, so the caller can log it and offer a resend (spec FR-031)', async () => {
    const fake = fakeTransport(new Error('connection refused (fixture)'));
    const mailer = createDevMailer({ from: 'no-reply@chosen8.example' }, fake.factory);
    await expect(mailer.send(MESSAGE)).rejects.toThrow('connection refused (fixture)');
  });

  it.each([
    ['a recipient with a line break', { ...MESSAGE, to: 'player@chosen8.example\nBcc: other@chosen8.example' }],
    ['a subject with a line break', { ...MESSAGE, subject: 'Fixture\r\nBcc: other@chosen8.example' }],
    ['several recipients', { ...MESSAGE, to: 'a@chosen8.example, b@chosen8.example' }],
    ['several recipients without a space', { ...MESSAGE, to: 'a@chosen8.example,b@chosen8.example' }],
    ['several recipients with a semicolon', { ...MESSAGE, to: 'a@chosen8.example;b@chosen8.example' }],
    ['a recipient with a NUL', { ...MESSAGE, to: `player@chosen8.example${NUL}` }],
    ['a recipient with a NUL inside', { ...MESSAGE, to: `pla${NUL}yer@chosen8.example` }],
    ['a second address in angle brackets', { ...MESSAGE, to: 'victim@chosen8.example<other@chosen8.example>' }],
    ['a display name', { ...MESSAGE, to: 'Victim <other@chosen8.example>' }],
    ['a comment', { ...MESSAGE, to: 'player@chosen8.example(c)' }],
    ['a comment in front', { ...MESSAGE, to: '(c)player@chosen8.example' }],
    ['a group', { ...MESSAGE, to: 'grp:other@chosen8.example;' }],
    ['a group without the semicolon', { ...MESSAGE, to: 'grp:other@chosen8.example' }],
    ['a quoted part', { ...MESSAGE, to: '"player"@chosen8.example' }],
    ['a second @', { ...MESSAGE, to: 'player@other@chosen8.example' }],
    ['a backslash', { ...MESSAGE, to: 'pla\\yer@chosen8.example' }],
    ['no local part', { ...MESSAGE, to: '@chosen8.example' }],
    ['no domain', { ...MESSAGE, to: 'player@' }],
    ['a right-to-left override in the recipient', { ...MESSAGE, to: `player${RTL_OVERRIDE}@chosen8.example` }],
    ['a right-to-left override in the subject', { ...MESSAGE, subject: `Fixture ${RTL_OVERRIDE}subject` }],
    ['a zero-width space in the subject', { ...MESSAGE, subject: `Fixture${ZERO_WIDTH_SPACE}subject` }],
    ['a NUL in the subject', { ...MESSAGE, subject: `Fixture${NUL}subject` }],
    ['an empty subject', { ...MESSAGE, subject: '' }],
    ['an empty recipient', { ...MESSAGE, to: '' }],
  ])('refuses %s before anything is sent', async (_what, message) => {
    const fake = fakeTransport('ok');
    const mailer = createDevMailer({ from: 'no-reply@chosen8.example' }, fake.factory);
    await expect(mailer.send(message)).rejects.toThrow();
    expect(fake.sent).toEqual([]);
  });
});

describe('one address', () => {
  it.each(['player@chosen8.example', 'first.last+tag@mail.chosen8.example', `o'brien@chosen8.example`, 'a_b-c@chosen8.example'])(
    'accepts %s',
    (address) => {
      expect(isOneAddress(address)).toBe(true);
      expect(() => assertSendable({ ...MESSAGE, to: address })).not.toThrow();
    },
  );

  it('refuses values that are not strings', () => {
    for (const value of [undefined, null, 42, {}, ['a@chosen8.example']]) {
      expect(isOneAddress(value as unknown as string)).toBe(false);
    }
  });
});

describe('recording mailer (for tests)', () => {
  it('keeps what was sent, in order, and sends nothing anywhere', async () => {
    const mailer = createRecordingMailer();
    await mailer.send(MESSAGE);
    await mailer.send({ ...MESSAGE, subject: 'Second' });
    expect(mailer.sent.map((message) => message.subject)).toEqual(['Fixture subject', 'Second']);
    expect(mailer.sent[0]).toEqual(MESSAGE);
  });

  it('applies the same checks as a real mailer', async () => {
    const mailer = createRecordingMailer();
    await expect(mailer.send({ ...MESSAGE, to: 'a@chosen8.example\nBcc: b@chosen8.example' })).rejects.toThrow();
    expect(mailer.sent).toEqual([]);
  });
});
