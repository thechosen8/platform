import { randomInt } from 'node:crypto';
import { expect, test, type APIRequestContext, type APIResponse, type PlaywrightWorkerArgs } from '@playwright/test';
import { RENEWED_COOKIE_LINE, STAND_IN_IDENTITY, type RecordedRequest } from '../stack.ts';

// The web app's server side is a trust boundary of its own (review of PR #35, findings 3, 7, 8
// and 9): it stands between the browser and the server, with the player's cookie in its hands.
// These tests send requests no page of ours would send and look at what comes back, and, through
// the stand-in server of tests/stack.ts, at what the app itself sends on. Every value is made up.

const WEB = process.env['C8_WEB_URL'] ?? '';
/** The second web app, whose server is the stand-in. */
const STAND_IN_WEB = process.env['C8_STAND_IN_WEB_URL'] ?? '';
const STAND_IN = process.env['C8_STAND_IN_URL'] ?? '';
const SESSION_COOKIE = 'chosen8.session_token';
const FOREIGN_ORIGIN = 'https://elsewhere.example';

function freshAddress(): string {
  const part = () => randomInt(0x10000).toString(16);
  return `2001:db8:${part()}:${part()}::${randomInt(1, 0xffff).toString(16)}`;
}

/**
 * A client without cookies. The test's own `request` keeps the cookies it is handed, as a browser
 * does, so a second guest made with it would be the first one again.
 */
let opened: APIRequestContext[] = [];
async function fresh(playwright: PlaywrightWorkerArgs['playwright']): Promise<APIRequestContext> {
  const context = await playwright.request.newContext();
  opened.push(context);
  return context;
}
test.afterEach(async () => {
  for (const context of opened) await context.dispose();
  opened = [];
});

/** `POST /play/guest` as a page of the app would send it, unless `headers` say otherwise. */
function playAsGuest(request: APIRequestContext, base: string, headers: Record<string, string>, body?: { contentType: string; data: string }): Promise<APIResponse> {
  return request.post(`${base}/play/guest`, {
    maxRedirects: 0,
    headers: { ...(body === undefined ? {} : { 'content-type': body.contentType }), ...headers },
    ...(body === undefined ? {} : { data: body.data }),
  });
}

const sessionCookies = (response: APIResponse): string[] =>
  response
    .headersArray()
    .filter((header) => header.name.toLowerCase() === 'set-cookie' && header.value.startsWith(`${SESSION_COOKIE}=`))
    .map((header) => header.value);

/** What the stand-in server was sent since it was last asked. */
async function recorded(request: APIRequestContext): Promise<RecordedRequest[]> {
  return (await (await request.get(`${STAND_IN}/__recorded`)).json()) as RecordedRequest[];
}

async function webLog(request: APIRequestContext): Promise<string[]> {
  const { text } = (await (await request.get(`${STAND_IN}/__weblog`)).json()) as { text: string };
  return text.split('\n').filter((line) => line.includes('"msg"'));
}

test.describe('the client address is the proxy\'s, never the browser\'s', () => {
  test('a forged first entry of X-Forwarded-For changes nothing: the last one is counted', async ({ playwright }) => {
    const real = freshAddress();
    // Three guests, each claiming to come from somewhere else; all three are counted on `real`.
    for (let i = 0; i < 3; i += 1) {
      const made = await playAsGuest(await fresh(playwright), WEB, { origin: WEB, 'x-forwarded-for': `${freshAddress()}, ${real}` });
      expect(made.status()).toBe(303);
      expect(made.headers()['location']).toBe('/');
      expect(sessionCookies(made)).toHaveLength(1);
    }
    const fourth = await playAsGuest(await fresh(playwright), WEB, { origin: WEB, 'x-forwarded-for': `${freshAddress()}, ${real}` });
    expect(fourth.status()).toBe(303);
    expect(fourth.headers()['location']).toBe('/?guest=limit');
    expect(sessionCookies(fourth)).toEqual([]);

    // And the other way round: naming the used-up address as the forged entry spends nothing of it
    // and blocks nobody else.
    const other = await playAsGuest(await fresh(playwright), WEB, { origin: WEB, 'x-forwarded-for': `${real}, ${freshAddress()}` });
    expect(other.headers()['location']).toBe('/');
    expect(sessionCookies(other)).toHaveLength(1);
  });
});

test.describe('a request from another site makes no guest', () => {
  const bodies = [
    { name: 'a form', body: { contentType: 'application/x-www-form-urlencoded', data: '' } },
    { name: 'text/plain', body: { contentType: 'text/plain', data: 'x' } },
    { name: 'JSON', body: { contentType: 'application/json', data: '{}' } },
    { name: 'no body', body: undefined },
  ];
  const origins: Array<{ name: string; headers: Record<string, string> }> = [
    { name: 'a foreign Origin', headers: { origin: FOREIGN_ORIGIN } },
    { name: 'no Origin', headers: {} },
    { name: 'Origin: null', headers: { origin: 'null' } },
  ];

  test('POST /play/guest is refused for every foreign origin and content type, and spends nothing', async ({ playwright }) => {
    const address = freshAddress();
    for (const origin of origins) {
      for (const { name, body } of bodies) {
        const refused = await playAsGuest(await fresh(playwright), WEB, { ...origin.headers, 'x-forwarded-for': address }, body);
        expect(refused.status(), `${origin.name}, ${name}`).toBe(403);
        expect(sessionCookies(refused), `${origin.name}, ${name}`).toEqual([]);
        expect(refused.headers()['location']).toBeUndefined();
      }
    }
    // An origin that only begins like ours is foreign too.
    const lookalike = await playAsGuest(await fresh(playwright), WEB, { origin: `${WEB}.elsewhere.example`, 'x-forwarded-for': address }, bodies[2]?.body);
    expect(lookalike.status()).toBe(403);

    // Twelve refusals later the address still has all three of its guests: none was made.
    for (let i = 0; i < 3; i += 1) {
      const made = await playAsGuest(await fresh(playwright), WEB, { origin: WEB, 'x-forwarded-for': address }, bodies[2]?.body);
      expect(made.headers()['location']).toBe('/');
      expect(sessionCookies(made)).toHaveLength(1);
    }
  });

  test('the refusal reaches no server: the stand-in receives nothing', async ({ request }) => {
    test.skip(STAND_IN === '', 'needs the stand-in server of tests/stack.ts');
    await recorded(request);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const refused = await request.fetch(`${STAND_IN_WEB}/play/guest`, { method, maxRedirects: 0, headers: { origin: FOREIGN_ORIGIN, 'content-type': 'application/json' }, data: '{}' });
      expect(refused.status(), method).toBe(403);
    }
    expect(await recorded(request)).toEqual([]);
  });
});

test.describe('what the web app sends to the server', () => {
  test.skip(STAND_IN === '', 'needs the stand-in server of tests/stack.ts');

  /** The headers a `fetch` of the web app's runtime adds by itself. */
  const OWN_HEADERS = ['host', 'connection', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode', 'user-agent', 'content-length', 'content-type'];
  const FORWARDED = ['origin', 'cookie', 'x-forwarded-for'];
  const real = '2001:db8:77:1::7';
  const browserHeaders = {
    cookie: 'chosen8.session_token=browser-fixture.made-up; other=1',
    authorization: 'Bearer forged-fixture',
    'x-real-ip': '203.0.113.9',
    'x-forwarded-for': `203.0.113.200, ${real}`,
    'x-forwarded-host': 'elsewhere.example',
    'x-forwarded-proto': 'https',
    forwarded: 'for=203.0.113.201;host=elsewhere.example',
    'x-made-up': 'made-up',
    'user-agent': 'fixture-browser/1.0',
    referer: `${FOREIGN_ORIGIN}/page`,
  };

  function expectOnlyWhatIsForwarded(call: RecordedRequest | undefined): void {
    expect(call).toBeDefined();
    const headers = call?.headers ?? {};
    expect(headers['origin']).toBe(STAND_IN_WEB);
    expect(headers['cookie']).toBe(browserHeaders.cookie);
    // The one address the proxy reported, not the list the browser sent.
    expect(headers['x-forwarded-for']).toBe(real);
    for (const name of ['authorization', 'x-real-ip', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-made-up', 'referer']) {
      expect(headers[name], name).toBeUndefined();
    }
    expect(headers['user-agent']).not.toBe(browserHeaders['user-agent']);
    // Nothing else either: every header is one of the three, or the runtime's own.
    expect(Object.keys(headers).filter((name) => !FORWARDED.includes(name) && !OWN_HEADERS.includes(name))).toEqual([]);
  }

  test('the page request\'s call carries Origin, Cookie and the one address, and nothing else of the browser\'s', async ({ request }) => {
    await recorded(request);
    const page = await request.get(`${STAND_IN_WEB}/`, { headers: browserHeaders });
    expect(page.status()).toBe(200);
    const calls = await recorded(request);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /api/me']);
    expectOnlyWhatIsForwarded(calls[0]);
  });

  test('the guest sign-in call carries the same and nothing else', async ({ request }) => {
    await recorded(request);
    const made = await playAsGuest(request, STAND_IN_WEB, { ...browserHeaders, origin: STAND_IN_WEB }, { contentType: 'application/x-www-form-urlencoded', data: 'made-up=1' });
    expect(made.status()).toBe(303);
    const calls = await recorded(request);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /api/auth/sign-in/anonymous']);
    expectOnlyWhatIsForwarded(calls[0]);
    expect(calls[0]?.headers['content-type']).toBe('application/json');
  });

  test('without a client address the header is left out, not made up', async ({ request }) => {
    await recorded(request);
    const { 'x-forwarded-for': _left, ...withoutAddress } = browserHeaders;
    await request.get(`${STAND_IN_WEB}/`, { headers: withoutAddress, failOnStatusCode: false });
    for (const call of await recorded(request)) expect(call.headers['x-forwarded-for']).toBeUndefined();
  });

  test('a renewed session cookie reaches the browser, on an answer nothing may keep', async ({ request }) => {
    const page = await request.get(`${STAND_IN_WEB}/`, { headers: { cookie: 'chosen8.session_token=old-fixture.made-up; fixture-mode=renew' } });
    expect(page.status()).toBe(200);
    expect(sessionCookies(page)).toEqual([RENEWED_COOKIE_LINE]);
    expect(page.headers()['cache-control']).toBe('private, no-store');
    expect(await page.text()).toContain(STAND_IN_IDENTITY.handle);
  });

  test('with the server unreachable the page is a visitor\'s and one line names the error, nothing else', async ({ request }) => {
    const before = (await webLog(request)).length;
    const page = await request.get(`${STAND_IN_WEB}/`, { headers: { cookie: 'chosen8.session_token=down-fixture.made-up; fixture-mode=drop', 'x-forwarded-for': real } });
    expect(page.status()).toBe(200);
    expect(await page.text()).toContain('Play as a guest');
    const play = await playAsGuest(request, STAND_IN_WEB, { origin: STAND_IN_WEB, cookie: 'chosen8.session_token=down-fixture.made-up; fixture-mode=drop', 'x-forwarded-for': real });
    expect(play.status()).toBe(303);
    expect(play.headers()['location']).toBe('/?guest=unavailable');

    const lines = (await webLog(request)).slice(before);
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      const entry = JSON.parse(line) as Record<string, unknown>;
      expect(Object.keys(entry).sort()).toEqual(['error', 'level', 'msg']);
      expect(entry).toMatchObject({ level: 'warn', msg: 'server_unreachable' });
      expect(entry['error']).toMatch(/^[A-Za-z]+$/);
    }
    // Neither the cookie nor an address is in anything the app printed.
    const everything = (await webLog(request)).join('\n');
    for (const secret of ['down-fixture', 'browser-fixture', '127.0.0.1', real]) expect(everything).not.toContain(secret);
  });
});

test.describe('an answer that is one player\'s own is kept by nobody', () => {
  test('pages for a request with a cookie are private and not stored; a visitor\'s page is not marked', async ({ playwright }) => {
    const visitor = await (await fresh(playwright)).get(`${WEB}/`);
    expect(visitor.status()).toBe(200);
    expect(visitor.headers()['cache-control'] ?? '').not.toContain('no-store');

    const made = await playAsGuest(await fresh(playwright), WEB, { origin: WEB, 'x-forwarded-for': freshAddress() });
    const cookie = sessionCookies(made)[0]?.split(';')[0] ?? '';
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    const own = await (await fresh(playwright)).get(`${WEB}/`, { headers: { cookie } });
    expect(await own.text()).toMatch(/guest-[0-9a-hjkmnp-tv-z]{6}/);
    expect(own.headers()['cache-control']).toBe('private, no-store');

    // A cookie that names no session: the server may still answer with a line that clears it.
    const stale = await (await fresh(playwright)).get(`${WEB}/`, { headers: { cookie: `${SESSION_COOKIE}=made-up.made-up` } });
    expect(stale.status()).toBe(200);
    expect(stale.headers()['cache-control']).toBe('private, no-store');
  });
});
