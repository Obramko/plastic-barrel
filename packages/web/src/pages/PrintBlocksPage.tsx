import { Trans, useLingui } from '@lingui/react/macro';
import { usePrintBlocksFeature } from '../app/blocks.ts';
import { PageHeader } from '../app/PageHeader.tsx';
import { BlocksPage } from '../features/blocks/BlocksPage.tsx';
import { Placeholder } from './Placeholder.tsx';

export function PrintBlocksPage() {
  const { t } = useLingui();
  const on = usePrintBlocksFeature();
  if (on) return <BlocksPage />;
  return (
    <>
      <PageHeader title={t`Print blocks`} />
      <Placeholder>
        <Trans>
          Print blocks are switched off for this farm. Turn them on in Farm settings, General.
        </Trans>
      </Placeholder>
    </>
  );
}
