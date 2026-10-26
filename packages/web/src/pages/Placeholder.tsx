import type { ReactNode } from 'react';

/** An empty panel for a page whose content comes later. */
export function Placeholder({ children }: { children: ReactNode }) {
  return <section className="panel p-6 text-muted">{children}</section>;
}
