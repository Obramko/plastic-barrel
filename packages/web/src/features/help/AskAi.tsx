import { Chat } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { lazy, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { useMayAskAbout } from '../../app/questions.ts';
import { Button } from '../../ui/Button.tsx';
import { LazyDialog } from '../../ui/LazyDialog.tsx';
import type { QuestionSubject } from './queries.ts';

const AskAiDialog = lazy(() =>
  import('./AskAiDialog.tsx').then((module) => ({ default: module.AskAiDialog })),
);

/**
 * "Ask AI" about a printer or a print (explain spec, part 2). It is there only while the farm's AI
 * answers questions about the farm and the person may ask; nothing goes out before they do.
 */
export function AskAi({
  subject,
  title,
  printer,
  message = null,
  quiet = false,
  className = '',
}: {
  subject: QuestionSubject;
  /** What it asks about, as the dialog's title and the button's full name. */
  title: string;
  /** The printer itself, for its camera and for what Klipper says. */
  printer?: PrinterView;
  /** What Klipper said of a print that failed. */
  message?: string | null;
  /** A low look, among links. */
  quiet?: boolean;
  /** Layout only. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useLingui();
  if (!useMayAskAbout()) return null;
  return (
    <>
      <Button
        variant={quiet ? 'quiet' : 'plain'}
        className={className}
        aria-label={t`Ask AI: ${title}`}
        onPress={() => setOpen(true)}
      >
        <Chat size={16} aria-hidden="true" />
        <Trans>Ask AI</Trans>
      </Button>
      <LazyDialog isOpen={open} title={title} onClose={() => setOpen(false)}>
        <AskAiDialog
          subject={subject}
          title={title}
          printer={printer}
          message={message}
          isOpen={open}
          onClose={() => setOpen(false)}
        />
      </LazyDialog>
    </>
  );
}
