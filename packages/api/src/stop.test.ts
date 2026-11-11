import { connect, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, stopInOrder } from './stop.ts';

const LIMIT_MS = 50;

let socket: Socket | undefined;

afterEach(() => {
  socket?.destroy();
});

/** An app that answers a request at once, with its body still arriving and the connection open. */
async function listening(): Promise<{ app: FastifyInstance; port: number }> {
  const app = Fastify();
  app.addContentTypeParser('application/x-cat-toy', (_request, payload, done) =>
    done(null, payload),
  );
  app.post('/toys', async (request, reply) => {
    request.raw.resume();
    return reply.header('Connection', 'keep-alive').code(403).send({});
  });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, port: Number(new URL(address).port) };
}

/** Starts a request with `declared` bytes of body, of which `sent` go now; resolves on the answer. */
async function post(port: number, declared: number, sent: number): Promise<Socket> {
  const client = connect(port, '127.0.0.1');
  socket = client;
  const answered = new Promise((resolve) => client.once('data', resolve));
  client.write(
    `POST /toys HTTP/1.1\r\nHost: cat.local\r\nContent-Type: application/x-cat-toy\r\nContent-Length: ${declared}\r\n\r\n${'x'.repeat(sent)}`,
  );
  await answered;
  return client;
}

describe('closeApp', () => {
  it('does not wait for a body that never finishes', async () => {
    const { app, port } = await listening();
    await post(port, 10, 3);
    await expect(closeApp(app, LIMIT_MS)).resolves.toBeUndefined();
  });

  it('does not wait for a connection that went idle after the stop began', async () => {
    const { app, port } = await listening();
    const client = await post(port, 10, 3);
    const closed = closeApp(app, LIMIT_MS);
    await delay(LIMIT_MS / 5);
    client.write('x'.repeat(7));
    await expect(closed).resolves.toBeUndefined();
  });
});

describe('stopInOrder', () => {
  it('runs every step after one that fails and reports the failure by name', async () => {
    const ran: string[] = [];
    const failed: Array<[string, unknown]> = [];
    const lost = new Error('the database went away');
    await stopInOrder(
      [
        ['requests', async () => void ran.push('requests')],
        [
          'printers',
          async () => {
            throw lost;
          },
        ],
        ['database', async () => void ran.push('database')],
      ],
      (step, error) => failed.push([step, error]),
    );
    expect(ran).toEqual(['requests', 'database']);
    expect(failed).toEqual([['printers', lost]]);
  });
});
