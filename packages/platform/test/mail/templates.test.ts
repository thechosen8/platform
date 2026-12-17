import { describe, expect, it } from 'vitest';
import {
  accountExistsMail,
  emailChangeNoticeMail,
  passwordResetMail,
  verifyEmailMail,
  type MailContent,
} from '../../src/mail/templates.ts';

const VERIFY_URL = 'https://play.chosen8.example/verify/fixture-token-abc';
const RESET_URL = 'https://play.chosen8.example/reset/fixture-token-def';
const SIGN_IN_PAGE = 'https://play.chosen8.example/signin';
const RESET_PAGE = 'https://play.chosen8.example/reset';

const MARKUP_HANDLE = '<img src=x onerror=alert(1)>';
const MARKUP_ADDRESS = '"<script>alert(1)</script>"@chosen8.example';
const RTL_OVERRIDE = String.fromCharCode(0x202e);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const ZERO_WIDTH_JOINER = String.fromCharCode(0x200d);
const SOFT_HYPHEN = String.fromCharCode(0xad);
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

function all(): Array<[string, MailContent]> {
  return [
    ['verify', verifyEmailMail({ handle: 'lumen_fox', verifyUrl: VERIFY_URL })],
    ['reset', passwordResetMail({ handle: 'lumen_fox', resetUrl: RESET_URL })],
    ['email change', emailChangeNoticeMail({ handle: 'lumen_fox', newEmail: 'new-address@chosen8.example' })],
    ['account exists', accountExistsMail({ handle: 'lumen_fox', signInUrl: SIGN_IN_PAGE, resetUrl: RESET_PAGE })],
  ];
}

describe('mail templates: both parts, complete and self-contained (research R5)', () => {
  it.each(all())('%s: has a subject, a plain-text part and an HTML part', (_name, mail) => {
    expect(mail.subject.length).toBeGreaterThan(5);
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text.length).toBeGreaterThan(40);
    expect(mail.text).not.toMatch(/<[a-z!/]/i);
    expect(mail.html.startsWith('<!doctype html>')).toBe(true);
    expect(mail.html).toContain('<html lang="en">');
    expect(mail.html.trimEnd().endsWith('</html>')).toBe(true);
  });

  it.each(all())('%s: loads nothing from outside and runs nothing', (_name, mail) => {
    expect(mail.html).not.toMatch(/<img|<script|<link|<iframe|<form|<object|<style|@import|url\(|\son[a-z]+=/i);
    expect(mail.html).not.toMatch(/src=/i);
  });

  it.each(all())('%s: greets the player by handle in both parts', (_name, mail) => {
    expect(mail.text).toContain('lumen_fox');
    expect(mail.html).toContain('lumen_fox');
  });

  it.each(all())('%s: never puts anything supplied from outside into the subject', (_name, mail) => {
    expect(mail.subject).not.toContain('lumen_fox');
    expect(mail.subject).not.toContain('chosen8.example');
  });
});

describe('verification mail (spec FR-008)', () => {
  const mail = verifyEmailMail({ handle: 'lumen_fox', verifyUrl: VERIFY_URL });

  it('carries the link in both parts and says it lasts 24 hours', () => {
    expect(mail.text).toContain(VERIFY_URL);
    expect(mail.html).toContain(`href="${VERIFY_URL}"`);
    expect(mail.text).toContain('24 hours');
    expect(mail.html).toContain('24 hours');
  });

  it('tells someone who did not sign up that they can ignore it', () => {
    expect(mail.text).toMatch(/ignore/i);
    expect(mail.html).toMatch(/ignore/i);
  });
});

describe('password reset mail (spec FR-009)', () => {
  const mail = passwordResetMail({ handle: 'lumen_fox', resetUrl: RESET_URL });

  it('carries the link in both parts and says it lasts 1 hour and works once', () => {
    expect(mail.text).toContain(RESET_URL);
    expect(mail.html).toContain(`href="${RESET_URL}"`);
    expect(mail.text).toContain('1 hour');
    expect(mail.html).toContain('1 hour');
    expect(mail.text).toMatch(/once/);
  });

  it('tells someone who did not ask that nothing changes if they ignore it', () => {
    expect(mail.text).toMatch(/ignore/i);
    expect(mail.html).toMatch(/ignore/i);
  });
});

describe('email-change notice to the old address (spec edge case, FR-008)', () => {
  const mail = emailChangeNoticeMail({ handle: 'lumen_fox', newEmail: 'new-address@chosen8.example' });

  it('names the new address and says the change waits for its confirmation', () => {
    expect(mail.text).toContain('new-address@chosen8.example');
    expect(mail.html).toContain('new-address@chosen8.example');
    expect(mail.text).toMatch(/confirm/i);
  });

  it('carries no link: there is nothing to click in a notice', () => {
    expect(mail.html).not.toContain('href=');
    expect(mail.text).not.toMatch(/https?:\/\//);
  });

  it('says what to do if the player did not ask for it', () => {
    expect(mail.text).toMatch(/password/i);
    expect(mail.html).toMatch(/password/i);
  });
});

describe('notice to the owner of an address someone tried to sign up with again (review of PR #38, finding 7)', () => {
  const mail = accountExistsMail({ handle: 'lumen_fox', signInUrl: SIGN_IN_PAGE, resetUrl: RESET_PAGE });

  it('says that an account exists, that nothing changed, and what the owner can do', () => {
    expect(mail.subject).toMatch(/already have/i);
    expect(mail.text).toMatch(/no new account was made/i);
    expect(mail.text).toMatch(/sign in/i);
    expect(mail.text).toMatch(/new one/i);
    expect(mail.text).toMatch(/ignore/i);
  });

  it('names the sign-in page and the reset page and nothing else: no link that does anything by being opened', () => {
    const inText = mail.text.match(/https?:\/\/\S+/g) ?? [];
    expect(inText).toEqual([SIGN_IN_PAGE, RESET_PAGE]);
    const inHtml = [...mail.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    expect(inHtml).toEqual([SIGN_IN_PAGE, RESET_PAGE]);
    for (const url of [...inText, ...inHtml]) expect(url).not.toMatch(/[?#]/);
    expect(`${mail.text}${mail.html}`).not.toMatch(/token|\/verify\//i);
  });

  it('refuses an address that is no whole web address', () => {
    expect(() => accountExistsMail({ handle: 'x', signInUrl: 'javascript:alert(1)', resetUrl: RESET_PAGE })).toThrow(RangeError);
    expect(() => accountExistsMail({ handle: 'x', signInUrl: SIGN_IN_PAGE, resetUrl: '/reset' })).toThrow(RangeError);
  });
});

describe('mail templates escape whatever a player supplied', () => {
  it.each([
    ['verify', verifyEmailMail({ handle: MARKUP_HANDLE, verifyUrl: VERIFY_URL })],
    ['reset', passwordResetMail({ handle: MARKUP_HANDLE, resetUrl: RESET_URL })],
    ['email change', emailChangeNoticeMail({ handle: MARKUP_HANDLE, newEmail: 'new-address@chosen8.example' })],
    ['account exists', accountExistsMail({ handle: MARKUP_HANDLE, signInUrl: SIGN_IN_PAGE, resetUrl: RESET_PAGE })],
  ])('%s: a handle containing markup arrives as text, not as an element', (_name, mail) => {
    expect(mail.html).not.toContain('<img');
    expect(mail.html).not.toMatch(/<[^>]*onerror/i);
    expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    // The plain-text part is not HTML: it shows the handle as it is.
    expect(mail.text).toContain(MARKUP_HANDLE);
  });

  it('escapes what an address may contain', () => {
    const mail = emailChangeNoticeMail({ handle: 'lumen_fox', newEmail: `o'brien&co@chosen8.example` });
    expect(mail.html).toContain('o&#39;brien&amp;co@chosen8.example');
    expect(mail.html).not.toContain(`o'brien&co`);
    expect(mail.text).toContain(`o'brien&co@chosen8.example`);
  });

  it.each([
    ['markup and quotes', MARKUP_ADDRESS],
    ['a display name', 'Someone <new-address@chosen8.example>'],
    ['a second address in angle brackets', 'victim@chosen8.example<other@chosen8.example>'],
    ['a comment', 'new-address@chosen8.example(c)'],
    ['a second @', 'a@b@chosen8.example'],
    ['two addresses', 'a@chosen8.example,b@chosen8.example'],
    ['a space', 'new address@chosen8.example'],
    ['a line break', 'a@chosen8.example\nBcc: b@chosen8.example'],
    ['a right-to-left override', `new${RTL_OVERRIDE}address@chosen8.example`],
    ['no @', 'new-address'],
    ['nothing', ''],
  ])('refuses to write a notice about a new address with %s', (_what, newEmail) => {
    expect(() => emailChangeNoticeMail({ handle: 'lumen_fox', newEmail })).toThrow();
  });

  it('removes invisible format characters from a handle, in both parts', () => {
    const handle = `lu${ZERO_WIDTH_SPACE}men${RTL_OVERRIDE}_f${ZERO_WIDTH_JOINER}o${SOFT_HYPHEN}x${BYTE_ORDER_MARK}`;
    for (const mail of [
      verifyEmailMail({ handle, verifyUrl: VERIFY_URL }),
      passwordResetMail({ handle, resetUrl: RESET_URL }),
      emailChangeNoticeMail({ handle, newEmail: 'new-address@chosen8.example' }),
    ]) {
      expect(mail.text).toContain('Hello lumen_fox,');
      expect(mail.html).toContain('Hello lumen_fox,');
      expect(mail.text + mail.html).not.toMatch(/\p{Cf}/u);
    }
  });

  it('refuses a link that is not a valid address even though it starts like one', () => {
    for (const url of ['https://', 'http://:80', 'https://%zz/verify']) {
      expect(() => verifyEmailMail({ handle: 'lumen_fox', verifyUrl: url }), url).toThrow();
    }
  });

  it('escapes ampersands, quotes and apostrophes too', () => {
    const mail = verifyEmailMail({ handle: `a&b"c'd`, verifyUrl: VERIFY_URL });
    expect(mail.html).toContain('a&amp;b&quot;c&#39;d');
  });

  it('escapes the link inside the attribute and in the visible text', () => {
    const url = 'https://play.chosen8.example/verify/t?a=1&b="><script>alert(1)</script>';
    const mail = verifyEmailMail({ handle: 'lumen_fox', verifyUrl: url });
    expect(mail.html).not.toContain('<script');
    expect(mail.html).not.toContain('b="><');
    expect(mail.html).toContain('a=1&amp;b=');
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '//chosen8.example/verify/x',
    '/verify/x',
    'play.chosen8.example/verify/x',
    ' https://play.chosen8.example/verify/x',
    'https://play.chosen8.example/verify/x\nhttps://other.example/',
    '',
  ])('refuses the link %j: only a whole http or https address is sent', (url) => {
    expect(() => verifyEmailMail({ handle: 'lumen_fox', verifyUrl: url })).toThrow();
    expect(() => passwordResetMail({ handle: 'lumen_fox', resetUrl: url })).toThrow();
  });

  it('keeps line breaks and other control characters in a handle or address from adding lines of their own', () => {
    const handle = 'lumen\r\nYour account is locked. Go to https://other.example/';
    const mail = verifyEmailMail({ handle, verifyUrl: VERIFY_URL });
    const greeting = mail.text.split('\n')[0] ?? '';
    expect(greeting).toContain('lumen');
    expect(greeting).toContain('Your account is locked.');
    expect(mail.text.split('\n').filter((line) => line.startsWith('Your account is locked'))).toHaveLength(0);
    expect(mail.html).not.toMatch(/lumen[\r\n]/);

  });
});
