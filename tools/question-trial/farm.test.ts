import { FakeClock } from '@plastic-barrel/core';
import { expect, it } from 'vitest';
import { FARM_TOOLS, FarmTools, type ToolReader } from '../../packages/api/src/ai-clients/tools.ts';
import type { Principal } from '../../packages/api/src/auth/plugin.ts';
import { NOW, PRINTERS, readFarm } from './farm.ts';

it('answers every tool that needs no name', async () => {
  const failed: unknown[] = [];
  const tools = new FarmTools({
    facts: {
      readAs: readFarm,
      farmActions: { since: async () => [] },
      accounts: { listUsers: async () => [] },
    },
    farm: { logEnd: async () => null, hostInfo: () => null },
    printers: {
      get: async () => null,
      list: async () => PRINTERS.map((one) => ({ ...one, baseUrl: `http://${one.id}.test` })),
    },
    runs: { get: async () => null },
    pages: [],
    siteUrl: async () => '',
    clock: new FakeClock(NOW),
    onError: (error: unknown, what: string) => failed.push([what, error]),
  } as unknown as ConstructorParameters<typeof FarmTools>[0]);
  const reader = {
    person: { userId: 'u1', username: 'socks', permissions: new Set() } as unknown as Principal,
    parts: [...new Set(FARM_TOOLS.map(({ part }) => part))],
    topics: [...new Set(FARM_TOOLS.flatMap(({ topic }) => topic ?? []))],
    timeZone: 'UTC',
    signal: new AbortController().signal,
  } as ToolReader;
  for (const { name } of FARM_TOOLS.filter((tool) => tool.name.startsWith('list_'))) {
    await tools.call(name, {}, reader);
  }
  expect(failed).toEqual([]);
});
