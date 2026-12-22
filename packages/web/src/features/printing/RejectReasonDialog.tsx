import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { PRINT_RUNS_KEY, Refused } from './queries.ts';
import {
  REJECT_REASONS_KEY,
  rejectReasonsQuery,
  setRejectReason,
  useRejectReasonName,
} from './rejectReasons.tsx';

/**
 * Asks why the parts were rejected once "All rejected" cleared the plate (reject reasons spec 3): a
 * tap on a reason saves it and closes. The plate is cleared whatever happens here, so nothing shows
 * when the farm keeps no reasons or the list cannot be read.
 */
export function RejectReasonDialog({
  printerName,
  runId,
  onClose,
}: {
  printerName: string;
  runId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const nameOf = useRejectReasonName();
  const reasons = useQuery(rejectReasonsQuery(api));
  const offered = reasons.data?.filter((reason) => !reason.archived);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const nothingToAsk = reasons.isError || offered?.length === 0;
  useEffect(() => {
    if (nothingToAsk) onClose();
  }, [nothingToAsk, onClose]);
  if (offered === undefined || offered.length === 0) return null;

  async function pick(reasonId: string) {
    setPending(reasonId);
    setProblem(null);
    try {
      await setRejectReason(api, runId, reasonId);
    } catch (error) {
      setPending(null);
      setProblem(
        error instanceof Refused
          ? (errorMessage({ code: error.code, message: error.message }) ??
              t`The server did not take the reason.`)
          : t`Could not reach the server. Try again in a moment.`,
      );
      void queryClient.invalidateQueries({ queryKey: REJECT_REASONS_KEY });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
    onClose();
  }

  return (
    <Modal title={t`Why were they rejected?`} isOpen onOpenChange={(open) => !open && onClose()}>
      <p className="m-0 text-muted">
        <Trans>{printerName} is cleared, all parts rejected. Tap a reason, or skip this.</Trans>
      </p>
      <div className="flex flex-col gap-2">
        {offered.map((reason) => (
          <Button
            key={reason.id}
            className="w-full"
            isPending={pending === reason.id}
            isDisabled={pending !== null && pending !== reason.id}
            onPress={() => void pick(reason.id)}
          >
            {nameOf(reason)}
          </Button>
        ))}
      </div>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex justify-end">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Skip</Trans>
        </Button>
      </div>
    </Modal>
  );
}
