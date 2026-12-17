import { randomInt } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

// T022 (spec Story 1, SC-003): a visitor becomes a guest with one click, sees who they are, and
// stays that guest. The stack is started by tests/stack.ts. Every value here is made up.

const WEB = process.env['C8_WEB_URL'] ?? '';
const GUEST_HANDLE = /^guest-[0-9a-hjkmnp-tv-z]{6}$/;
const SESSION_COOKIE = 'chosen8.session_token';

/**
 * A client address of this test's own. Guest creation is limited per address, counted in Redis
 * for an hour, so a fixed address would run out after three guests.
 */
function freshAddress(): string {
  const part = () => randomInt(0x10000).toString(16);
  return `2001:db8:${part()}:${part()}::${randomInt(1, 0xffff).toString(16)}`;
}

test.use({ baseURL: WEB });

test.beforeAll(() => {
  expect(WEB, 'the web address from tests/stack.ts').toMatch(/^http/);
});

/** Fails the test on any console error or uncaught exception of the page. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.status()}: ${new URL(response.url()).pathname}`);
  });
  return problems;
}

async function becomeGuest(page: Page): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Play as a guest' }).click();
  await expect(page.getByTestId('identity-badge')).toBeVisible();
  return (await page.getByTestId('identity-handle').innerText()).trim();
}

async function sessionCookie(context: BrowserContext) {
  return (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
}

test.describe('play as a guest', () => {
  test('a fresh browser has no identity, and one click gives one in under 3 seconds', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WEB, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    const problems = watch(page);

    await page.goto('/');
    await expect(page.getByTestId('identity-badge')).toHaveCount(0);
    await expect(page.getByTestId('save-progress')).toHaveCount(0);
    expect(await sessionCookie(context)).toBeUndefined();
    const play = page.getByRole('button', { name: 'Play as a guest' });
    await expect(play).toBeVisible();
    // Nothing to fill in (SC-003: zero form fields).
    await expect(page.locator('form input:not([type=hidden]), form select, form textarea')).toHaveCount(0);

    const clicked = Date.now();
    await play.click();
    const badge = page.getByTestId('identity-badge');
    await expect(badge).toBeVisible();
    const elapsed = Date.now() - clicked;
    expect(elapsed, 'from the click to the identity on the page').toBeLessThan(3000);

    // The identity: a generated handle, a generated avatar, and the guest marker in words.
    const handle = (await page.getByTestId('identity-handle').innerText()).trim();
    expect(handle).toMatch(GUEST_HANDLE);
    await expect(page.getByTestId('guest-marker')).toHaveText('Guest');
    await expect(badge.locator('svg')).toHaveCount(1);
    await expect(badge.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    await expect(badge.locator('svg text')).toHaveText('G');
    await expect(page.getByTestId('playing-as')).toContainText(handle);
    await expect(play).toHaveCount(0);

    // The save-progress prompt, with its link (the form behind it is a later task).
    const prompt = page.getByTestId('save-progress');
    await expect(prompt).toContainText('guest');
    await expect(prompt.getByRole('link', { name: 'Save your progress' })).toHaveAttribute('href', '/signup');

    // The address shows no trace of the form post, and a reload does not post again.
    expect(new URL(page.url()).pathname).toBe('/');
    expect(new URL(page.url()).search).toBe('');

    // Reload: the same identity.
    await page.reload();
    await expect(page.getByTestId('identity-handle')).toHaveText(handle);
    await expect(page.getByTestId('guest-marker')).toHaveText('Guest');
    await expect(page.getByTestId('save-progress')).toBeVisible();

    // A new page in the same browser: the same identity.
    const second = await context.newPage();
    const secondProblems = watch(second);
    await second.goto('/');
    await expect(second.getByTestId('identity-handle')).toHaveText(handle);
    await expect(second.getByTestId('guest-marker')).toHaveText('Guest');

    expect([...problems, ...secondProblems]).toEqual([]);
    await context.close();
  });

  test('the session cookie is out of reach of scripts and outlives the browser session', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WEB, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    await becomeGuest(page);

    const cookie = await sessionCookie(context);
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Lax');
    expect(cookie?.path).toBe('/');
    // Kept for at least 30 days (FR-002), so closing the browser does not end the guest.
    expect((cookie?.expires ?? 0) - Date.now() / 1000).toBeGreaterThan(30 * 24 * 60 * 60 - 60);
    expect(await page.evaluate(() => document.cookie)).not.toContain(SESSION_COOKIE);
    // Nothing of the identity that the page does not show is in the page: no address, no token.
    const html = await page.content();
    expect(html).not.toContain('placeholder.invalid');
    expect(html).not.toContain(decodeURIComponent(cookie?.value ?? '-').split('.')[0] ?? '-');
    await context.close();
  });

  test('works with JavaScript off, as a plain form post', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: false, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByTestId('identity-badge')).toHaveCount(0);
    await page.getByRole('button', { name: 'Play as a guest' }).click();

    await expect(page.getByTestId('identity-badge')).toBeVisible();
    const handle = (await page.getByTestId('identity-handle').innerText()).trim();
    expect(handle).toMatch(GUEST_HANDLE);
    await expect(page.getByTestId('guest-marker')).toHaveText('Guest');
    await expect(page.getByTestId('identity-badge').locator('svg')).toHaveCount(1);
    await expect(page.getByTestId('save-progress').getByRole('link', { name: 'Save your progress' })).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('identity-handle')).toHaveText(handle);
    await context.close();
  });

  test('another browser is another guest, and sees nothing of the first', async ({ browser }) => {
    const first = await browser.newContext({ baseURL: WEB, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const second = await browser.newContext({ baseURL: WEB, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const firstPage = await first.newPage();
    const secondPage = await second.newPage();
    const firstHandle = await becomeGuest(firstPage);

    // Before it plays, the second browser is a visitor.
    await secondPage.goto('/');
    await expect(secondPage.getByTestId('identity-badge')).toHaveCount(0);
    expect(await secondPage.content()).not.toContain(firstHandle);

    const secondHandle = await becomeGuest(secondPage);
    expect(secondHandle).not.toBe(firstHandle);
    expect(await secondPage.content()).not.toContain(firstHandle);
    await firstPage.reload();
    await expect(firstPage.getByTestId('identity-handle')).toHaveText(firstHandle);
    expect(await firstPage.content()).not.toContain(secondHandle);
    await first.close();
    await second.close();
  });

  test('the fourth guest from one address in an hour is told to try later or create an account', async ({ browser }) => {
    const address = freshAddress();
    for (let i = 0; i < 3; i += 1) {
      const context = await browser.newContext({ baseURL: WEB, extraHTTPHeaders: { 'x-forwarded-for': address } });
      expect(await becomeGuest(await context.newPage())).toMatch(GUEST_HANDLE);
      await context.close();
    }
    const context = await browser.newContext({ baseURL: WEB, extraHTTPHeaders: { 'x-forwarded-for': address } });
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'Play as a guest' }).click();
    const refused = page.getByRole('alert');
    await expect(refused).toContainText('Try again later');
    await expect(refused).toContainText('create an account');
    await expect(page.getByTestId('identity-badge')).toHaveCount(0);
    expect(await sessionCookie(context)).toBeUndefined();
    // The visitor can still try again from the same page.
    await expect(page.getByRole('button', { name: 'Play as a guest' })).toBeVisible();
    await context.close();
  });

  test('a made-up reason in the address shows nothing of it', async ({ page }) => {
    await page.goto('/?guest=%3Cb%3Emade-up%3C%2Fb%3E');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await page.content()).not.toContain('made-up');
  });

  test('the play button is big enough to tap and reachable by keyboard', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WEB, viewport: { width: 360, height: 740 }, extraHTTPHeaders: { 'x-forwarded-for': freshAddress() } });
    const page = await context.newPage();
    await page.goto('/');
    const play = page.getByRole('button', { name: 'Play as a guest' });
    const box = await play.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);

    // Tab to it (after the site name and the header's two account links) and press Enter.
    for (let presses = 0; presses < 4; presses += 1) await page.keyboard.press('Tab');
    await expect(play).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('guest-marker')).toHaveText('Guest');
    // Nothing runs off the side of a phone screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await context.close();
  });
});
