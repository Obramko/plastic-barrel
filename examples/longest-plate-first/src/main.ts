/**
 * Runs "Longest plate first" against a farm: `PB_URL` is the farm's address and `PB_TOKEN` an API
 * token with `scheduler.decide`.
 *
 *   PB_URL=http://127.0.0.1:18080 PB_TOKEN=pb_… node examples/longest-plate-first/src/main.ts
 */
import { connect } from './scheduler.ts';

const url = process.env.PB_URL;
const token = process.env.PB_TOKEN;
if (url === undefined || token === undefined) {
  console.error('Set PB_URL to the farm and PB_TOKEN to an API token with scheduler.decide.');
  process.exit(2);
}
const connection = connect({
  url,
  token,
  onError: (error) => console.error('Longest plate first:', error),
  log: (line) => console.log(line),
});
await connection.ready;
console.log(`Longest plate first answers for ${url}.`);
process.on('SIGINT', () => {
  connection.close();
  process.exit(0);
});
