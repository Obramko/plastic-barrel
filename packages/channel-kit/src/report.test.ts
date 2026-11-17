import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { describe, expect, it } from 'vitest';
import { announceBot } from './report.ts';

type Answer = number | 'network' | 'hang' | { outcome: string };

/** A client whose `PUT /bot` answers come from `answers` in turn; it records every attempt. */
function serve(answers: Answer[]) {
  const attempts: string[] = [];
  const fetch = async (input: Request | string | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    attempts.push(`${request.method} ${new URL(request.url).pathname}`);
    const answer = answers.shift() ?? 500;
    if (answer === 'network') throw new TypeError('fetch failed');
    if (answer === 'hang') {
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason));
      });
    }
    const [status, body] = typeof answer === 'number' ? [answer, { error: 'No' }] : [200, answer];
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  const client = createPlasticBarrelClient('http://farm.test', { token: 'pb_cat', fetch });
  return { client, attempts };
}

function run(answers: Answer[], retryDelaysMs = [10, 20, 30]) {
  const { client, attempts } = serve(answers);
  const lines: string[] = [];
  const waits: number[] = [];
  const done = announceBot(client, 'telegram', 'cat_bot', {
    timeoutMs: 50,
    retryDelaysMs,
    log: (message) => lines.push(message),
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  return { done, attempts, lines, waits };
}

describe('announceBot', () => {
  it('reports the bot once and says nothing when the server takes it', async () => {
    const { done, attempts, lines } = run([{ outcome: 'stored' }]);
    await done;
    expect(attempts).toEqual(['PUT /api/channel-links/telegram/bot']);
    expect(lines).toEqual([]);
  });

  it('retries after network errors, time-outs and server errors, waiting longer each time', async () => {
    const { done, attempts, lines, waits } = run([
      'network',
      'hang',
      503,
      { outcome: 'unchanged' },
    ]);
    await done;
    expect(attempts).toHaveLength(4);
    expect(waits).toEqual([10, 20, 30]);
    expect(lines).toEqual([]);
  });

  it('logs a refusal and does not ask again', async () => {
    const { done, attempts, lines } = run([403, { outcome: 'stored' }]);
    await done;
    expect(attempts).toHaveLength(1);
    expect(lines).toEqual([
      'the server refused the bot username (403); the account page shows no link to the bot',
    ]);
  });

  it('says so when the server keeps another bot until an admin accepts this one', async () => {
    const { done, lines } = run([{ outcome: 'pending' }]);
    await done;
    expect(lines).toEqual(['the server links to another bot until an admin accepts @cat_bot']);
  });

  it('gives up after the last retry', async () => {
    const { done, attempts, lines } = run([500, 500, 500], [10, 20]);
    await done;
    expect(attempts).toHaveLength(3);
    expect(lines).toEqual([
      'could not report the bot username; the account page shows no link to the bot',
    ]);
  });
});
