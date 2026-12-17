import { randomBytes, randomInt } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { RecordedRequest } from '../stack.ts';

// T034 (spec Story 2, SC-009; contracts/http-api.md section 3): the account pages work with
// JavaScript off and by keyboard alone, say their errors at the fields, and refuse what no page
// of ours would send. The stack is started by tests/stack.ts; mail is read back from a Mailpit
// (`MAILPIT_API_URL`). Every address, password and name here is made up.

const WEB = process.env['C8_WEB_URL'] ?? '';
const STAND_IN_WEB = process.env['C8_STAND_IN_WEB_URL'] ?? '';
const STAND_IN = process.env['C8_STAND_IN_URL'] ?? '';
const MAILPIT = (process.env['MAILPIT_API_URL'] ?? '').replace(/\/+$/, '');
const SESSION_COOKIE = 'chosen8.session_token';
const FOREIGN_ORIGIN = 'https://elsewhere.example';
const PASSWORD = 'a made-up passphrase 1';
const NEW_PASSWORD = 'another made-up passphrase 2';
const VERIFY_LINK = /https?:\/\/[^\s"<>]+\/verify\/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/;
const RESET_LINK = /https?:\/\/[^\s"<>]+\/reset\/[A-Za-z0-9]{20,}(?![A-Za-z0-9])/;

/**
 * What a browser's form post says it wants back. Without it the framework takes a post for one of
 * its own script's calls and answers in JSON, which is not what a page with JavaScript off gets.
 */
const PAGE = { accept: 'text/html,application/xhtml+xml' };

// On a developer's machine the tests that read mail are skipped without a Mailpit; in CI a missing one is an error.
const noMail = MAILPIT === '' && process.env['CI'] === undefined;

test.use({ baseURL: WEB });

test.beforeAll(() => {
  expect(WEB, 'the web address from tests/stack.ts').toMatch(/^http/);
  if (!noMail) expect(MAILPIT, 'MAILPIT_API_URL, for the tests that read mail').toMatch(/^http/);
});

/** A client address of this test's own: the sign-in limit counts failed attempts per address. */
function freshAddress(): string {
  const part = () => randomInt(0x10000).toString(16);
  return `2001:db8:${part()}:${part()}::${randomInt(1, 0xffff).toString(16)}`;
}
const freshEmail = (label: string) => `${label}-${randomBytes(6).toString('hex')}@example.test`;
const freshHandle = () => `zq${Array.from(randomBytes(10), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`;

interface Mail {
  subject: string;
  text: string;
}

/** The mails Mailpit holds for `address`, newest first, once there are `count` of them. */
async function mailsTo(request: APIRequestContext, address: string, count = 1): Promise<Mail[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const found = (await (await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`)).json()) as { messages: Array<{ ID: string; Subject: string }> };
    if (found.messages.length >= count) {
      const mails: Mail[] = [];
      for (const summary of found.messages) {
        const full = (await (await request.get(`${MAILPIT}/api/v1/message/${summary.ID}`)).json()) as { Text: string };
        mails.push({ subject: summary.Subject, text: full.Text });
      }
      return mails;
    }
    if (Date.now() > deadline) throw new Error(`expected ${count} mail(s), found ${found.messages.length}`);
    await new Promise((next) => setTimeout(next, 100));
  }
}

async function linkIn(request: APIRequestContext, address: string, pattern: RegExp, count = 1): Promise<string> {
  const [newest] = await mailsTo(request, address, count);
  const link = pattern.exec(newest?.text ?? '')?.[0] ?? '';
  expect(link, 'a link in the newest mail').not.toBe('');
  // The link leads to the web app, not to the server.
  expect(new URL(link).origin).toBe(WEB);
  return link;
}

/** Collects console errors and uncaught exceptions of the page. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  return problems;
}

function newContext(browser: Browser, javaScriptEnabled: boolean): Promise<BrowserContext> {
  return browser.newContext({ baseURL: WEB, javaScriptEnabled, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
}

/** Moves the focus to `target` with the Tab key alone, in the page's own order. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let presses = 0; presses < 40; presses += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('the Tab key did not reach the element');
}

/** Types into a field reached by Tab. */
async function typeInto(page: Page, label: string, text: string): Promise<void> {
  await tabTo(page, page.getByLabel(label, { exact: true }));
  await page.keyboard.type(text);
}

/** Signs up through the page with the keyboard alone and lands on "check your mail". */
async function signUpByKeyboard(page: Page, email: string, handle: string, password = PASSWORD): Promise<void> {
  await page.goto('/signup');
  await typeInto(page, 'Email address', email);
  await typeInto(page, 'Password', password);
  await typeInto(page, 'Handle', handle);
  await tabTo(page, page.getByRole('checkbox', { name: /years old/ }));
  await page.keyboard.press('Space');
  await tabTo(page, page.getByRole('checkbox', { name: /I accept/ }));
  await page.keyboard.press('Space');
  await tabTo(page, page.getByRole('button', { name: 'Create account' }));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${WEB}/signup/done`);
  await expect(page.getByTestId('signup-done')).toBeVisible();
}

async function signInByKeyboard(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/signin');
  await typeInto(page, 'Email address', email);
  await typeInto(page, 'Password', password);
  await page.keyboard.press('Enter');
}

interface Account {
  email: string;
  handle: string;
  /** `name=value` of the session cookie. */
  cookie: string;
  address: string;
}

/** An account made over the pages' own form posts, without a browser: sign-up, then sign-in. */
async function accountOf(request: APIRequestContext, address = freshAddress()): Promise<Account> {
  const email = freshEmail('player');
  const handle = freshHandle();
  const headers = { ...PAGE, origin: WEB, 'x-forwarded-for': address };
  const signUp = await request.post(`${WEB}/signup`, { maxRedirects: 0, headers, form: { email, password: PASSWORD, handle, age: 'yes', accept: 'yes' } });
  expect(signUp.headers()['location']).toBe('/signup/done');
  const signIn = await request.post(`${WEB}/signin`, { maxRedirects: 0, headers, form: { email, password: PASSWORD } });
  expect(signIn.headers()['location']).toBe('/');
  const line = signIn.headersArray().find((header) => header.name.toLowerCase() === 'set-cookie' && header.value.startsWith(`${SESSION_COOKIE}=`))?.value ?? '';
  expect(line).toContain('HttpOnly');
  return { email, handle, cookie: line.split(';')[0] ?? '', address };
}

const cookieValue = (account: Account) => decodeURIComponent(account.cookie.slice(SESSION_COOKIE.length + 1));

for (const javaScriptEnabled of [false, true]) {
  const mode = javaScriptEnabled ? 'with JavaScript on' : 'with JavaScript off';

  test.describe(`an account by keyboard alone, ${mode}`, () => {
    test.skip(noMail, 'needs a Mailpit (MAILPIT_API_URL, MAILPIT_SMTP_PORT)');

    test('sign up, confirm the address, sign in, sign out, set a new password', async ({ browser, request }) => {
      test.setTimeout(90_000);
      const context = await newContext(browser, javaScriptEnabled);
      const page = await context.newPage();
      const problems = watch(page);
      const email = freshEmail('keyboard');
      const handle = freshHandle();

      // Sign up. Nobody is signed in by it: the answer is the same for an address that has an account.
      await signUpByKeyboard(page, email, handle);
      expect((await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE)).toBeUndefined();

      // Confirm the address: opening the link asks, the button confirms.
      const verifyLink = await linkIn(request, email, VERIFY_LINK);
      await page.goto(verifyLink);
      await expect(page.getByTestId('verify-done')).toHaveCount(0);
      await tabTo(page, page.getByRole('button', { name: 'Confirm my address' }));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('verify-done')).toContainText('confirmed');

      // Sign in.
      await signInByKeyboard(page, email);
      await expect(page).toHaveURL(`${WEB}/`);
      await expect(page.getByTestId('identity-handle')).toHaveText(handle);
      await expect(page.getByTestId('guest-marker')).toHaveCount(0);
      await expect(page.getByTestId('playing-as')).toContainText(handle);
      const cookie = (await context.cookies()).find((entry) => entry.name === SESSION_COOKIE);
      expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

      // The settings page knows the address is confirmed.
      await page.goto('/settings/account');
      await expect(page.getByTestId('own-email')).toHaveText(email);
      await expect(page.getByTestId('email-state')).toHaveText('(confirmed)');

      // Sign out, from the header of any page.
      await tabTo(page, page.getByRole('button', { name: 'Sign out', exact: true }));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('notice')).toHaveText('You are signed out.');
      await expect(page.getByTestId('identity-badge')).toHaveCount(0);
      expect((await context.cookies()).find((entry) => entry.name === SESSION_COOKIE)).toBeUndefined();

      // Forgot the password: ask for a link, open it, choose a new one.
      await page.goto('/reset');
      await typeInto(page, 'Email address', email);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('reset-sent')).toBeVisible();
      const resetLink = await linkIn(request, email, RESET_LINK, 2);
      await page.goto(resetLink);
      await typeInto(page, 'New password', NEW_PASSWORD);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(`${WEB}/signin?done=reset`);
      await expect(page.getByTestId('notice')).toContainText('password is changed');

      // The old password is refused, in words, at the form; the new one signs in.
      await typeInto(page, 'Email address', email);
      await typeInto(page, 'Password', PASSWORD);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert')).toHaveText('The email address or the password is not right.');
      await expect(page.getByLabel('Email address', { exact: true })).toHaveValue(email);
      await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
      await typeInto(page, 'Password', NEW_PASSWORD);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('identity-handle')).toHaveText(handle);

      // Both links are used up.
      await page.goto(resetLink);
      await typeInto(page, 'New password', PASSWORD);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('link-refused')).toBeVisible();
      await page.goto(verifyLink);
      await tabTo(page, page.getByRole('button', { name: 'Confirm my address' }));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('link-refused')).toBeVisible();

      // Nothing but the refusals this test asked for went wrong in the page.
      expect(problems.filter((problem) => !problem.includes('status of 400'))).toEqual([]);
      await context.close();
    });

    test('a refused sign-up says why at the field, keeps what was typed but the password, and creates nothing', async ({ browser, request }) => {
      const taken = await accountOf(request);
      const context = await newContext(browser, javaScriptEnabled);
      const page = await context.newPage();
      const email = freshEmail('refused');

      await page.goto('/signup');
      await page.getByLabel('Email address', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await page.getByLabel('Handle', { exact: true }).fill(taken.handle.toUpperCase());
      await page.getByRole('checkbox', { name: /years old/ }).check();
      await page.getByRole('checkbox', { name: /I accept/ }).check();
      await page.getByRole('button', { name: 'Create account' }).click();

      await expect(page.getByRole('alert')).toContainText('not created');
      await expect(page).toHaveURL(`${WEB}/signup`);
      const handle = page.getByLabel('Handle', { exact: true });
      await expect(handle).toHaveAttribute('aria-invalid', 'true');
      // The error text is the field's description, so it is read out with the field.
      await expect(handle).toHaveAccessibleDescription(/That handle is taken/);
      await expect(page.getByTestId('handle-error')).toContainText('That handle is taken');
      await expect(handle).toHaveValue(taken.handle.toUpperCase());
      await expect(page.getByLabel('Email address', { exact: true })).toHaveValue(email);
      await expect(page.getByLabel('Email address', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
      await expect(page.getByRole('checkbox', { name: /years old/ })).toBeChecked();

      // Corrected, the same form goes through.
      await handle.fill(freshHandle());
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Create account' }).click();
      await expect(page).toHaveURL(`${WEB}/signup/done`);
      await context.close();
    });

    test('account settings: resend once a minute, sign out other devices, change the password, change the address by its link', async ({ browser, request }) => {
      test.setTimeout(90_000);
      const context = await newContext(browser, javaScriptEnabled);
      const page = await context.newPage();
      const email = freshEmail('settings');
      const handle = freshHandle();
      await signUpByKeyboard(page, email, handle);
      await signInByKeyboard(page, email);
      await expect(page.getByTestId('identity-handle')).toHaveText(handle);

      // Another device of the same account.
      const other = await newContext(browser, javaScriptEnabled);
      const otherPage = await other.newPage();
      await signInByKeyboard(otherPage, email);
      await expect(otherPage.getByTestId('identity-handle')).toHaveText(handle);

      await page.goto('/settings/account');
      await expect(page.getByTestId('own-email')).toHaveText(email);
      await expect(page.getByTestId('email-state')).toHaveText('(not confirmed yet)');
      await expect(page.getByTestId('session')).toHaveCount(2);
      await expect(page.getByTestId('session').first()).toContainText('This device');

      // A second confirmation mail, and no third within the minute.
      await page.getByRole('button', { name: 'Send the confirmation mail again' }).click();
      await expect(page.getByTestId('notice')).toContainText('new mail');
      await mailsTo(request, email, 2);
      await page.getByRole('button', { name: 'Send the confirmation mail again' }).click();
      await expect(page.getByTestId('resend-problem')).toContainText('Wait a minute');

      // Sign out the other device.
      await page.getByRole('button', { name: 'Sign out other devices' }).click();
      await expect(page.getByTestId('notice')).toContainText('other devices are signed out');
      await expect(page.getByTestId('session')).toHaveCount(1);
      await otherPage.goto('/settings/account');
      await expect(otherPage).toHaveURL(`${WEB}/signin?done=account`);
      await other.close();

      // A wrong current password is said at its field; the right one changes it and keeps this device signed in.
      await page.getByLabel('Current password', { exact: true }).fill('not the password');
      await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.getByLabel('Current password', { exact: true })).toHaveAccessibleDescription(/not your current password/);
      await expect(page.getByLabel('Current password', { exact: true })).toHaveValue('');
      await page.getByLabel('Current password', { exact: true }).fill(PASSWORD);
      await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.getByTestId('notice')).toContainText('password is changed');
      await expect(page.getByTestId('own-email')).toHaveText(email);
      await context.close();

      // The address: a placeholder address is refused at the field; a real one changes only by its link.
      const account = await accountOf(request);
      const owner = await newContext(browser, javaScriptEnabled);
      await owner.addCookies([{ name: SESSION_COOKIE, value: cookieValue(account), url: WEB, httpOnly: true, sameSite: 'Lax' }]);
      const ownerPage = await owner.newPage();
      await ownerPage.goto('/settings/account');
      await ownerPage.getByLabel('New email address', { exact: true }).fill('deleted-abc@placeholder.invalid');
      await ownerPage.getByLabel('Your password', { exact: true }).fill(PASSWORD);
      await ownerPage.getByRole('button', { name: 'Change address' }).click();
      await expect(ownerPage.getByLabel('New email address', { exact: true })).toHaveAccessibleDescription(/Enter an email address/);
      await expect(ownerPage.getByLabel('Your password', { exact: true })).toHaveValue('');
      // The password is asked for again; a wrong one is said at its own field, and nothing is mailed.
      const newEmail = freshEmail('moved');
      await ownerPage.getByLabel('New email address', { exact: true }).fill(newEmail);
      await ownerPage.getByLabel('Your password', { exact: true }).fill('not the password');
      await ownerPage.getByRole('button', { name: 'Change address' }).click();
      await expect(ownerPage.getByLabel('Your password', { exact: true })).toHaveAccessibleDescription(/not your password/);
      await expect(ownerPage.getByLabel('Your password', { exact: true })).toHaveValue('');
      await expect(ownerPage.getByLabel('New email address', { exact: true })).toHaveValue(newEmail);
      await expect(ownerPage.getByLabel('Current password', { exact: true })).not.toHaveAccessibleDescription(/not your/);
      expect(await mailsTo(request, newEmail, 0)).toEqual([]);
      await ownerPage.getByLabel('Your password', { exact: true }).fill(PASSWORD);
      await ownerPage.getByRole('button', { name: 'Change address' }).click();
      await expect(ownerPage.getByTestId('notice')).toContainText('on its way');
      await expect(ownerPage.getByTestId('own-email')).toHaveText(account.email);
      // The old address is told, with the new address in the note.
      const [note] = await mailsTo(request, account.email, 2);
      expect(note?.text).toContain(newEmail);
      await ownerPage.goto(await linkIn(request, newEmail, VERIFY_LINK));
      await ownerPage.getByRole('button', { name: 'Confirm my address' }).click();
      await expect(ownerPage.getByTestId('verify-done')).toContainText('changed');
      await ownerPage.goto('/settings/account');
      await expect(ownerPage.getByTestId('own-email')).toHaveText(newEmail);
      await expect(ownerPage.getByTestId('email-state')).toHaveText('(confirmed)');
      await owner.close();
    });
  });
}

test.describe('what the account pages give away', () => {
  test('sign-up lands on the same page for an address that has an account, and signs nobody in', async ({ request, playwright }) => {
    const account = await accountOf(request);
    const client = await playwright.request.newContext();
    const headers = { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() };
    const known = await client.post(`${WEB}/signup`, { maxRedirects: 0, headers, form: { email: account.email, password: PASSWORD, handle: freshHandle(), age: 'yes', accept: 'yes' } });
    const fresh = await client.post(`${WEB}/signup`, { maxRedirects: 0, headers, form: { email: freshEmail('new'), password: PASSWORD, handle: freshHandle(), age: 'yes', accept: 'yes' } });
    for (const answer of [known, fresh]) {
      expect(answer.status()).toBe(303);
      expect(answer.headers()['location']).toBe('/signup/done');
      expect(answer.headers()['set-cookie']).toBeUndefined();
    }
    await client.dispose();
  });

  test('a reset request lands on the same page for an address without an account', async ({ request, playwright }) => {
    const account = await accountOf(request);
    const client = await playwright.request.newContext();
    for (const email of [account.email, freshEmail('nobody')]) {
      const answer = await client.post(`${WEB}/reset`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() }, form: { email } });
      expect(answer.status()).toBe(303);
      expect(answer.headers()['location']).toBe('/reset?done=sent');
    }
    await client.dispose();
  });

  test('a sign-up without the age or the terms is refused by the server, whatever the form let through', async ({ playwright }) => {
    const client = await playwright.request.newContext();
    const headers = { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() };
    const cases: Array<[Record<string, string>, string]> = [
      [{ accept: 'yes' }, 'Confirm your age'],
      [{ age: 'yes' }, 'Accept the terms'],
      [{ age: 'no', accept: 'yes' }, 'Confirm your age'],
    ];
    for (const [boxes, text] of cases) {
      const email = freshEmail('unconfirmed');
      const answer = await client.post(`${WEB}/signup`, { maxRedirects: 0, headers, form: { email, password: PASSWORD, handle: freshHandle(), ...boxes } });
      expect(answer.status()).toBe(400);
      const page = await answer.text();
      expect(page).toContain(text);
      // The password is never written back into the page.
      expect(page).not.toContain(PASSWORD);
      // No account: the address cannot sign in.
      const signIn = await client.post(`${WEB}/signin`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() }, form: { email, password: PASSWORD } });
      expect(signIn.status()).toBe(400);
    }
    await client.dispose();
  });

  test('the sixth failed sign-in from one address within the minute is refused in words, the right password included', async ({ request, playwright }) => {
    const account = await accountOf(request);
    const client = await playwright.request.newContext();
    const headers = { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrong = await client.post(`${WEB}/signin`, { maxRedirects: 0, headers, form: { email: freshEmail(`tried-${attempt}`), password: 'not the password' } });
      expect(wrong.status(), `attempt ${attempt}`).toBe(400);
      expect(await wrong.text()).toContain('The email address or the password is not right.');
    }
    const sixth = await client.post(`${WEB}/signin`, { maxRedirects: 0, headers, form: { email: account.email, password: PASSWORD } });
    expect(sixth.status()).toBe(429);
    expect(await sixth.text()).toContain('Too many failed attempts');
    expect(sixth.headers()['set-cookie']).toBeUndefined();
    await client.dispose();
  });

  test('settings are for the signed-in account only, and a signed-out cookie gets nothing', async ({ request, playwright }) => {
    const account = await accountOf(request);
    const client = await playwright.request.newContext();
    const visitor = await client.get(`${WEB}/settings/account`, { maxRedirects: 0 });
    expect(visitor.status()).toBe(303);
    expect(visitor.headers()['location']).toBe('/signin?done=account');

    const own = await client.get(`${WEB}/settings/account`, { maxRedirects: 0, headers: { cookie: account.cookie, 'x-forwarded-for': account.address } });
    expect(own.status()).toBe(200);
    expect(own.headers()['cache-control']).toBe('private, no-store');
    const text = await own.text();
    expect(text).toContain(account.email);
    // The page shows the devices, never a session's token.
    const token = cookieValue(account).split('.')[0] ?? '';
    expect(token.length).toBeGreaterThan(10);
    expect(text).not.toContain(token);

    const out = await client.post(`${WEB}/signout`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, cookie: account.cookie } });
    expect(out.status()).toBe(303);
    expect(out.headers()['location']).toBe('/?done=signed-out');
    const after = await client.get(`${WEB}/settings/account`, { maxRedirects: 0, headers: { cookie: account.cookie } });
    expect(after.status()).toBe(303);
    for (const action of ['email', 'password', 'resend', 'sessions']) {
      const answer = await client.post(`${WEB}/settings/account?/${action}`, {
        maxRedirects: 0,
        headers: { ...PAGE, origin: WEB, cookie: account.cookie },
        form: { newEmail: freshEmail('taken-over'), emailPassword: PASSWORD, currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(answer.status(), action).toBe(303);
      expect(answer.headers()['location'], action).toBe('/signin?done=account');
    }
    // Nothing changed: the password still signs in.
    const signIn = await client.post(`${WEB}/signin`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() }, form: { email: account.email, password: PASSWORD } });
    expect(signIn.headers()['location']).toBe('/');
    await client.dispose();
  });
});

test.describe('requests no page of ours would send', () => {
  const madeUpToken = 'A'.repeat(43);
  const routes = ['/signup', '/signin', '/signout', '/reset', `/reset/${madeUpToken}`, `/verify/${madeUpToken}`, '/settings/account?/email', '/settings/account?/password', '/settings/account?/resend', '/settings/account?/sessions'];

  test('a post to any account form from another site, or from nowhere, is refused and does nothing', async ({ request, playwright }) => {
    const account = await accountOf(request);
    const client = await playwright.request.newContext();
    const origins: Array<[string, Record<string, string>]> = [
      ['a foreign Origin', { origin: FOREIGN_ORIGIN }],
      ['no Origin', {}],
      ['Origin: null', { origin: 'null' }],
      ['a look-alike Origin', { origin: `${WEB}.elsewhere.example` }],
    ];
    // A form body, which the framework's own check covers too, and the bodies it lets through:
    // a route that reads no body (sign out) would act on those without the app's own check.
    const fields = { email: account.email, password: PASSWORD, handle: freshHandle(), age: 'yes', accept: 'yes', newEmail: freshEmail('stolen'), emailPassword: PASSWORD, currentPassword: PASSWORD, newPassword: NEW_PASSWORD };
    const bodies: Array<[string, { form: Record<string, string> } | { data: string; headers: Record<string, string> } | Record<string, never>]> = [
      ['a form', { form: fields }],
      ['JSON', { data: JSON.stringify(fields), headers: { 'content-type': 'application/json' } }],
      ['text/plain', { data: 'x', headers: { 'content-type': 'text/plain' } }],
      ['no body', {}],
    ];
    for (const route of routes) {
      for (const [name, origin] of origins) {
        for (const [kind, body] of bodies) {
          const refused = await client.post(`${WEB}${route}`, {
            maxRedirects: 0,
            headers: { ...PAGE, ...('headers' in body ? body.headers : {}), ...origin, cookie: account.cookie, 'x-forwarded-for': account.address },
            ...('form' in body ? { form: body.form } : {}),
            ...('data' in body ? { data: body.data } : {}),
          });
          const what = `${route}, ${name}, ${kind}`;
          expect(refused.status(), what).toBe(403);
          expect(refused.headers()['set-cookie'], what).toBeUndefined();
          expect(refused.headers()['location'], what).toBeUndefined();
        }
      }
    }
    // The account is as it was: still signed in, same address, same password.
    const own = await client.get(`${WEB}/settings/account`, { maxRedirects: 0, headers: { cookie: account.cookie, 'x-forwarded-for': account.address } });
    expect(own.status()).toBe(200);
    expect(await own.text()).toContain(account.email);
    const signIn = await client.post(`${WEB}/signin`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() }, form: { email: account.email, password: PASSWORD } });
    expect(signIn.headers()['location']).toBe('/');
    await client.dispose();
  });

  test('the refusal reaches no server: the stand-in receives nothing', async ({ request }) => {
    test.skip(STAND_IN === '', 'needs the stand-in server of tests/stack.ts');
    await request.get(`${STAND_IN}/__recorded`);
    for (const route of routes) {
      // Once as a form and once as JSON, which the framework's own check does not look at.
      const asForm = await request.post(`${STAND_IN_WEB}${route}`, { maxRedirects: 0, headers: { ...PAGE, origin: FOREIGN_ORIGIN }, form: { email: 'someone@example.test', password: PASSWORD } });
      expect(asForm.status(), route).toBe(403);
      const asJson = await request.post(`${STAND_IN_WEB}${route}`, { maxRedirects: 0, headers: { ...PAGE, origin: FOREIGN_ORIGIN, 'content-type': 'application/json', cookie: 'made-up=1' }, data: '{}' });
      expect(asJson.status(), route).toBe(403);
    }
    expect(await (await request.get(`${STAND_IN}/__recorded`)).json()).toEqual([]);
  });
});

test.describe('pages with a token in their address', () => {
  const madeUpToken = 'B'.repeat(43);

  test('are stored nowhere and name only the site to wherever they lead, on the page and on its form\'s answer', async ({ playwright }) => {
    const client = await playwright.request.newContext();
    for (const path of [`/reset/${madeUpToken}`, `/verify/${madeUpToken}`]) {
      const shown = await client.get(`${WEB}${path}`);
      expect(shown.status(), path).toBe(200);
      const posted = await client.post(`${WEB}${path}`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() }, form: { password: NEW_PASSWORD } });
      expect(posted.status(), path).toBe(400);
      for (const answer of [shown, posted]) {
        expect(answer.headers()['cache-control'], path).toBe('private, no-store');
        // Not `no-referrer`: the page's own form would then post `Origin: null` and be refused.
        expect(answer.headers()['referrer-policy'], path).toBe('strict-origin');
        // Nothing in the page is fetched from, or leads to, another site.
        expect(await answer.text(), path).not.toMatch(/(?:href|src|action)="https?:/);
      }
      expect(await posted.text()).toContain('This link does not work any more');
    }
    // Other pages keep the browser's default policy.
    expect((await client.get(`${WEB}/signin`)).headers()['referrer-policy']).toBeUndefined();
    await client.dispose();
  });

  test('a browser on such a page posts its form with its Origin, and tells the next page the site only', async ({ browser }) => {
    // With JavaScript off, so the form post and the link are the browser's own, not the app's script.
    const context = await newContext(browser, false);
    const page = await context.newPage();
    await page.goto(`/verify/${madeUpToken}`);
    const posted = page.waitForRequest((sent) => sent.method() === 'POST');
    await page.getByRole('button', { name: 'Confirm my address' }).click();
    const sent = await posted;
    expect(sent.headers()['origin']).toBe(WEB);
    expect(sent.headers()['referer']).toBe(`${WEB}/`);
    await expect(page.getByTestId('link-refused')).toBeVisible();
    // Leaving for another page of the site: it is told the site, not the link.
    const next = page.waitForRequest((request) => request.url().includes('/settings/account'));
    await page.getByRole('main').getByRole('link', { name: 'Account settings' }).click();
    expect((await next).headers()['referer']).toBe(`${WEB}/`);
    await expect(page).toHaveURL(/\/signin/);
    await context.close();
  });

  test('opening a verification link confirms nothing: only the button does', async ({ request, playwright }) => {
    test.skip(noMail, 'needs a Mailpit (MAILPIT_API_URL, MAILPIT_SMTP_PORT)');
    const account = await accountOf(request);
    const link = await linkIn(request, account.email, VERIFY_LINK);
    const scanner = await playwright.request.newContext();
    for (let i = 0; i < 3; i += 1) expect((await scanner.get(link)).status()).toBe(200);
    expect((await scanner.head(link)).status()).toBe(200);
    const settings = await scanner.get(`${WEB}/settings/account`, { headers: { cookie: account.cookie, 'x-forwarded-for': account.address } });
    expect(await settings.text()).toContain('not confirmed yet');
    await scanner.dispose();
  });
});

test.describe('what the web app sends on, and what it prints', () => {
  test.skip(STAND_IN === '', 'needs the stand-in server of tests/stack.ts');
  const token = 'C'.repeat(43);
  const email = 'printed-nowhere@example.test';

  test('a form\'s call carries the app\'s origin, the cookie and the client address, and never the browser\'s Authorization', async ({ request }) => {
    await request.get(`${STAND_IN}/__recorded`);
    const address = freshAddress();
    await request.post(`${STAND_IN_WEB}/signin`, {
      maxRedirects: 0,
      failOnStatusCode: false,
      headers: { ...PAGE, origin: STAND_IN_WEB, cookie: 'made-up=1', authorization: 'Bearer browser-fixture', 'x-forwarded-for': address, 'x-made-up': 'x', referer: `${STAND_IN_WEB}/signin` },
      form: { email, password: PASSWORD },
    });
    const calls = (await (await request.get(`${STAND_IN}/__recorded`)).json()) as RecordedRequest[];
    const signIn = calls.find((call) => call.path === '/api/auth/sign-in/email');
    expect(signIn?.method).toBe('POST');
    expect(signIn?.headers['origin']).toBe(STAND_IN_WEB);
    expect(signIn?.headers['cookie']).toBe('made-up=1');
    expect(signIn?.headers['x-forwarded-for']).toBe(address);
    expect(signIn?.headers['content-type']).toBe('application/json');
    for (const call of calls) for (const name of ['authorization', 'x-made-up', 'referer']) expect(call.headers[name], `${call.path}: ${name}`).toBeUndefined();
  });

  test('prints no token, address or password, with the server answering and with it unreachable', async ({ request }) => {
    for (const cookie of ['made-up=1', 'made-up=1; fixture-mode=drop']) {
      const headers = { ...PAGE, origin: STAND_IN_WEB, cookie, 'x-forwarded-for': freshAddress() };
      await request.get(`${STAND_IN_WEB}/verify/${token}`, { headers, failOnStatusCode: false });
      await request.get(`${STAND_IN_WEB}/reset/${token}`, { headers, failOnStatusCode: false });
      await request.post(`${STAND_IN_WEB}/verify/${token}`, { maxRedirects: 0, failOnStatusCode: false, headers, form: {} });
      await request.post(`${STAND_IN_WEB}/reset/${token}`, { maxRedirects: 0, failOnStatusCode: false, headers, form: { password: NEW_PASSWORD } });
      await request.post(`${STAND_IN_WEB}/reset`, { maxRedirects: 0, failOnStatusCode: false, headers, form: { email } });
      await request.post(`${STAND_IN_WEB}/signin`, { maxRedirects: 0, failOnStatusCode: false, headers, form: { email, password: PASSWORD } });
      await request.post(`${STAND_IN_WEB}/signup`, { maxRedirects: 0, failOnStatusCode: false, headers, form: { email, password: PASSWORD, handle: 'zqprinted', age: 'yes', accept: 'yes' } });
    }
    const { text } = (await (await request.get(`${STAND_IN}/__weblog`)).json()) as { text: string };
    expect(text).toContain('server_unreachable');
    for (const secret of [token, email, 'example.test', PASSWORD, NEW_PASSWORD, 'zqprinted']) expect(text).not.toContain(secret);
  });
});

test.describe('terms and privacy', () => {
  test('are linked from sign-up and from every page\'s footer, and marked as drafts for the owner', async ({ browser }) => {
    const context = await newContext(browser, false);
    const page = await context.newPage();
    for (const path of ['/', '/signin', '/signup', '/reset', '/terms', '/privacy', '/signup/done']) {
      await page.goto(path);
      const footer = page.getByRole('contentinfo');
      await expect(footer.getByRole('link', { name: 'Terms' }), path).toHaveAttribute('href', '/terms');
      await expect(footer.getByRole('link', { name: 'Privacy' }), path).toHaveAttribute('href', '/privacy');
    }
    await page.goto('/signup');
    const accept = page.locator('label[for="accept"]');
    await expect(accept.getByRole('link', { name: 'terms' })).toHaveAttribute('href', '/terms');
    await expect(accept.getByRole('link', { name: 'privacy policy' })).toHaveAttribute('href', '/privacy');
    // The age asked for is the configured one, as a confirmation and not a birth date.
    await expect(page.getByRole('checkbox', { name: 'I am at least 16 years old.' })).toBeVisible();
    await expect(page.locator('input[type="date"]')).toHaveCount(0);

    await page.goto('/terms');
    await expect(page.getByRole('heading', { level: 1, name: 'Terms' })).toBeVisible();
    await expect(page.getByTestId('draft-marker')).toContainText('Draft');
    await expect(page.getByTestId('terms-version')).toHaveText('draft-1');
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeVisible();
    await expect(page.getByTestId('draft-marker')).toContainText('Draft');
    await expect(page.getByTestId('privacy-version')).toHaveText('draft-1');
    await context.close();
  });

  test('a guest gets the save-progress form instead of a plain sign-up, and no account settings that would be refused', async ({ browser }) => {
    const context = await newContext(browser, false);
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'Play as a guest' }).click();
    await expect(page.getByTestId('guest-marker')).toBeVisible();
    // The upgrade form (T044); its flow is tests/accounts/upgrade.spec.ts.
    await page.goto('/signup');
    await expect(page.getByTestId('guest-notice')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create account' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save my progress' })).toBeVisible();
    await page.goto('/settings/account');
    await expect(page.getByTestId('guest-notice')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change password' })).toHaveCount(0);
    await context.close();
  });
});
