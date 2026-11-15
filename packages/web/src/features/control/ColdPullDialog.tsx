import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useRef, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StepStrip } from '../../ui/StepStrip.tsx';
import { toolHeater } from './FilamentDialog.tsx';
import { useControlRequest } from './queries.ts';

type Stage = 'setup' | 'heating' | 'push' | 'cooling' | 'pull';

const STEP: Record<Stage, number> = { setup: 0, heating: 0, push: 1, cooling: 2, pull: 3 };

/** How close to the hot temperature counts as reached, in °C. */
const REACHED_C = 2;

export interface ColdPullDialogProps {
  printer: PrinterView;
  isOpen: boolean;
  onClose: () => void;
  /** The temperatures the printer's settings give (`coldPullHotC`, `coldPullColdC`). */
  hotC: number;
  coldC: number;
}

/**
 * The guided cold pull (printer control spec 6.5, 12.7): heat, push the filament through, cool,
 * pull. The steps live here; the farm only gets heater targets. The nozzle goes off on Stop, on
 * Done and when the dialog closes once it has started.
 */
export function ColdPullDialog({ printer, isOpen, onClose, hotC, coldC }: ColdPullDialogProps) {
  const { t } = useLingui();
  const name = printer.name;
  return (
    <Modal
      title={t`Cold pull on ${name}`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {isOpen && <ColdPull printer={printer} onClose={onClose} hotC={hotC} coldC={coldC} />}
    </Modal>
  );
}

function ColdPull({
  printer,
  onClose,
  hotC: initialHot,
  coldC: initialCold,
}: Omit<ColdPullDialogProps, 'isOpen'>) {
  const { t, i18n } = useLingui();
  const { send, pending, errors } = useControlRequest(printer.id);
  const [stage, setStage] = useState<Stage>('setup');
  const [hotC, setHotC] = useState(initialHot);
  const [coldC, setColdC] = useState(initialCold);
  const heaterId = toolHeater(printer.snapshot.activeTool ?? 0);
  const heater = printer.snapshot.heaters.find((item) => item.id === heaterId);
  const now = heater?.temperature ?? 0;
  const degrees = (value: number) => i18n.number(value, { maximumFractionDigits: 0 });

  const setTarget = (targetC: number) =>
    send('heat', (client) =>
      client.PUT('/api/printers/{id}/heaters/{heater}', {
        params: { path: { id: printer.id, heater: heaterId } },
        body: { targetC },
      }),
    );

  // The steps that wait move on by themselves once the nozzle gets there.
  useEffect(() => {
    if (stage === 'heating' && now >= hotC - REACHED_C) setStage('push');
    if (stage === 'cooling' && now <= coldC) setStage('pull');
  }, [stage, now, hotC, coldC]);

  // Leaving once the nozzle was heated switches it off (spec 6.5).
  const started = stage !== 'setup';
  const switchOff = useRef(() => setTarget(0));
  switchOff.current = () => setTarget(0);
  useEffect(() => {
    if (!started) return;
    return () => {
      void switchOff.current();
    };
  }, [started]);

  const steps = [t`Heat`, t`Push`, t`Cool`, t`Pull`];
  const hot = degrees(hotC);
  const cold = degrees(coldC);
  const current = degrees(now);
  return (
    <div className="flex flex-col gap-4">
      <StepStrip steps={steps} current={STEP[stage]} />
      {stage === 'setup' && (
        <>
          <p className="m-0 max-w-prose">
            <Trans>
              The app heats the nozzle, you push filament through, the nozzle cools, and you pull it
              out sharply with the dirt.
            </Trans>
          </p>
          <div className="flex flex-wrap gap-4">
            <NumberField
              label={t`Hot, °C`}
              labelSize="small"
              minValue={150}
              maxValue={350}
              step={5}
              incrementLabel={t`Warmer`}
              decrementLabel={t`Cooler`}
              value={hotC}
              onChange={setHotC}
            />
            <NumberField
              label={t`Cold, °C`}
              labelSize="small"
              minValue={30}
              maxValue={200}
              step={5}
              incrementLabel={t`Warmer`}
              decrementLabel={t`Cooler`}
              value={coldC}
              onChange={setColdC}
            />
          </div>
        </>
      )}
      {stage === 'heating' && (
        <div className="flex flex-col gap-2">
          <span className="font-medium">
            <Trans>
              Heating the nozzle: {current} of {hot} °C
            </Trans>
          </span>
          <ProgressBar value={Math.min(now / hotC, 1)} label={t`Heating`} />
        </div>
      )}
      {stage === 'push' && (
        <p className="m-0 max-w-prose text-label">
          <Trans>
            The nozzle is at {hot} °C. Push filament through until it comes out clean, then press
            Next.
          </Trans>
        </p>
      )}
      {stage === 'cooling' && (
        <div className="flex flex-col gap-2">
          <span className="font-medium">
            <Trans>
              Cooling: {current} °C, down to {cold} °C
            </Trans>
          </span>
          <ProgressBar
            value={Math.min(Math.max((hotC - now) / Math.max(hotC - coldC, 1), 0), 1)}
            label={t`Cooling`}
          />
          <span className="text-meta text-muted">
            <Trans>Hold the filament; do not pull yet.</Trans>
          </span>
        </div>
      )}
      {stage === 'pull' && (
        <p className="m-0 max-w-prose text-label">
          <Trans>
            The nozzle is at {cold} °C. Pull the filament out sharply. The nozzle switches off when
            you press Done or close this.
          </Trans>
        </p>
      )}
      {errors.heat !== undefined && <Alert tone="error">{errors.heat}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          {started ? <Trans>Stop</Trans> : <Trans>Cancel</Trans>}
        </Button>
        <Button
          variant="brass"
          isPending={pending === 'heat'}
          isDisabled={stage === 'heating' || stage === 'cooling'}
          onPress={() => {
            if (stage === 'setup') {
              void setTarget(hotC).then((ok) => {
                if (ok) setStage('heating');
              });
            } else if (stage === 'push') {
              void setTarget(coldC).then((ok) => {
                if (ok) setStage('cooling');
              });
            } else if (stage === 'pull') {
              onClose();
            }
          }}
        >
          {stage === 'setup' ? (
            <Trans>Heat</Trans>
          ) : stage === 'pull' ? (
            <Trans context="finish the steps">Done</Trans>
          ) : (
            <Trans>Next</Trans>
          )}
        </Button>
      </div>
    </div>
  );
}
