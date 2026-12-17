import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { clientAddress, originGuard, type AppEnv } from '../src/middleware/session.ts';

describe('clientAddress: the one place that reads the proxy header (research D4)', () => {
  const read = (value: string | undefined) => clientAddress(new Headers(value === undefined ? {} : { 'x-forwarded-for': value }));

  it('takes exactly one IP address', () => {
    expect(read('203.0.113.7')).toBe('203.0.113.7');
    expect(read(' 203.0.113.7 ')).toBe('203.0.113.7');
  });

  it('gives an IPv6 address as its /64 network, in the library\'s form (finding 13)', () => {
    expect(read('2001:db8::7')).toBe('2001:0db8:0000:0000:0000:0000:0000:0000');
    expect(read('2001:DB8:AB:CD:1:2:3:4')).toBe('2001:0db8:00ab:00cd:0000:0000:0000:0000');
    // Two addresses of one /64 are one client; the next /64 is another.
    expect(read('2001:db8:1:2:aaaa::1')).toBe(read('2001:db8:1:2:bbbb::2'));
    expect(read('2001:db8:1:3::1')).not.toBe(read('2001:db8:1:2::1'));
    expect(read('::1')).toBe('0000:0000:0000:0000:0000:0000:0000:0000');
  });

  it('gives an IPv4 address written inside IPv6 as that IPv4 address (finding 13)', () => {
    for (const mapped of ['::ffff:203.0.113.7', '::FFFF:203.0.113.7', '::ffff:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7', '0000:0000:0000:0000:0000:ffff:cb00:7107']) {
      expect(read(mapped), mapped).toBe('203.0.113.7');
    }
    // The library maps the hex form only when it is written in lower case (its comparison with
    // `ffff` is case-sensitive) and files the upper-case form under an all-zero /64. Here both are
    // the IPv4 address; the proxy writes lower case, so the two agree on what it sends.
    expect(read('::FFFF:CB00:7107')).toBe('203.0.113.7');
    // Not the mapped range: an ordinary IPv6 address.
    expect(read('::fffe:203.0.113.7')).toBe('0000:0000:0000:0000:0000:0000:0000:0000');
  });

  it('takes no address with a zone', () => {
    expect(read('fe80::1%eth0')).toBeNull();
  });

  it('treats a list, a name or anything else as no address', () => {
    for (const value of [undefined, '', '203.0.113.7, 198.51.100.1', '198.51.100.1,203.0.113.7', 'localhost', 'unknown', '203.0.113.7:4000', '203.0.113']) {
      expect(read(value), String(value)).toBeNull();
    }
  });

  it('does not read other headers a client could set', () => {
    expect(clientAddress(new Headers({ 'x-real-ip': '203.0.113.7', forwarded: 'for=203.0.113.7', 'cf-connecting-ip': '203.0.113.7' }))).toBeNull();
  });
});

describe('originGuard', () => {
  const app = new Hono<AppEnv>()
    .use('*', originGuard(['https://chosen8.example', 'https://app.chosen8.example']))
    .all('/thing', (c) => c.text('reached'));

  const send = (method: string, headers: Record<string, string>) => app.request('/thing', { method, headers });

  it('lets reading requests through without an Origin', async () => {
    expect((await send('GET', {})).status).toBe(200);
    expect((await send('HEAD', {})).status).toBe(200);
  });

  it('compares the Origin as a string: case, port and trailing characters all count', async () => {
    expect((await send('POST', { origin: 'https://chosen8.example' })).status).toBe(200);
    for (const origin of ['https://CHOSEN8.example', 'https://chosen8.example:443', 'https://chosen8.example.elsewhere.example', 'https://chosen8.example/', 'null', '']) {
      const response = await send('POST', { origin });
      expect(response.status, origin).toBe(403);
      expect(await response.json()).toEqual({ code: 'ORIGIN_NOT_ALLOWED', message: expect.any(String) as string });
    }
  });

  it('treats a method it does not know as mutating', async () => {
    expect((await send('PURGE', {})).status).toBe(403);
    expect((await send('post', { origin: 'https://elsewhere.example' })).status).toBe(403);
  });

  it('refuses a token that comes with an Origin outside the list, also for reading', async () => {
    expect((await send('GET', { origin: 'https://elsewhere.example', authorization: 'Bearer fixture' })).status).toBe(403);
    expect((await send('GET', { origin: 'https://app.chosen8.example', authorization: 'Bearer fixture' })).status).toBe(200);
    expect((await send('GET', { authorization: 'Bearer fixture' })).status).toBe(200);
  });
});
