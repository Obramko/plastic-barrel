import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { type Api, ApiError, useApi } from './api.ts';
import { useSettings } from './settings.ts';

type BlocksAnswer =
  paths['/api/print-blocks']['get']['responses'][200]['content']['application/json'];
/** A print block as `GET /api/print-blocks` answers. */
export type PrintBlockView = BlocksAnswer['blocks'][number];
/** A running print that will not end before a block (scheduler spec 5.7). */
export type BlockWarning =
  paths['/api/print-blocks']['post']['responses'][201]['content']['application/json']['warnings'][number];

export const BLOCKS_KEY = ['print-blocks'] as const;
/** Filled by the event stream's `block_warnings` and by the answers of the block routes. */
export const BLOCK_WARNINGS_KEY = ['block-warnings'] as const;

export function blocksQuery(api: Api) {
  return queryOptions({
    queryKey: BLOCKS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/print-blocks');
      if (data === undefined) throw new ApiError('GET /api/print-blocks', response.status);
      return data;
    },
  });
}

/** The latest warnings the server sent; none until it says otherwise. */
export function useBlockWarnings(): BlockWarning[] {
  return (
    useQuery({
      queryKey: BLOCK_WARNINGS_KEY,
      queryFn: (): BlockWarning[] => [],
      staleTime: Number.POSITIVE_INFINITY,
    }).data ?? []
  );
}

/**
 * Whether the farm uses print blocks (`printBlocksFeature`). Off hides the menu item, the page, the
 * banner and the warnings; the stored blocks are kept. Until the settings arrive the answer is
 * false, so no strip flashes up on a farm that has them off.
 */
export function usePrintBlocksFeature(): boolean {
  return useSettings().data?.effective.printBlocksFeature === 'on';
}

/** The farm's blocks and their stretches while the feature is on; nothing while it is off or loading. */
export function usePrintBlocks(): BlocksAnswer | undefined {
  const api = useApi();
  const on = usePrintBlocksFeature();
  return useQuery({ ...blocksQuery(api), enabled: on }).data;
}

/**
 * The blocks in force at `now`: a one-off block that has begun and not ended, or a block one of
 * whose stretches on a printer has begun. Weekly windows are in each location's zone, which the
 * server's stretches already account for.
 */
export function blocksInForce(answer: BlocksAnswer | undefined, now: Date): PrintBlockView[] {
  if (answer === undefined) return [];
  const begun = new Set(
    answer.printers.flatMap((printer) =>
      printer.stretches
        .filter((stretch) => Date.parse(stretch.from) <= now.getTime())
        .flatMap((stretch) => stretch.blockIds),
    ),
  );
  return answer.blocks.filter((block) => {
    const { timing } = block;
    if (timing.kind === 'weekly') return begun.has(block.id);
    const from = timing.from === null ? Number.NEGATIVE_INFINITY : Date.parse(timing.from);
    const until = timing.until === null ? Number.POSITIVE_INFINITY : Date.parse(timing.until);
    return begun.has(block.id) || (from <= now.getTime() && now.getTime() < until);
  });
}
