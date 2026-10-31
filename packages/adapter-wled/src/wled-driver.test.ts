import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertAllowedAddress,
  isPrivateIPv4,
  parseWledAddress,
  WledAddressRefused,
} from './network-limits.ts';
import { createWledDriver, parseWledState, WledError, wledStateBody } from './wled-driver.ts';

interface Seen {
  method: string;
  url: string;
  body: string;
}

let server: Server | null = null;

afterEach(async () => {
  await new Promise<void>((resolve) =>
    server === null ? resolve() : server.close(() => resolve()),
  );
  server = null;
});

/** A fake controller on the loopback; tests reach it only with the address limit lifted. */
async function controller(
  answer: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ address: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', body });
      answer(req, res);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { address: `127.0.0.1:${port}`, seen };
}

const json = (value: unknown) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};

const open = { allowPublicAddresses: true };

describe('WLED over HTTP', () => {
  it('set on sends POST /json/state with on and bri only', async () => {
    const { address, seen } = await controller(json({ success: true }));
    await createWledDriver(address, open).set({
      on: true,
      level: { brightnessPct: 50, colour: null },
    });
    expect(seen).toEqual([{ method: 'POST', url: '/json/state', body: '{"on":true,"bri":128}' }]);
  });

  it('set off sends on false and nothing else', async () => {
    const { address, seen } = await controller(json({ success: true }));
    await createWledDriver(address, open).set({ on: false, level: null });
    expect(seen.map((s) => s.body)).toEqual(['{"on":false}']);
  });

  it('a colour adds one segment with col and nothing else', () => {
    expect(wledStateBody({ on: true, level: { brightnessPct: 100, colour: '#ffcc00' } })).toEqual({
      on: true,
      bri: 255,
      seg: [{ col: [[255, 204, 0]] }],
    });
  });

  it('bri stays within 1 to 255 whatever the level says', () => {
    expect(wledStateBody({ on: true, level: { brightnessPct: 0, colour: null } }).bri).toBe(1);
    expect(wledStateBody({ on: true, level: { brightnessPct: 400, colour: null } }).bri).toBe(255);
  });

  it('read parses GET /json/state', async () => {
    const { address, seen } = await controller(
      json({
        on: true,
        bri: 128,
        seg: [
          {
            col: [
              [255, 204, 0],
              [0, 0, 0],
            ],
          },
        ],
        extra: 'ignored',
      }),
    );
    expect(await createWledDriver(address, open).read()).toEqual({
      on: true,
      level: { brightnessPct: 50, colour: '#ffcc00' },
    });
    expect(seen).toEqual([{ method: 'GET', url: '/json/state', body: '' }]);
    expect(parseWledState({ on: false, bri: 10 })).toEqual({ on: false, level: null });
    expect(() => parseWledState({ bri: 10 })).toThrow(WledError);
  });

  it.each(['192.168.1.20', '10.0.0.5', '172.16.0.9', '172.31.255.1'])(
    '%s is allowed',
    async (ip) => {
      expect(isPrivateIPv4(ip)).toBe(true);
      await expect(assertAllowedAddress(ip)).resolves.toBeUndefined();
    },
  );

  it.each(['8.8.8.8', '127.0.0.1', '169.254.169.254', '172.32.0.1', '0.0.0.0'])(
    '%s is refused',
    async (ip) => {
      await expect(assertAllowedAddress(ip)).rejects.toThrow(WledAddressRefused);
    },
  );

  it.each(['::1', '[::1]:80', 'http://192.168.1.20', '192.168.1.20/json', 'cat@192.168.1.20', ''])(
    '%j is not an address the driver takes',
    (address) => {
      expect(() => parseWledAddress(address)).toThrow(WledAddressRefused);
    },
  );

  it('a host and a port are read', () => {
    expect(parseWledAddress('mittens-wled.lan:8080')).toEqual({
      host: 'mittens-wled.lan',
      port: 8080,
    });
    expect(parseWledAddress('192.168.1.20')).toEqual({ host: '192.168.1.20', port: 80 });
    expect(() => parseWledAddress('192.168.1.20:0')).toThrow(WledAddressRefused);
  });

  it('a name that resolves to a public address is refused', async () => {
    const resolve = async () => ['192.168.1.20', '8.8.8.8'];
    await expect(assertAllowedAddress('mittens-wled.lan', { resolve })).rejects.toThrow(
      WledAddressRefused,
    );
  });

  it('a name that resolved privately at save but publicly at connect is refused', async () => {
    const { seen } = await controller(json({ success: true }));
    const answers = [['192.168.1.20'], ['8.8.8.8']];
    const resolve = async () => answers.shift() ?? [];
    await assertAllowedAddress('mittens-wled.lan', { resolve });
    const driver = createWledDriver('mittens-wled.lan', { resolve });
    await expect(driver.set({ on: true, level: null })).rejects.toThrow(WledAddressRefused);
    expect(seen).toEqual([]);
  });

  it('a public IP address is refused before anything is sent', async () => {
    const { address, seen } = await controller(json({ success: true }));
    await expect(createWledDriver(address).set({ on: false, level: null })).rejects.toThrow(
      WledAddressRefused,
    );
    expect(seen).toEqual([]);
  });

  it('a name is connected to the address it was checked as', async () => {
    const { address, seen } = await controller(json({ success: true }));
    const port = address.split(':')[1];
    const driver = createWledDriver(`mittens-wled.lan:${port}`, {
      allowPublicAddresses: true,
      resolve: async () => ['127.0.0.1'],
    });
    await driver.set({ on: false, level: null });
    expect(seen).toHaveLength(1);
  });

  it('a redirect response is not followed', async () => {
    const { address, seen } = await controller((_req, res) => {
      res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' });
      res.end();
    });
    await expect(createWledDriver(address, open).set({ on: false, level: null })).rejects.toThrow(
      'answered 302',
    );
    expect(seen).toHaveLength(1);
  });

  it('a request that takes too long is aborted', async () => {
    const { address } = await controller(() => {
      // Never answers.
    });
    await expect(createWledDriver(address, { ...open, timeoutMs: 100 }).read()).rejects.toThrow(
      'did not answer in time',
    );
  });

  it('times out after 3 seconds by default', async () => {
    const { address } = await controller(() => {});
    const started = performance.now();
    await expect(createWledDriver(address, open).read()).rejects.toThrow(WledError);
    expect(performance.now() - started).toBeGreaterThanOrEqual(2_900);
  }, 6_000);

  it('a reply over 64 KB is dropped and rejects', async () => {
    const { address } = await controller((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ on: true, padding: 'x'.repeat(70 * 1024) }));
    });
    await expect(createWledDriver(address, open).read()).rejects.toThrow('more than 64 KB');
  });

  it('a reply that is not JSON rejects', async () => {
    const { address } = await controller((_req, res) => {
      res.writeHead(200);
      res.end('<html>cat toys</html>');
    });
    await expect(createWledDriver(address, open).read()).rejects.toThrow(WledError);
  });

  it('allowPublicAddresses true allows a public address', async () => {
    await expect(assertAllowedAddress('8.8.8.8', open)).resolves.toBeUndefined();
  });

  it('no other path or method can be produced', async () => {
    const { address, seen } = await controller(json({ on: false }));
    const driver = createWledDriver(address, open);
    await driver.read();
    await driver.set({ on: true, level: { brightnessPct: 10, colour: '#00ff00' } });
    await driver.set({ on: false, level: null });
    expect(new Set(seen.map((s) => `${s.method} ${s.url}`))).toEqual(
      new Set(['GET /json/state', 'POST /json/state']),
    );
    expect(Object.keys(driver).sort()).toEqual(['read', 'set']);
  });
});
