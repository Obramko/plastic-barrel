import { WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useId } from 'react';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';

export interface FreshTokenProps {
  /** What the token was named. */
  name: string;
  token: string;
  /** Forgets the token; nobody can see it again after that. */
  onDone: () => void;
}

/** A token just made, shown this once with a button that copies it. */
export function FreshToken({ name, token, onDone }: FreshTokenProps) {
  const { t } = useLingui();
  const title = useId();
  return (
    <section aria-labelledby={title} className="surface flex flex-col gap-2 p-4">
      <h3 id={title} className="m-0 flex items-center gap-1.5 font-semibold text-body">
        <WarningAlt size={16} aria-hidden="true" className="text-check" />
        <Trans>Copy your new token now</Trans>
      </h3>
      <div className="field mono break-all px-3 py-2.5 text-meta">{token}</div>
      <p className="m-0 text-meta text-muted">
        <Trans>
          The token for {name} is shown only once. After you close this, nobody can see it again.
        </Trans>
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Done</Trans>
        </Button>
        <CopyButton variant="brass" text={token} label={t`Copy token`} aria-label={t`Copy token`} />
      </div>
    </section>
  );
}
