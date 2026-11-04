import { Trans, useLingui } from '@lingui/react/macro';
import { PageHeader } from '../app/PageHeader.tsx';
import { Placeholder } from './Placeholder.tsx';

// Production pages the menu already names; each one gets its screen in a later step.

export function PrintBlocksPage() {
  const { t } = useLingui();
  return (
    <>
      <PageHeader title={t`Print blocks`} />
      <Placeholder>
        <Trans>Print blocks get their page soon.</Trans>
      </Placeholder>
    </>
  );
}

export function SchedulesPage() {
  const { t } = useLingui();
  return (
    <>
      <PageHeader title={t`Schedules`} />
      <Placeholder>
        <Trans>Schedules get their page soon.</Trans>
      </Placeholder>
    </>
  );
}
