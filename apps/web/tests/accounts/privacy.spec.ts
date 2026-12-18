import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { FRESH_COOKIE, type RecordedRequest } from '../stack.ts';

// T065 (spec Story 6): the export and delete controls of the account settings, with JavaScript
// off and on. The download is the server's file; the deletion asks for the password again, signs
// out, and the profile and the sign-in are gone afterwards. What the server keeps and removes is
// apps/server/test/privacy/. Every value here is made up.

const WEB = process.env['C8_WEB_URL'] ?? '';
const PASSWORD = 'a made-up passphrase 1';
const PAGE = { accept: 'text/html,application/xhtml+xml' };
const SESSION_COOKIE = 'chosen8.session_token';
const STAND_IN_WEB = process.env['C8_STAND_IN_WEB_URL'] ?? '';
const STAND_IN = process.env['C8_STAND_IN_URL'] ?? '';

test.use({ baseURL: WEB });

function freshAddress(): string {
  const part = () => randomInt(0x10000).toString(16);
  return `2001:db8:${part()}:${part()}::${randomInt(1, 0xffff).toString(16)}`;
}
const freshEmail = (label: string) => `${label}-${randomBytes(6).toString('hex')}@example.test`;
const freshHandle = () => `zq${Array.from(randomBytes(10), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`;

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  return problems;
}

interface Account {
  email: string;
  handle: string;
  address: string;
}

/** An account made over the pages' own form post, without a browser. */
async function newAccount(request: APIRequestContext): Promise<Account> {
  const account = { email: freshEmail('privacy'), handle: freshHandle(), address: freshAddress() };
  const signUp = await request.post(`${WEB}/signup`, {
    maxRedirects: 0,
    headers: { ...PAGE, origin: WEB, 'x-forwarded-for': account.address },
    form: { email: account.email, password: PASSWORD, handle: account.handle, age: 'yes', accept: 'yes' },
  });
  expect(signUp.headers()['location']).toBe('/signup/done');
  return account;
}

/** A browser signed in to the account through the sign-in page, on its settings page. */
async function signedIn(browser: Browser, account: Account, javaScriptEnabled: boolean) {
  const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled, acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': account.address } });
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto('/signin');
  await page.getByLabel('Email address', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('identity-handle')).toHaveText(account.handle);
  await page.goto('/settings/account');
  return { context, page, problems };
}

for (const javaScriptEnabled of [false, true]) {
  const mode = javaScriptEnabled ? 'with JavaScript on' : 'with JavaScript off';

  test.describe(`export and deletion, ${mode} (T065)`, () => {
    test('downloads the data as a JSON file with the four sections and no secret', async ({ browser, request }) => {
      const account = await newAccount(request);
      const { context, page, problems } = await signedIn(browser, account, javaScriptEnabled);
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download your data' }).click()]);
      expect(download.suggestedFilename()).toMatch(/^chosen8-export-\d{4}-\d{2}-\d{2}\.json$/);
      const text = await readFile((await download.path()) ?? '', 'utf8');
      const file = JSON.parse(text) as { userId: string; sections: Record<string, Record<string, unknown>> };
      expect(Object.keys(file.sections)).toEqual(['account', 'profile', 'signInMethods', 'sessions']);
      expect(file.sections['account']).toMatchObject({ email: account.email });
      expect(file.sections['profile']).toMatchObject({ handle: account.handle });
      expect(text).not.toContain(PASSWORD);
      const cookies = await context.cookies();
      for (const cookie of cookies) expect(text).not.toContain(cookie.value.split('.')[0] ?? cookie.value);
      expect(problems).toEqual([]);
      await context.close();
    });

    test('refuses without DELETE typed, and with a wrong password, at the field; deletes nothing', async ({ browser, request }) => {
      const account = await newAccount(request);
      const { context, page, problems } = await signedIn(browser, account, javaScriptEnabled);

      await page.getByLabel('Your password, to confirm it is you', { exact: true }).fill(PASSWORD);
      await page.getByLabel('Type DELETE to confirm', { exact: true }).fill('delete');
      await page.getByTestId('delete-account').click();
      await expect(page.getByLabel('Type DELETE to confirm', { exact: true })).toHaveAccessibleDescription(/Type DELETE, in capital letters/);
      await expect(page.getByLabel('Your password, to confirm it is you', { exact: true })).toHaveValue('');

      await page.getByLabel('Your password, to confirm it is you', { exact: true }).fill('not the password');
      await page.getByLabel('Type DELETE to confirm', { exact: true }).fill('DELETE');
      await page.getByTestId('delete-account').click();
      await expect(page.getByLabel('Your password, to confirm it is you', { exact: true })).toHaveAccessibleDescription(/not your password/);
      await expect(page.getByLabel('Your password, to confirm it is you', { exact: true })).toHaveAttribute('aria-invalid', 'true');

      // Still signed in, and the profile is still there.
      await page.goto('/settings/account');
      await expect(page.getByTestId('identity-handle')).toHaveText(account.handle);
      expect((await request.get(`${WEB}/u/${account.handle}`, { headers: PAGE })).status()).toBe(200);
      // A refused form is answered 400, which the browser reports; nothing else may be.
      expect(problems.filter((problem) => !problem.includes('status of 400'))).toEqual([]);
      await context.close();
    });

    test('deletes with the password: signed out, the profile gone, the sign-in refused', async ({ browser, request }) => {
      const account = await newAccount(request);
      const { context, page, problems } = await signedIn(browser, account, javaScriptEnabled);
      await page.getByLabel('Your password, to confirm it is you', { exact: true }).fill(PASSWORD);
      await page.getByLabel('Type DELETE to confirm', { exact: true }).fill('DELETE');
      await page.getByTestId('delete-account').click();

      await expect(page).toHaveURL(`${WEB}/?done=deleted`);
      await expect(page.getByRole('status')).toContainText('Your account is deleted');
      await expect(page.getByTestId('identity-handle')).toHaveCount(0);
      // The browser holds no session cookie any more.
      expect((await context.cookies()).filter((cookie) => cookie.name.endsWith(SESSION_COOKIE) && cookie.value !== '')).toEqual([]);
      await page.goto('/settings/account');
      await expect(page).toHaveURL(`${WEB}/signin?done=account`);

      const profile = await request.get(`${WEB}/u/${account.handle}`, { headers: PAGE });
      expect(profile.status()).toBe(404);
      const again = await request.post(`${WEB}/signin`, {
        maxRedirects: 0,
        headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() },
        form: { email: account.email, password: PASSWORD },
      });
      expect(again.status()).toBe(400);
      expect(problems).toEqual([]);
      await context.close();
    });
  });
}

test('a signed-in account that just signed in may delete without typing the password again (the provider case)', async ({ browser, request }) => {
  const account = await newAccount(request);
  const { context, page } = await signedIn(browser, account, false);
  await page.getByLabel('Type DELETE to confirm', { exact: true }).fill('DELETE');
  await page.getByTestId('delete-account').click();
  await expect(page).toHaveURL(`${WEB}/?done=deleted`);
  expect((await request.get(`${WEB}/u/${account.handle}`, { headers: PAGE })).status()).toBe(404);
  await context.close();
});

test('the export link of a visitor leads to sign-in', async ({ request }) => {
  const visitor = await request.get(`${WEB}/settings/account/export`, { maxRedirects: 0 });
  expect(visitor.status()).toBe(303);
  expect(visitor.headers()['location']).toBe('/signin?done=account');
});

test('a cross-site deletion post with a signed-in cookie is refused, by the app itself when it is no form (review of PR #50, finding 7)', async ({ browser, request }) => {
  const account = await newAccount(request);
  const { context, page } = await signedIn(browser, account, false);
  // The browser's own cookie goes with these posts: only the origin is wrong. A form post is
  // refused by the framework's own check before the app sees it.
  const asForm = await context.request.post(`${WEB}/settings/account?/delete`, {
    maxRedirects: 0,
    headers: { ...PAGE, origin: 'https://elsewhere.example' },
    form: { confirm: 'DELETE', deletePassword: PASSWORD },
  });
  expect(asForm.status()).toBe(403);
  // A content type that is no form's passes the framework's check: the app's own refusal (hooks.server.ts) answers.
  for (const post of [
    { headers: { ...PAGE, origin: 'https://elsewhere.example', 'content-type': 'application/json' }, data: JSON.stringify({ confirm: 'DELETE', deletePassword: PASSWORD }) },
    // No origin at all, as no page of ours would post.
    { headers: { ...PAGE, 'content-type': 'application/json' }, data: JSON.stringify({ confirm: 'DELETE' }) },
  ]) {
    const crossSite = await context.request.post(`${WEB}/settings/account?/delete`, { maxRedirects: 0, ...post });
    expect(crossSite.status()).toBe(403);
    expect(await crossSite.text()).toBe('Cross-site requests are refused.');
  }
  await page.goto('/settings/account');
  await expect(page.getByTestId('identity-handle')).toHaveText(account.handle);
  expect((await request.get(`${WEB}/u/${account.handle}`, { headers: PAGE })).status()).toBe(200);
  await context.close();
});

test('a deletion that fails after the password sign-in signs that new session out, and never hands it to the browser (review of PR #50, finding 4)', async ({ request }) => {
  test.skip(STAND_IN === '', 'needs the stand-in server of tests/stack.ts');
  await request.get(`${STAND_IN}/__recorded`);
  const answer = await request.post(`${STAND_IN_WEB}/settings/account?/delete`, {
    maxRedirects: 0,
    headers: { ...PAGE, origin: STAND_IN_WEB, cookie: 'fixture-mode=deletefails; chosen8.session_token=browser-fixture.made-up' },
    form: { confirm: 'DELETE', deletePassword: PASSWORD },
  });
  expect(answer.headers()['location'] ?? '').not.toBe('/?done=deleted');
  expect(answer.headersArray().filter((header) => header.name.toLowerCase() === 'set-cookie' && header.value.includes('fresh-fixture'))).toEqual([]);
  const calls = (await (await request.get(`${STAND_IN}/__recorded`)).json()) as RecordedRequest[];
  const posts = calls.filter((call) => call.method === 'POST').map((call) => ({ path: call.path, cookie: call.headers['cookie'] }));
  expect(posts).toEqual([
    { path: '/api/auth/sign-in/email', cookie: 'fixture-mode=deletefails; chosen8.session_token=browser-fixture.made-up' },
    { path: '/api/me/delete', cookie: FRESH_COOKIE },
    { path: '/api/auth/sign-out', cookie: FRESH_COOKIE },
  ]);
});
