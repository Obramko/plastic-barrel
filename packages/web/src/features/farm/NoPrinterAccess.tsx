import { Locked } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';

/** Shown instead of printer data to a user without `printers.view`. */
export function NoPrinterAccess() {
  return (
    <section className="panel flex flex-col items-start gap-2 p-6">
      <p className="m-0 inline-flex items-center gap-2 font-semibold text-[16px]">
        <Locked size={16} aria-hidden="true" className="shrink-0 text-muted" />
        <Trans>You do not have access to printers.</Trans>
      </p>
      <p className="m-0 text-muted">
        <Trans>An administrator can give you a role with the printers.view permission.</Trans>
      </p>
    </section>
  );
}
