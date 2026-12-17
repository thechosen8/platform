import { randomBytes, randomInt } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// T044 (spec Story 3; research.md D1): a guest saves their progress from the guest session, with
// JavaScript off and on, and stays the same identity; an address that has an account is refused
// at its field and the guest stays a guest; the sign-in page tells a guest that its progress stays
// behind there. The identity's id is not shown on any page, so "the same identity" is read from
// the avatar: its pattern is drawn from the identity's seed, which is its user id (FR-024). The
// server's tests check the id itself (apps/server/test/auth/upgrade.int.test.ts). Every value here
// is made up.

const WEB = process.env['C8_WEB_URL'] ?? '';
const MAILPIT = (process.env['MAILPIT_API_URL'] ?? '').replace(/\/+$/, '');
const PASSWORD = 'a made-up passphrase 1';
const PAGE = { accept: 'text/html,application/xhtml+xml' };
const noMail = MAILPIT === '' && process.env['CI'] === undefined;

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

/** The avatar's pattern in the header: drawn from the identity's seed, the same for the same identity. */
async function avatarPattern(page: Page): Promise<string> {
  return (await page.getByTestId('identity-badge').locator('svg path').first().getAttribute('d')) ?? '';
}

async function fillUpgrade(page: Page, email: string, handle: string): Promise<void> {
  await page.getByLabel('Email address', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Handle', { exact: true }).fill(handle);
  await page.getByRole('checkbox', { name: /years old/ }).check();
  await page.getByRole('checkbox', { name: /I accept/ }).check();
  await page.getByRole('button', { name: 'Save my progress' }).click();
}

/** An existing account, made over the pages' own form posts. */
async function existingAccount(request: APIRequestContext): Promise<string> {
  const email = freshEmail('owner');
  const signUp = await request.post(`${WEB}/signup`, {
    maxRedirects: 0,
    headers: { ...PAGE, origin: WEB, 'x-forwarded-for': freshAddress() },
    form: { email, password: PASSWORD, handle: freshHandle(), age: 'yes', accept: 'yes' },
  });
  expect(signUp.headers()['location']).toBe('/signup/done');
  return email;
}

for (const javaScriptEnabled of [false, true]) {
  const mode = javaScriptEnabled ? 'with JavaScript on' : 'with JavaScript off';

  test.describe(`a guest saves their progress, ${mode} (T044)`, () => {
    test('from the save-progress link: the same identity, a handle of its own, no guest marker', async ({ browser, request }) => {
      const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
      const page = await context.newPage();
      const problems = watch(page);
      await page.goto('/');
      await page.getByRole('button', { name: 'Play as a guest' }).click();
      await expect(page.getByTestId('guest-marker')).toBeVisible();
      const pattern = await avatarPattern(page);
      expect(pattern).not.toBe('');

      await page.getByTestId('save-progress').getByRole('link', { name: 'Save your progress' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Save your progress' })).toBeVisible();
      const email = freshEmail('saved');
      const handle = freshHandle();
      await fillUpgrade(page, email, handle);

      await expect(page).toHaveURL(`${WEB}/welcome`);
      await expect(page.getByTestId('upgrade-done')).toContainText('Your progress is saved');
      // Said once, right after the upgrade, and not again (review of PR #47, finding 8).
      await page.reload();
      await expect(page.getByTestId('upgrade-done')).toHaveCount(0);
      await page.goto('/welcome?done=upgrade');
      await expect(page.getByTestId('upgrade-done')).toHaveCount(0);
      await page.goto('/welcome');
      await expect(page.getByTestId('identity-handle')).toHaveText(handle);
      await expect(page.getByTestId('guest-marker')).toHaveCount(0);
      await expect(page.getByTestId('save-progress')).toHaveCount(0);
      expect(await avatarPattern(page)).toBe(pattern);
      await expect(page.getByTestId('welcome-handle')).toContainText(handle);

      // The account's public profile exists now.
      const profile = await page.goto(`/u/${handle}`);
      expect(profile?.status()).toBe(200);
      if (!noMail) {
        const deadline = Date.now() + 10_000;
        let found = 0;
        while (found === 0 && Date.now() < deadline) {
          found = ((await (await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()) as { messages: unknown[] }).messages.length;
          if (found === 0) await new Promise((next) => setTimeout(next, 100));
        }
        expect(found, 'a verification mail to the new address').toBe(1);
      }
      expect(problems).toEqual([]);
      await context.close();
    });

    test('with an address that has an account: refused at the field, and still the same guest', async ({ browser, request }) => {
      const taken = await existingAccount(request);
      const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
      const page = await context.newPage();
      await page.goto('/');
      await page.getByRole('button', { name: 'Play as a guest' }).click();
      const guestHandle = (await page.getByTestId('identity-handle').innerText()).trim();
      await page.goto('/signup');
      await fillUpgrade(page, taken, freshHandle());
      await expect(page.getByTestId('email-error')).toContainText('belongs to an existing account');
      await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
      await expect(page.getByTestId('identity-handle')).toHaveText(guestHandle);
      await expect(page.getByTestId('guest-marker')).toBeVisible();
      await context.close();
    });
  });
}

test('the sign-in page tells a guest that signing in leaves the guest\'s progress behind', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
  const page = await context.newPage();
  await page.goto('/signin');
  await expect(page.getByTestId('guest-signin-notice')).toHaveCount(0);
  await page.goto('/');
  await page.getByRole('button', { name: 'Play as a guest' }).click();
  await page.goto('/signin');
  await expect(page.getByTestId('guest-signin-notice')).toContainText('leaves this guest\'s progress behind');
  await expect(page.getByTestId('guest-signin-notice').getByRole('link', { name: 'save your progress' })).toHaveAttribute('href', '/signup');
  await context.close();
});
