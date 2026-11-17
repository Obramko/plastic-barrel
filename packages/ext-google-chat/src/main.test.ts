import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createTestApp } from '@plastic-barrel/api/testing';
import { describe, expect, it } from 'vitest';
import { FakeChat } from './fake-chat.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

/** Starts the entry point and keeps it running; `output()` is everything it wrote so far. */
function launch(env: Record<string, string>): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  return { child, output: () => output };
}

async function until(condition: () => Promise<boolean> | boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });
}

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('main', () => {
  it('exits with every configuration problem and no token in the output', async () => {
    const { child, output } = launch({ PB_API_TOKEN: 'laser-mouse-secret' });
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    expect(child.exitCode).toBe(1);
    expect(output()).toMatch(/\[google-chat\] Invalid configuration/);
    expect(output()).not.toContain('laser-mouse-secret');
  });

  it('answers verified events, refuses the rest and reports when Google last called', async () => {
    const t = await createTestApp();
    const google = await FakeChat.start();
    let running: ChildProcess | undefined;
    try {
      await t.createUser('tabby', 'purr-purr', ['admin']);
      const admin = await t.login('tabby', 'purr-purr');
      await t.app.inject({
        method: 'PUT',
        url: '/api/settings/farm',
        cookies: { pb_session: admin },
        payload: { publicUrl: 'https://farm.catfarm.example' },
      });
      const apiToken = (
        await t.app.inject({
          method: 'POST',
          url: '/api/tokens',
          cookies: { pb_session: admin },
          payload: {
            name: 'google-chat',
            permissions: [
              'channels.link',
              'channels.credentials',
              'notifications.view',
              'printers.view',
            ],
          },
        })
      ).json().token as string;
      const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
      const port = await freePort();
      const app = launch({
        PB_API_URL: baseUrl,
        PB_API_TOKEN: apiToken,
        PB_GOOGLE_CHAT_PORT: String(port),
        GOOGLE_CHAT_API_ROOT: google.url,
        GOOGLE_CHAT_CERTS_URL: google.certsUrl,
        GOOGLE_CHAT_FAKE_TOKEN: 'fake-whiskers',
      });
      running = app.child;
      await until(() => /listening for Google Chat events/.test(app.output()), 'the endpoint');

      const url = `http://127.0.0.1:${port}/ext/google-chat/events`;
      const event = {
        type: 'ADDED_TO_SPACE',
        space: { name: 'spaces/AAAAginger', spaceType: 'DIRECT_MESSAGE' },
        user: { name: 'users/202', displayName: 'Ginger' },
      };
      const post = (token: string) =>
        fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
      const forged = google.signToken(
        'https://farm.catfarm.example/ext/google-chat/events',
        new Date(),
        {},
        'stranger',
      );
      expect((await post(forged)).status).toBe(401);
      await until(() => /refused an event/.test(app.output()), 'the refusal in the log');
      expect(await t.channels.bot('google-chat')).toBeNull();

      const good = google.signToken(
        'https://farm.catfarm.example/ext/google-chat/events',
        new Date(),
      );
      const answer = await post(good);
      expect(answer.status).toBe(200);
      // Ginger is not linked yet: the bot offers the button to connect.
      expect(await answer.json()).toMatchObject({
        text: 'I don’t know who you are on the farm yet.',
      });
      await until(
        async () => (await t.channels.bot('google-chat'))?.lastEventAt != null,
        'the report of the last event',
      );
      // Once Ginger links the chat, a command is answered through the Chat API.
      await t.createUser('ginger', 'meow-meow', ['operator']);
      const code = (
        await t.app.inject({
          method: 'POST',
          url: '/api/channel-links/codes',
          cookies: { pb_session: await t.login('ginger', 'meow-meow') },
          payload: { channel: 'google-chat' },
        })
      ).json().code as string;
      const say = (text: string) =>
        fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${good}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            ...event,
            type: 'MESSAGE',
            message: { text, argumentText: text },
          }),
        });
      const linked = (await (await say(`/link ${code}`)).json()) as { text?: string };
      expect(linked.text).toMatch(/^Done\./);
      const status = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${good}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...event,
          type: 'MESSAGE',
          message: { text: '/status', argumentText: '/status' },
        }),
      });
      expect(status.status).toBe(200);
      await until(
        () =>
          google
            .messagesIn('spaces/AAAAginger')
            .some(
              (message) =>
                /Printers|printers/.test(message.text ?? '') && !message.text?.startsWith('Done'),
            ),
        'the answer to /status',
      );
      expect(google.requests.at(-1)?.token).toBe('fake-whiskers');
      expect(app.output()).not.toContain(forged.split('.')[1] ?? '');
      expect(app.output()).not.toContain(apiToken);
    } finally {
      if (running !== undefined) await stopped(running);
      await google.stop();
      await t.close();
    }
  }, 20_000);
});
