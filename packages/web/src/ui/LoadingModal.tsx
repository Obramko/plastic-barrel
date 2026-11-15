import { Trans } from '@lingui/react/macro';
import { Modal } from './Modal.tsx';

/**
 * Stands in for a dialog whose code loads when it first opens, so a slow connection shows the
 * dialog coming rather than nothing; it closes like any dialog.
 */
export function LoadingModal({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <Modal title={title} isOpen onOpenChange={(open) => !open && onClose()}>
      <p role="status" className="m-0 text-muted">
        <Trans>Loading…</Trans>
      </p>
    </Modal>
  );
}
