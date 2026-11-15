import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { PrintRun } from './queries.ts';

/** The page a run's print leads to: the one part it makes, else its plate; null for a bare file. */
export type RunTarget = { kind: 'part'; id: string } | { kind: 'plate'; id: string };

export function runTarget(run: Pick<PrintRun, 'plate' | 'allocation'>): RunTarget | null {
  const parts = new Set(run.allocation.map((line) => line.partId));
  const [only] = parts;
  if (parts.size === 1 && only !== undefined) return { kind: 'part', id: only };
  return run.plate === null ? null : { kind: 'plate', id: run.plate.id };
}

const LINK = 'text-text no-underline hover:text-brass-hi';

/** A link to a part's or a plate's page around what names it; the children alone without a target. */
export function TargetLink({
  target,
  className = '',
  children,
  ...rest
}: {
  target: RunTarget | null;
  className?: string;
  children: ReactNode;
  'aria-hidden'?: boolean;
  tabIndex?: number;
}) {
  if (target === null) return children;
  const look = `${LINK} ${className}`;
  return target.kind === 'part' ? (
    <Link to="/parts/$partId" params={{ partId: target.id }} className={look} {...rest}>
      {children}
    </Link>
  ) : (
    <Link to="/plates/$plateId" params={{ plateId: target.id }} className={look} {...rest}>
      {children}
    </Link>
  );
}
