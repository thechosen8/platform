import { randomBytes, randomInt } from 'node:crypto';
import { expect, request as requests, test, type APIRequestContext } from '@playwright/test';

// T047 (acceptance SC-002; spec Story 4, FR-022, FR-023): with JavaScript off, `/u/<handle>`
// shows the handle, the display name, the avatar, the join date and the verified status, with a
// title and the tags of a link preview; another letter case is sent to the canonical address with
// a 301; an unknown, a guest's or a deleted handle is a 404 page. And the profile settings page
// (T051) that sets what the profile shows. The stack is started by tests/stack.ts; every value
// here is made up.

const WEB = process.env['C8_WEB_URL'] ?? '';
const SESSION_COOKIE = 'chosen8.session_token';
const PASSWORD = 'a made-up passphrase 1';
/** What a browser's form post says it wants back (see tests/accounts/email-flows.spec.ts). */
const PAGE = { accept: 'text/html,application/xhtml+xml' };

test.use({ baseURL: WEB });

function freshAddress(): string {
  const part = () => randomInt(0x10000).toString(16);
  return `2001:db8:${part()}:${part()}::${randomInt(1, 0xffff).toString(16)}`;
}
const freshEmail = (label: string) => `${label}-${randomBytes(6).toString('hex')}@example.test`;
const freshLetters = (count: number) => Array.from(randomBytes(count), (byte) => String.fromCharCode(97 + (byte % 26))).join('');

interface Account {
  email: string;
  handle: string;
  cookie: string;
  address: string;
}

/** An account made over the pages' own form posts, without a browser: sign-up, then sign-in. */
async function accountOf(request: APIRequestContext, handle = `zq${freshLetters(10)}`): Promise<Account> {
  const email = freshEmail('profile');
  const address = freshAddress();
  const headers = { ...PAGE, origin: WEB, 'x-forwarded-for': address };
  const signUp = await request.post(`${WEB}/signup`, { maxRedirects: 0, headers, form: { email, password: PASSWORD, handle, age: 'yes', accept: 'yes' } });
  expect(signUp.headers()['location']).toBe('/signup/done');
  const signIn = await request.post(`${WEB}/signin`, { maxRedirects: 0, headers, form: { email, password: PASSWORD } });
  const line = signIn.headersArray().find((header) => header.name.toLowerCase() === 'set-cookie' && header.value.startsWith(`${SESSION_COOKIE}=`))?.value ?? '';
  expect(line).not.toBe('');
  return { email, handle, cookie: line.split(';')[0] ?? '', address };
}

/** Posts the profile settings form as a browser with JavaScript off would. */
function saveProfile(request: APIRequestContext, account: Account, form: Record<string, string>) {
  return request.post(`${WEB}/settings/profile`, { maxRedirects: 0, headers: { ...PAGE, origin: WEB, cookie: account.cookie, 'x-forwarded-for': account.address }, form });
}

test.describe('a public profile with JavaScript off (T047, SC-002)', () => {
  test('shows handle, display name, avatar, join date and verified status, with a title and preview tags', async ({ browser, request }) => {
    const account = await accountOf(request, `Lumen_${freshLetters(8)}`);
    // The display name is set through the settings page's own form (T051).
    const saved = await saveProfile(request, account, { handle: account.handle, displayName: '  Lumen Fox  ' });
    expect(saved.status()).toBe(303);
    expect(saved.headers()['location']).toBe('/settings/profile?done=saved');

    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    const response = await page.goto(`/u/${account.handle}`);
    expect(response?.status()).toBe(200);
    // Never kept by a cache, also for a visitor without any cookie (review of PR #47, finding 1).
    expect(response?.headers()['cache-control']).toBe('no-store');

    await expect(page.getByTestId('profile-display-name')).toHaveText('Lumen Fox');
    await expect(page.getByTestId('profile-handle')).toHaveText(`@${account.handle}`);
    const avatar = page.getByTestId('profile-avatar').locator('svg');
    await expect(avatar).toHaveAttribute('role', 'img');
    await expect(avatar).toHaveAttribute('aria-label', `Avatar of ${account.handle}`);
    await expect(avatar.locator('text')).toHaveText('L');
    const today = new Date().toISOString().slice(0, 10);
    await expect(page.getByTestId('profile-joined')).toHaveText(new RegExp(`^(${today}|\\d{4}-\\d\\d-\\d\\d)$`));
    await expect(page.getByTestId('profile-verified')).toHaveText('Not verified yet');

    await expect(page).toHaveTitle(`Lumen Fox (${account.handle}) - CHOSEN8`);
    const meta = (selector: string) => page.locator(`head ${selector}`).getAttribute('content');
    expect(await meta('meta[name="description"]')).toContain('Lumen Fox plays on CHOSEN8');
    expect(await meta('meta[property="og:title"]')).toBe(`Lumen Fox (${account.handle}) - CHOSEN8`);
    expect(await meta('meta[property="og:description"]')).toContain('Joined');
    expect(await meta('meta[property="og:type"]')).toBe('profile');
    expect(await meta('meta[property="og:url"]')).toBe(`${WEB}/u/${account.handle}`);
    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute('href', `${WEB}/u/${account.handle}`);

    // The content is in the HTML itself, as a search engine or a link preview reads it.
    const html = await (await request.get(`${WEB}/u/${account.handle}`, { headers: { 'x-forwarded-for': freshAddress() } })).text();
    for (const text of ['Lumen Fox', account.handle, 'Joined', 'Not verified yet', '<svg', 'og:title']) expect(html, text).toContain(text);
    // Nothing private: not the address, not the session.
    expect(html).not.toContain(account.email);
    expect(html).not.toContain(account.cookie.split('=')[1] ?? '-');
    await context.close();
  });

  test('sends another letter case to the canonical address with a 301', async ({ browser, request }) => {
    const account = await accountOf(request, `Mixed_${freshLetters(8)}`);
    // A visitor: a request context of its own, without the account's cookie.
    const visitor = await requests.newContext();
    for (const asked of [account.handle.toLowerCase(), account.handle.toUpperCase()]) {
      const answer = await visitor.get(`${WEB}/u/${asked}`, { maxRedirects: 0, headers: { 'x-forwarded-for': freshAddress() } });
      expect(answer.status(), asked).toBe(301);
      expect(answer.headers()['location']).toBe(`/u/${account.handle}`);
      // A browser keeps a 301 without Cache-Control for good: after a change of letter case only
      // it would send the visitor back and forth (review of PR #47, finding 1).
      expect(answer.headers()['cache-control'], asked).toBe('no-store');
    }
    await visitor.dispose();
    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    await page.goto(`/u/${account.handle.toUpperCase()}`);
    expect(new URL(page.url()).pathname).toBe(`/u/${account.handle}`);
    await expect(page.getByTestId('profile-handle')).toHaveText(account.handle);
    await context.close();
  });

  test('marks a visitor\'s 404 as not to be stored', async () => {
    const visitor = await requests.newContext();
    for (const handle of [`zq${freshLetters(10)}`, 'a']) {
      const answer = await visitor.get(`${WEB}/u/${handle}`, { maxRedirects: 0, headers: { ...PAGE, 'x-forwarded-for': freshAddress() } });
      expect(answer.status(), handle).toBe(404);
      expect(answer.headers()['cache-control'], handle).toBe('no-store');
    }
    await visitor.dispose();
  });

  test('shows a 404 page for an unknown handle, a guest\'s handle and a value that is no handle', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    // A guest of this browser: its handle has no public page.
    await page.goto('/');
    await page.getByRole('button', { name: 'Play as a guest' }).click();
    const guestHandle = (await page.getByTestId('identity-handle').textContent()) ?? '';
    expect(guestHandle).toMatch(/^guest-/);
    for (const handle of [`zq${freshLetters(10)}`, guestHandle, guestHandle.toUpperCase(), 'a', 'not%20a%20handle']) {
      const response = await page.goto(`/u/${handle}`);
      expect(response?.status(), handle).toBe(404);
      await expect(page.getByTestId('error-title')).toHaveText('Not found');
      await expect(page).toHaveTitle('Not found - CHOSEN8');
    }
    await context.close();
  });
});

test.describe('the welcome page', () => {
  test('says the progress is saved only to the account just upgraded (review of PR #47, finding 8)', async ({ request }) => {
    const account = await accountOf(request, `Welc_${freshLetters(8)}`);
    for (const cookie of [account.cookie, `${account.cookie}; chosen8_upgraded=someone-else`]) {
      for (const path of ['/welcome', '/welcome?done=upgrade']) {
        const answer = await request.get(`${WEB}${path}`, { maxRedirects: 0, headers: { ...PAGE, cookie, 'x-forwarded-for': account.address } });
        expect(answer.status(), path).toBe(200);
        expect(await answer.text(), `${path} with ${cookie.includes('upgraded') ? 'another account\'s note' : 'no note'}`).not.toContain('data-testid="upgrade-done"');
      }
    }
  });
});

test.describe('the profile settings page (T051), with JavaScript off', () => {
  test('changes the handle, names the next allowed change, and refuses a second change with that date', async ({ browser, request }) => {
    const account = await accountOf(request);
    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': account.address } });
    await context.addCookies([{ name: SESSION_COOKIE, value: account.cookie.slice(SESSION_COOKIE.length + 1), url: WEB }]);
    const page = await context.newPage();
    await page.goto('/settings/profile');
    await expect(page.getByTestId('next-handle-change')).toHaveCount(0);

    const renamed = `zq${freshLetters(10)}`;
    await page.getByLabel('Handle', { exact: true }).fill(renamed);
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByTestId('notice')).toHaveText('Your profile is saved.');
    await expect(page.getByTestId('identity-handle')).toHaveText(renamed);
    const allowedAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await expect(page.getByTestId('next-handle-change')).toContainText(allowedAt.slice(0, 7));

    await page.getByLabel('Handle', { exact: true }).fill(`zq${freshLetters(10)}`);
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByTestId('handle-error')).toContainText('less than 30 days ago');
    await expect(page.getByTestId('handle-error')).toContainText('You can change it again from');
    await expect(page.getByTestId('identity-handle')).toHaveText(renamed);

    // The old handle no longer has a page, the new one has.
    expect((await page.goto(`/u/${account.handle}`))?.status()).toBe(404);
    expect((await page.goto(`/u/${renamed}`))?.status()).toBe(200);
    await context.close();
  });

  test('says a display name is refused at its field, and a visitor or a guest gets no form', async ({ browser, request }) => {
    const account = await accountOf(request);
    const refused = await saveProfile(request, account, { handle: account.handle, displayName: 'x'.repeat(33) });
    expect(refused.status()).toBe(400);
    expect(await refused.text()).toContain('A display name has 1 to 32 characters');

    // A request context of its own: the test's `request` keeps the account's cookie.
    const signedOut = await requests.newContext();
    const visitor = await signedOut.get(`${WEB}/settings/profile`, { maxRedirects: 0, headers: { 'x-forwarded-for': freshAddress() } });
    expect([visitor.status(), visitor.headers()['location']]).toEqual([303, '/signin?done=account']);
    await signedOut.dispose();

    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'Play as a guest' }).click();
    await page.goto('/settings/profile');
    // A guest is sent to the save-progress form instead.
    expect(new URL(page.url()).pathname).toBe('/signup');
    await expect(page.getByRole('button', { name: 'Save my progress' })).toBeVisible();
    await context.close();
  });

  test('refuses a post from another origin', async ({ request }) => {
    const account = await accountOf(request);
    const answer = await request.post(`${WEB}/settings/profile`, {
      maxRedirects: 0,
      headers: { ...PAGE, origin: 'https://elsewhere.example', cookie: account.cookie, 'x-forwarded-for': account.address },
      form: { handle: `zq${freshLetters(10)}`, displayName: 'Cross Site' },
    });
    expect(answer.status()).toBe(403);
    const page = await request.get(`${WEB}/u/${account.handle}`, { headers: { 'x-forwarded-for': freshAddress() } });
    expect(page.status()).toBe(200);
    expect(await page.text()).not.toContain('Cross Site');
  });
});
