import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { Modal } from '../../ui/Modal.tsx';
import { stopWarning } from '../stops/ExplainStop.tsx';
import { KlipperMessage } from '../stops/KlipperMessage.tsx';
import { AskPanel } from './AskPanel.tsx';
import type { QuestionSubject } from './queries.ts';

/** Questions about one printer or print, with Klipper's own message about its stop. */
export function AskAiDialog({
  subject,
  title,
  printer,
  message: ofPrint,
  isOpen,
  onClose,
}: {
  subject: QuestionSubject;
  title: string;
  printer?: PrinterView | undefined;
  /** What Klipper said of the print. */
  message: string | null;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const message = printer === undefined ? ofPrint : (stopWarning(printer)?.message ?? null);
  return (
    <Modal title={title} isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      {message !== null && <KlipperMessage message={message} />}
      <AskPanel
        subject={subject}
        label={subject.type === 'printer' ? t`Ask about this printer` : t`Ask about this print`}
        printer={printer}
      />
    </Modal>
  );
}
