import { Archive } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { buttonClass } from '../../ui/Button.tsx';

/** A quiet link from the farm page to the archive, with the number of printers in it. */
export function ArchiveLink({ count }: { count: number }) {
  return (
    <Link to="/archive" className={buttonClass('quiet')}>
      <Archive size={16} aria-hidden="true" />
      <Trans>Archive</Trans> <span className="mono">({count})</span>
    </Link>
  );
}
