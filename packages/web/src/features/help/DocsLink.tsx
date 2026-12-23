import { Launch } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

/** A page of the documentation, in a new tab. */
export function DocsLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
    >
      <span>
        {children}{' '}
        <span className="sr-only">
          <Trans>(opens in a new tab)</Trans>
        </span>
      </span>
      <Launch size={14} aria-hidden="true" className="shrink-0 text-muted" />
    </a>
  );
}
