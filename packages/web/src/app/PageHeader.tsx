import type { ReactNode } from 'react';
import { LiveIndicator } from './LiveIndicator.tsx';

export interface PageHeaderProps {
  title: string;
  /** A short line under the title, such as how many printers there are. */
  summary?: ReactNode;
  /** Controls on the right, such as a filter. */
  actions?: ReactNode;
}

/** The title of a page with the live indicator next to it. */
export function PageHeader({ title, summary, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h1 className="m-0 font-semibold text-heading tracking-[-0.01em] desk:text-title">
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
          {summary}
          <LiveIndicator />
        </div>
      </div>
      {actions}
    </header>
  );
}
