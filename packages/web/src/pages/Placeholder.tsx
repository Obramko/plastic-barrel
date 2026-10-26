import type { ReactNode } from 'react';

/** A short note on a page whose content comes later. */
export function Placeholder({ children }: { children: ReactNode }) {
  return <p className="m-0 max-w-prose text-muted">{children}</p>;
}
