import { describe, expect, it } from 'vitest';
import { createDevMailer, type SmtpTransport, type SmtpTransportFactory } from '../../src/mail/dev.ts';
import { createRecordingMailer, type MailMessage } from '../../src/mail/mailer.ts';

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
        to: 'player@chosen8.example',
        subject: 'Fixture subject',
        text: 'Fixture text',
        html: '<p>Fixture HTML</p>',
      },
    ]);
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
    ['an empty recipient', { ...MESSAGE, to: '' }],
  ])('refuses %s before anything is sent', async (_what, message) => {
    const fake = fakeTransport('ok');
    const mailer = createDevMailer({ from: 'no-reply@chosen8.example' }, fake.factory);
    await expect(mailer.send(message)).rejects.toThrow();
    expect(fake.sent).toEqual([]);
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
