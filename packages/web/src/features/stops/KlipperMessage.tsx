import { Trans } from '@lingui/react/macro';

/** What Klipper itself said, beside any explanation of it. */
export function KlipperMessage({ message }: { message: string }) {
  return (
    <div className="flex flex-col gap-0.5 border-rule border-t pt-4 text-muted">
      <h3 className="m-0 font-medium text-meta">
        <Trans>Klipper’s message</Trans>
      </h3>
      <p className="m-0 break-words">{message}</p>
    </div>
  );
}
