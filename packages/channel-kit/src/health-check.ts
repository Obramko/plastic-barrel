/**
 * A chat bot's container healthcheck: `node packages/channel-kit/src/health-check.ts telegram`.
 * Exits 0 while every signal of the bot's heartbeat (health.ts) is fresh, 1 otherwise, and prints
 * which signal is late, which `docker inspect` shows.
 */
import { readFileSync } from 'node:fs';
// Only the clock: Docker gives the check 10 s, and loading all of core took longer than that on a
// slow ARM board.
import { systemClock } from '@plastic-barrel/core/clock';
import { healthFile, healthOf } from './health.ts';

const bot = process.argv[2];
if (bot === undefined) {
  console.error('usage: health-check.ts <bot>, for example telegram');
  process.exit(2);
}
let text: string | null = null;
try {
  text = readFileSync(healthFile(bot), 'utf8');
} catch {
  // No file yet: the bot has not started, or nothing has beaten.
}
const { healthy, detail } = healthOf(text, systemClock.now());
console.log(detail);
process.exit(healthy ? 0 : 1);
