import { Trans, useLingui } from '@lingui/react/macro';
import type { Language } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useMayAskAbout } from '../../app/questions.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { AskPanel } from '../help/AskPanel.tsx';
import type { StopSubject } from './ExplainStop.tsx';
import { KlipperMessage } from './KlipperMessage.tsx';

/** What happened, which printers stopped with it, what to check, and Klipper's own message. */
export function StopExplanationDialog({
  subject,
  title,
  isOpen,
  onClose,
}: {
  subject: StopSubject;
  title: string;
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      title={title}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {subject.type === 'unknown' ? (
        <AskedStop stop={subject} />
      ) : (
        <Explanation subject={subject} isOpen={isOpen} />
      )}
    </Modal>
  );
}

/** A stop the farm has no text for: the press asks the AI, and the person may ask on. */
function AskedStop({ stop }: { stop: Extract<StopSubject, { type: 'unknown' }> }) {
  const { t } = useLingui();
  return (
    <>
      <p className="m-0">
        <Trans>The farm has no explanation of its own for this stop, so the AI is asked.</Trans>
      </p>
      <AskPanel
        subject={{ type: 'printer', id: stop.printerId }}
        opening={{
          question: t`Why did this printer stop, and what should I check?`,
          about: stop.entryId,
        }}
        label={t`Ask the AI a follow-up question`}
        autoFocus={false}
      />
      {stop.message !== null && <KlipperMessage message={stop.message} />}
    </>
  );
}

function Explanation({
  subject,
  isOpen,
}: {
  subject: Exclude<StopSubject, { type: 'unknown' }>;
  isOpen: boolean;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const mayAsk = useMayAskAbout();
  const query = { language: i18n.locale as Language };
  const explanation = useQuery({
    queryKey: ['stop-explanation', subject, query.language],
    enabled: isOpen,
    queryFn: async () => {
      const { data, response } =
        subject.type === 'run'
          ? await api.GET('/api/print-runs/{id}/explanation', {
              params: { path: { id: subject.id }, query },
            })
          : await api.GET('/api/printers/{id}/log/{entryId}/explanation', {
              params: { path: { id: subject.printerId, entryId: subject.entryId }, query },
            });
      if (data !== undefined) return data;
      if (response.status === 404) return null;
      throw new Error(`The explanation answered ${response.status}`);
    },
  });
  const { data } = explanation;
  return (
    <>
      {data === undefined ? (
        explanation.isError ? (
          <>
            <Alert tone="error">
              <Trans>Could not load the explanation.</Trans>
            </Alert>
            <Button
              className="self-start"
              isPending={explanation.isFetching}
              onPress={() => void explanation.refetch()}
            >
              <Trans>Try again</Trans>
            </Button>
          </>
        ) : (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading the explanation…</Trans>
          </p>
        )
      ) : data === null ? (
        <p className="m-0">
          <Trans>This stop is no longer in the log.</Trans>
        </p>
      ) : (
        <>
          <p className="m-0">{data.what}</p>
          {data.together !== null && <Alert tone="warning">{data.together.sentence}</Alert>}
          <div className="flex flex-col gap-1.5">
            <h3 className="m-0 font-semibold text-label">
              <Trans>What to check</Trans>
            </h3>
            <ol className="m-0 flex list-decimal flex-col gap-1 pl-5">
              {data.checks.map((check) => (
                <li key={check}>{check}</li>
              ))}
            </ol>
          </div>
          <KlipperMessage message={data.message} />
          {mayAsk && (
            <div className="border-rule border-t pt-4">
              <AskPanel
                subject={
                  subject.type === 'run'
                    ? { type: 'print_run', id: subject.id }
                    : { type: 'printer', id: subject.printerId }
                }
                label={t`Ask the AI a follow-up question`}
                autoFocus={false}
              />
            </div>
          )}
        </>
      )}
    </>
  );
}
