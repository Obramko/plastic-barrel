import { Searches, type SearchFor } from '@plastic-barrel/fill';
import { useEffect, useState } from 'react';
import { createEngine, type Engine } from './engine.ts';

export interface FillTools {
  engine: Engine;
  searches: Searches;
  /** Names what was opened with this engine, which another one does not know. */
  session: number;
}

let sessions = 0;

/** Leaves the browser a core for the page, and a machine with many of them its rest. */
function searchesAtOnce(): number {
  return Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1));
}

/** The workers of the page, for as long as it is open; null for its first moment. */
export function useFillTools(): FillTools | null {
  const [tools, setTools] = useState<FillTools | null>(null);
  useEffect(() => {
    const engine = createEngine();
    const searches = new Searches<SearchFor>(engine.search, searchesAtOnce());
    sessions += 1;
    setTools({ engine, searches, session: sessions });
    return () => {
      searches.close();
      engine.close();
    };
  }, []);
  return tools;
}
