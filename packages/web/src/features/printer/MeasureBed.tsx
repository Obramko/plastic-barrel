import { InProgress, Ruler, StopOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';

type Running = NonNullable<PrinterView['bedLevel']['running']>;
type Block = { id: string; note: string; endsAt: string | null };
type Refusal =
  | 'unavailable'
  | 'not_ready'
  | 'awaiting_clear'
  | 'busy'
  | 'running'
  | 'out_of_service_unconfirmed'
  | 'print_block_unconfirmed';

function usePhaseText(): (phase: Running['phase']) => string {
  const { t } = useLingui();
  return (phase) =>
    ({
      waiting_for_klipper: t`Waiting for Klipper to finish starting`,
      waiting_for_power: t`Waiting for power`,
      homing: t`Homing`,
      heating: t`Heating the bed`,
      soaking: t`Letting the bed settle`,
      measuring: t`Measuring`,
      restoring: t`Putting the mesh back`,
      finishing: t`Switching off`,
    })[phase];
}

function useRefusalText(): (reason: Refusal) => string {
  const { t } = useLingui();
  return (reason) =>
    ({
      unavailable: t`The bed level check is off or the printer has no probe.`,
      not_ready: t`The printer is not idle and ready.`,
      awaiting_clear: t`Clear the plate first.`,
      busy: t`Another action holds the printer. Try again when it ends.`,
      running: t`A measurement already runs.`,
      out_of_service_unconfirmed: t`Confirm measuring a printer that is out of service.`,
      print_block_unconfirmed: t`Confirm measuring under the print block.`,
    })[reason];
}

/** Why the button is off now, from the printer's state; null when it may measure. */
function useWhyNot(printer: PrinterView): string | null {
  const { t } = useLingui();
  switch (printer.state) {
    case 'idle':
      return null;
    case 'awaiting_clear':
      return t`Clear the plate first.`;
    case 'offline':
      return t`The printer is offline.`;
    case 'error':
      return t`Klipper is not ready.`;
    default:
      return t`The printer is busy.`;
  }
}

/**
 * "Measure bed" on the printer page (bed level 5.9): a controlled measurement on request, for people
 * who may measure. While one runs it shows the phase and, for a run a person started, "Stop". A
 * printer out of service asks first, since its hotend or bed may be out.
 */
export function MeasureBed({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const phaseText = usePhaseText();
  const refusalText = useRefusalText();
  const whyNot = useWhyNot(printer);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** The blocks that forbid measurements now, once the server named them; null when none asked. */
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [outOfServiceConfirmed, setOutOfServiceConfirmed] = useState(false);
  const dates = useDates();
  const { running } = printer.bedLevel;

  // A run that ended has a new measurement in the history and the latest mesh.
  const ran = useRef(running !== null);
  useEffect(() => {
    if (ran.current && running === null) {
      void queryClient.invalidateQueries({ queryKey: [...PRINTERS_KEY, printer.id] });
    }
    ran.current = running !== null;
  }, [running, printer.id, queryClient]);

  if (me == null || !can(me, 'printers.measure')) return null;
  if (printer.bedLevel.availability !== 'available') return null;

  /**
   * Starts a run; answers the problem to show, or null when it started or a block must be
   * confirmed first, which opens its dialog.
   */
  const start = async (
    confirmOutOfService: boolean,
    confirmBlockIds: string[] = [],
  ): Promise<string | null> => {
    const { error, response } = await api.POST('/api/printers/{id}/bed-measurements', {
      params: { path: { id: printer.id } },
      body: { confirmOutOfService, confirmBlockIds },
    });
    if (response.status === 202) return null;
    const refused = error as { reason?: Refusal; blocks?: Block[] } | undefined;
    if (refused?.reason === 'print_block_unconfirmed' && refused.blocks !== undefined) {
      setOutOfServiceConfirmed(confirmOutOfService);
      setBlocks(refused.blocks);
      return null;
    }
    return refused?.reason === undefined
      ? (errorMessage(error) ?? t`The measurement did not start.`)
      : refusalText(refused.reason);
  };
  const blockLine = (block: Block) =>
    block.endsAt === null
      ? t`Block “${block.note}” until it is lifted.`
      : t`Block “${block.note}” until ${dates.format(new Date(block.endsAt), {
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        })}.`;

  if (running !== null) {
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="m-0 inline-flex items-center gap-1.5 font-medium">
          <InProgress size={16} aria-hidden="true" className="shrink-0 text-busy" />
          {running.trigger === 'manual'
            ? phaseText(running.phase)
            : t`Automatic measurement: ${phaseText(running.phase)}`}
        </p>
        {running.trigger === 'manual' && (
          <Button
            variant="plain"
            className="self-start"
            isPending={pending}
            onPress={async () => {
              setPending(true);
              await api.DELETE('/api/printers/{id}/bed-measurements/current', {
                params: { path: { id: printer.id } },
              });
              setPending(false);
            }}
          >
            <StopOutline size={16} aria-hidden="true" />
            <Trans>Stop the measurement</Trans>
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="plain"
        className="self-start"
        isDisabled={whyNot !== null}
        isPending={pending}
        onPress={async () => {
          if (printer.mode === 'out_of_service') {
            setConfirming(true);
            return;
          }
          setPending(true);
          setProblem(null);
          try {
            setProblem(await start(false));
          } catch {
            setProblem(t`Could not reach the server. Try again in a moment.`);
          }
          setPending(false);
        }}
      >
        <Ruler size={16} aria-hidden="true" />
        <Trans>Measure bed</Trans>
      </Button>
      {printer.bedLevel.overdueDays !== null && (
        <p className="m-0 text-meta text-muted">
          {t({
            message: plural(printer.bedLevel.overdueDays, {
              one: 'Controlled measurement overdue: no free time for # day.',
              other: 'Controlled measurement overdue: no free time for # days.',
            }),
          })}
        </p>
      )}
      {whyNot !== null ? (
        <p className="m-0 text-meta text-muted">{whyNot}</p>
      ) : (
        <p className="m-0 text-meta text-muted">
          <Trans>Heats the bed and probes it under fixed conditions, about half an hour.</Trans>
        </p>
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <ConfirmDialog
        title={t`Measure the bed of ${printer.name}?`}
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        confirmLabel={t`Measure bed`}
        confirmIcon={Ruler}
        onConfirm={() => start(true)}
      >
        <Alert tone="warning">
          <Trans>
            {printer.name} is out of service. Its hotend or bed may be out: the measurement heats
            the bed and moves the head.
          </Trans>
        </Alert>
      </ConfirmDialog>
      <ConfirmDialog
        title={t`Measure the bed under the print block?`}
        isOpen={blocks !== null}
        onClose={() => setBlocks(null)}
        confirmLabel={t`Measure anyway`}
        confirmIcon={Ruler}
        tone="brass"
        onConfirm={() =>
          start(
            outOfServiceConfirmed,
            (blocks ?? []).map((block) => block.id),
          )
        }
      >
        {(blocks ?? []).map((block) => (
          <p key={block.id} className="m-0">
            {blockLine(block)}
          </p>
        ))}
      </ConfirmDialog>
    </div>
  );
}
