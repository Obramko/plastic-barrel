import { Locked } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { buttonClass } from '../../ui/Button.tsx';

/** A page a kiosk does not have (kiosk design, section 5): it is for administrators. */
export function NotOnThisScreen() {
  return (
    <section className="flex flex-col items-start gap-4">
      <Locked size={32} aria-hidden className="text-muted" />
      <h1 className="m-0 font-semibold text-heading">
        <Trans>Not on this screen</Trans>
      </h1>
      <p className="m-0 max-w-prose text-muted">
        <Trans>This page is for administrators. Open it on your own phone or computer.</Trans>
      </p>
      <Link to="/" className={buttonClass('brass', 'lg')}>
        <Trans>Go to the overview</Trans>
      </Link>
    </section>
  );
}
