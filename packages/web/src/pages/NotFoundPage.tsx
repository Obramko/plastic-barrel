import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { PageHeader } from '../app/PageHeader.tsx';
import { Placeholder } from './Placeholder.tsx';

export function NotFoundPage() {
  const { t } = useLingui();
  return (
    <>
      <PageHeader title={t`Page not found`} />
      <Placeholder>
        <Trans>
          There is nothing at this address.{' '}
          <Link
            to="/"
            className="text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
          >
            Back to the farm
          </Link>
        </Trans>
      </Placeholder>
    </>
  );
}
