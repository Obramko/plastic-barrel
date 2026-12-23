/** What the queues screen was opened with: a location's tab, and a queue in it to go to. */
export interface QueuesSearch {
  location?: string;
  queue?: string;
}

export function queuesSearch({ location, queue }: Record<string, unknown>): QueuesSearch {
  return {
    ...(typeof location === 'string' && location !== '' ? { location } : {}),
    ...(typeof queue === 'string' && queue !== '' ? { queue } : {}),
  };
}
