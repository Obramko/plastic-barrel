import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, lazy, type ReactNode, Suspense, useContext, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, printersQuery, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { LoadingModal } from '../../ui/LoadingModal.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { repeatCodes, useRepeatReasons } from '../notifications/repeatReasons.ts';
import {
  clearPlates,
  type PlateClearRequest,
  PRINT_RUNS_KEY,
  type PrintRun,
  plateRequest,
} from './queries.ts';
import type { RejectsAnswer } from './RejectsDialog.tsx';
import type { RepairAnswer } from './RepairDialog.tsx';
import type { PlateTarget } from './StartDialog.tsx';
import { useWaitingRunList } from './useOpenRuns.ts';

/**
 * The dialogs a clear leads to load when one first opens: every signed-in page holds the host, few
 * clears open a dialog, and the start dialog brings the plate picker, the file browser and more.
 */
const loadRejectsDialog = () => import('./RejectsDialog.tsx');
const RejectsDialog = lazy(() =>
  loadRejectsDialog().then((module) => ({ default: module.RejectsDialog })),
);
const loadRejectReasonDialog = () => import('./RejectReasonDialog.tsx');
const RejectReasonDialog = lazy(() =>
  loadRejectReasonDialog().then((module) => ({ default: module.RejectReasonDialog })),
);
const loadRepairDialog = () => import('./RepairDialog.tsx');
const RepairDialog = lazy(() =>
  loadRepairDialog().then((module) => ({ default: module.RepairDialog })),
);
const loadStartDialog = () => import('./StartDialog.tsx');
const StartDialog = lazy(() =>
  loadStartDialog().then((module) => ({ default: module.StartDialog })),
);

/**
 * Starts loading the dialogs a clear may open, for a menu that offers them; on a failure the
 * dialog asks again when it opens.
 */
export function preloadClearingDialogs() {
  loadRejectsDialog().catch(() => {});
  loadRejectReasonDialog().catch(() => {});
  loadRepairDialog().catch(() => {});
  loadStartDialog().catch(() => {});
}

/** A repeat that did not start: why, and the plate version that just printed when it is known. */
interface RepeatNotice {
  printerId: string;
  reasons: string[];
  /** The plate to offer in the start dialog; null when there is none to start. */
  target: PlateTarget | null;
}

interface RejectsAsk {
  printerId: string;
  printerName: string;
  run: PrintRun;
}

/** A print whose parts were all rejected with the clear, to ask why. */
interface ReasonAsk {
  printerName: string;
  runId: string;
}

/** "Repair, all rejected" on a printer: the run waiting on it, if any, and how many parts it made. */
interface RepairAsk {
  printerId: string;
  printerName: string;
  run: PrintRun | undefined;
  parts: number;
}

export interface ClearingHostApi {
  askRejects: (printer: { id: string; name: string }, run: PrintRun) => void;
  askReason: (printer: { name: string }, run: { id: string }) => void;
  askRepair: (
    printer: { id: string; name: string },
    run: PrintRun | undefined,
    parts: number,
  ) => void;
  showRepeat: (notice: RepeatNotice) => void;
}

const ClearingContext = createContext<ClearingHostApi | null>(null);

/** The way to open the dialogs a clear leads to; only inside a `ClearingHost`. */
export function useClearingHost(): ClearingHostApi {
  const host = useContext(ClearingContext);
  if (host === null) throw new Error('A plate is cleared inside a ClearingHost.');
  return host;
}

/** What went wrong with a clear, in words: the plate changed, too many rejects, or just no. */
export function useClearProblem(): (code: string | null, printerName?: string) => string {
  const { t } = useLingui();
  return (code, printerName) => {
    if (code === 'stale_clear') {
      return printerName === undefined
        ? t`Someone else already cleared a plate on this list, so nothing changed. Look at the list again.`
        : t`${printerName} was already cleared by someone else, so nothing changed.`;
    }
    const known = code === null ? null : errorMessage({ code });
    return known ?? t`Could not mark the plate as cleared. Try again.`;
  };
}

/**
 * Clears plates, each with the outcome its request names, and keeps the printers' views fresh. A
 * repeat that could not start opens the start dialog (`ClearingHost`). `pending` holds the printers
 * whose clear is on its way.
 */
export function usePlateClearing() {
  const api = useApi();
  const queryClient = useQueryClient();
  const host = useClearingHost();
  const waiting = useWaitingRunList().runs;
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  /** Resolves to the code the server refused with, or null when the plates are cleared. */
  async function clear(requests: PlateClearRequest[]): Promise<{ code: string | null } | null> {
    const ids = requests.map(({ id }) => id);
    // What the person saw, before the clear moves the plates on.
    const seen = new Map(ids.map((id) => [id, waiting.get(id)]));
    setPending((was) => new Set([...was, ...ids]));
    try {
      const answer = await clearPlates(api, requests);
      if (!answer.ok) {
        if (answer.code === 'stale_clear') {
          // The plate moved on: a retry must name the run that waits now.
          void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
          void queryClient.invalidateQueries({ queryKey: PRINTERS_KEY });
        }
        return { code: answer.code };
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        answer.printers.reduce<PrinterView[] | undefined>(
          (acc, printer) => mergePrinter(acc, printer),
          list,
        ),
      );
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
      const repeating = requests.filter(({ outcome }) => outcome === 'repeat');
      answer.repeats.forEach((repeat, index) => {
        const printerId = repeating[index]?.id;
        if (repeat.started || printerId === undefined) return;
        const plate = seen.get(printerId)?.plate;
        host.showRepeat({
          printerId,
          reasons: repeatCodes(repeat),
          target:
            repeat.versionId === null || plate == null
              ? null
              : {
                  plateId: plate.id,
                  plateName: plate.name,
                  versionId: repeat.versionId,
                  versionNumber: plate.versionNumber,
                },
        });
      });
      return null;
    } catch {
      return { code: null };
    } finally {
      setPending((was) => new Set([...was].filter((id) => !ids.includes(id))));
    }
  }
  return { clear, pending };
}

/**
 * Holds the dialogs a clear can lead to, apart from the row or panel that started it: that one
 * leaves the screen the moment its plate is cleared, and a dialog must outlive it. The rejects
 * dialog keeps its numbers when the server refuses; the start dialog opens for a repeat that did not
 * start, with the reasons at the top.
 */
export function ClearingHost({ children }: { children: ReactNode }) {
  const [rejects, setRejects] = useState<RejectsAsk | null>(null);
  const [reason, setReason] = useState<ReasonAsk | null>(null);
  const [closeReason] = useState(() => () => setReason(null));
  const [repair, setRepair] = useState<RepairAsk | null>(null);
  const [repeat, setRepeat] = useState<RepeatNotice | null>(null);
  const [host] = useState<ClearingHostApi>(() => ({
    askRejects: (printer, run) =>
      setRejects({ printerId: printer.id, printerName: printer.name, run }),
    askReason: (printer, run) => setReason({ printerName: printer.name, runId: run.id }),
    askRepair: (printer, run, parts) =>
      setRepair({ printerId: printer.id, printerName: printer.name, run, parts }),
    showRepeat: setRepeat,
  }));
  return (
    <ClearingContext value={host}>
      {children}
      {rejects !== null && <RejectsAsking ask={rejects} onClose={() => setRejects(null)} />}
      {reason !== null && (
        // Nothing waits on the answer, so nothing shows until the question can.
        <Suspense fallback={null}>
          <RejectReasonDialog {...reason} onClose={closeReason} />
        </Suspense>
      )}
      {repair !== null && <RepairAsking ask={repair} onClose={() => setRepair(null)} />}
      {repeat !== null && <RepeatStart notice={repeat} onClose={() => setRepeat(null)} />}
    </ClearingContext>
  );
}

function RejectsAsking({ ask, onClose }: { ask: RejectsAsk; onClose: () => void }) {
  const clearing = usePlateClearing();
  const problem = useClearProblem();
  const { printerId, printerName, run } = ask;
  async function submit(answer: RejectsAnswer): Promise<string | null> {
    const { rejects, reasonId } = answer;
    const request: PlateClearRequest = {
      ...plateRequest(printerId, run, rejects === null ? 'some_rejected' : { rejects }),
      ...(reasonId === null ? {} : { rejectReasonId: reasonId }),
    };
    const refused = await clearing.clear([request]);
    return refused === null ? null : problem(refused.code, printerName);
  }
  return (
    <Suspense fallback={<LoadingModal title={printerName} onClose={onClose} />}>
      <RejectsDialog printerName={printerName} run={run} onClose={onClose} onSubmit={submit} />
    </Suspense>
  );
}

function RepairAsking({ ask, onClose }: { ask: RepairAsk; onClose: () => void }) {
  const clearing = usePlateClearing();
  const problem = useClearProblem();
  const { printerId, printerName, run, parts } = ask;
  async function submit(answer: RepairAnswer): Promise<string | null> {
    const refused = await clearing.clear([plateRequest(printerId, run, { repair: answer })]);
    return refused === null ? null : problem(refused.code, printerName);
  }
  return (
    <Suspense fallback={<LoadingModal title={printerName} onClose={onClose} />}>
      <RepairDialog printerName={printerName} parts={parts} onClose={onClose} onSubmit={submit} />
    </Suspense>
  );
}

/** The dialog of a repeat that did not start: the start dialog with the plate chosen, or the reason. */
function RepeatStart({ notice, onClose }: { notice: RepeatNotice; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const reasons = useRepeatReasons();
  const printer = useQuery(printersQuery(api)).data?.find(({ id }) => id === notice.printerId);
  if (printer === undefined) return null;
  const printerName = printer.name;
  const why = reasons(notice.reasons);
  const text =
    why === ''
      ? t`${printerName} is cleared, but the print did not start again.`
      : t`${printerName} is cleared, but the print did not start again: ${why}.`;
  if (notice.target !== null) {
    return (
      <Suspense fallback={<LoadingModal title={printerName} onClose={onClose} />}>
        <StartDialog
          printer={printer}
          target={{ kind: 'plate', choice: notice.target }}
          notice={text}
          onClose={onClose}
        />
      </Suspense>
    );
  }
  return (
    <Modal title={t`Repeat did not start`} isOpen onOpenChange={(open) => !open && onClose()}>
      <Alert tone="warning">{text}</Alert>
      <div className="flex justify-end">
        <Button variant="brass" onPress={onClose}>
          <Trans>Close</Trans>
        </Button>
      </div>
    </Modal>
  );
}
