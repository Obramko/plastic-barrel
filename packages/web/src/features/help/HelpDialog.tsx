import { Trans, useLingui } from '@lingui/react/macro';
import { helpHref } from '../../app/HelpLink.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { AskPanel } from './AskPanel.tsx';
import { DocsLink } from './DocsLink.tsx';

/** Help: ask in your own words, or open the documentation (ask-the-farm spec, "In the app"). */
export function HelpDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui();
  return (
    <Modal title={t`Help`} isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <AskPanel />
      <DocsLink href={helpHref(i18n.locale)}>
        <Trans>Open the documentation</Trans>
      </DocsLink>
    </Modal>
  );
}
