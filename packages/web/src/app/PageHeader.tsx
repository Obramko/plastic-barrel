import type { ReactNode } from 'react';
import { PageHelpLink } from './HelpLink.tsx';
import { LiveIndicator } from './LiveIndicator.tsx';

export interface PageHeaderProps {
  title: string;
  /** A state beside the title, such as what a printer's filament sensor sees. */
  mark?: ReactNode;
  /** A short line under the title, such as how many printers there are. */
  summary?: ReactNode;
  /** Controls on the right, such as a filter. */
  actions?: ReactNode;
}

/** The title of a page, the way to its documentation and the live indicator. */
export function PageHeader({ title, mark, summary, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-center gap-3">
          <h1 className="m-0 min-w-0 font-semibold text-heading tracking-[-0.01em] desk:text-title">
            {title}
          </h1>
          {mark}
          <PageHelpLink />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
          {summary}
          <LiveIndicator />
        </div>
      </div>
      {actions}
    </header>
  );
}
