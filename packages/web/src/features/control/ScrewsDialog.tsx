import {
  CheckmarkOutline,
  Locked,
  RotateClockwise,
  RotateCounterclockwise,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { type ScrewPlace, screwPlace } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { BedScrews, type ScrewMark } from '../printer/BedScrews.tsx';
import { type ControlView, controlQuery, useControlRequest } from './queries.ts';
import { usePrinterRefusalText, useRefusalText } from './refusals.ts';

type Screws = NonNullable<ControlView['screwsTilt']>;
type Last = NonNullable<Screws['last']>;
type Run = NonNullable<Screws['run']>;

/** The hottest bed a person may ask for, in °C. */
const MAX_BED_C = 150;

export interface ScrewsDialogProps {
  printer: PrinterView;
  isOpen: boolean;
  onClose: () => void;
  /** The kiosk's larger text: a smaller bed and large buttons (bed screws 7.5). */
  kiosk?: boolean;
}

/**
 * Measures the bed screws (bed screws spec 7.2, 7.3): the bed temperature, the run as it goes, and
 * the result on a picture of the bed, until every screw is within tolerance.
 */
export function ScrewsDialog({ printer, isOpen, onClose, kiosk = false }: ScrewsDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const control = useQuery({ ...controlQuery(api, printer.id), enabled: isOpen });
  const showsResult =
    control.data?.screwsTilt?.run === null && control.data?.screwsTilt?.last !== null;
  const name = printer.name;
  return (
    <Modal
      title={t`Bed screws on ${name}`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      wide={showsResult}
    >
      {isOpen && <ScrewsFlow printer={printer} onClose={onClose} kiosk={kiosk} />}
    </Modal>
  );
}

/** The name of a screw by its place on the bed (bed screws 7.4). */
function usePlaceName(): (place: ScrewPlace) => string {
  const { t } = useLingui();
  return (place) => {
    switch (place) {
      case 'front left':
        return t({ message: 'Front left', context: 'a bed screw' });
      case 'front centre':
        return t({ message: 'Front centre', context: 'a bed screw' });
      case 'front right':
        return t({ message: 'Front right', context: 'a bed screw' });
      case 'middle left':
        return t({ message: 'Middle left', context: 'a bed screw' });
      case 'centre':
        return t({ message: 'Centre', context: 'a bed screw' });
      case 'middle right':
        return t({ message: 'Middle right', context: 'a bed screw' });
      case 'back left':
        return t({ message: 'Back left', context: 'a bed screw' });
      case 'back centre':
        return t({ message: 'Back centre', context: 'a bed screw' });
      case 'back right':
        return t({ message: 'Back right', context: 'a bed screw' });
    }
  };
}

/** Fractions of a turn a person reads at a glance, by minutes of the clock face. */
const FRACTIONS: Readonly<Record<number, string>> = {
  15: '¼',
  20: '⅓',
  30: '½',
  40: '⅔',
  45: '¾',
};

/**
 * A turn of Klipper's `HH:MM` in words, with its direction (bed screws 5.2): "1¼ turns clockwise",
 * "⅓ turn counter-clockwise", "20 min of a turn clockwise".
 */
function useTurnWords(): (adjust: string, sign: 'CW' | 'CCW') => string {
  const { t } = useLingui();
  return (adjust, sign) => {
    const [hours = 0, minutes = 0] = adjust.split(':').map(Number);
    const fraction = FRACTIONS[minutes];
    let amount: string;
    if (fraction !== undefined && hours > 0) {
      const mixed = `${hours}${fraction}`;
      amount = t({ message: `${mixed} turns`, context: 'a mixed number of turns, such as 1¼' });
    } else if (fraction !== undefined) {
      amount = t({ message: `${fraction} turn`, context: 'a fraction of a turn, such as ¼' });
    } else if (minutes === 0) {
      amount = t({ message: plural(hours, { one: '# turn', other: '# turns' }) });
    } else if (hours === 0) {
      amount = t`${minutes} min of a turn`;
    } else {
      const turns = t({ message: plural(hours, { one: '# turn', other: '# turns' }) });
      amount = t`${turns} and ${minutes} min`;
    }
    return sign === 'CW' ? t`${amount} clockwise` : t`${amount} counter-clockwise`;
  };
}

function ScrewsFlow({
  printer,
  onClose,
  kiosk,
}: {
  printer: PrinterView;
  onClose: () => void;
  kiosk: boolean;
}) {
  const { i18n } = useLingui();
  const api = useApi();
  const { send, pending, errors } = useControlRequest(printer.id);
  const measuring = pending === 'screws_tilt';
  const [started, setStarted] = useState<number | null>(null);
  const control = useQuery({
    ...controlQuery(api, printer.id),
    // The run moves on by the second while the printer measures.
    refetchInterval: (query) =>
      measuring || query.state.data?.screwsTilt?.run != null ? 1000 : 5000,
  });
  const screws = control.data?.screwsTilt ?? null;

  if (control.data === undefined) {
    return (
      <p role="status" className="m-0 text-muted">
        {control.isError ? (
          <Trans>Could not load the printer's controls.</Trans>
        ) : (
          <Trans>Loading the bed screws…</Trans>
        )}
      </p>
    );
  }
  if (screws === null) {
    return (
      <Alert tone="error">
        <Trans>This printer has no bed screws to measure.</Trans>
      </Alert>
    );
  }

  const measure = (bedC: number) => {
    setStarted(bedC);
    void send('screws_tilt', (client) =>
      client.POST('/api/printers/{id}/maintenance/{action}', {
        params: { path: { id: printer.id, action: 'screws_tilt' } },
        body: { bedC },
      }),
    );
  };

  const run: Run | null =
    screws.run ??
    (measuring && started !== null
      ? {
          stage: started > 0 ? 'heating' : 'homing',
          bedC: started,
          screw: null,
          of: screws.screws.length,
        }
      : null);
  if (run !== null) return <Running printer={printer} run={run} />;

  const error = errors.screws_tilt;
  if (screws.last !== null) {
    return (
      <Result
        printer={printer}
        control={control.data}
        screws={screws}
        last={screws.last}
        kiosk={kiosk}
        error={error}
        onMeasure={() => measure(screws.last?.bedC ?? started ?? control.data?.spoolBedC ?? 0)}
        onClose={onClose}
      />
    );
  }
  return (
    <Start
      control={control.data}
      screws={screws}
      kiosk={kiosk}
      error={error}
      degrees={(value) => i18n.number(value, { maximumFractionDigits: 0 })}
      onMeasure={measure}
      onClose={onClose}
    />
  );
}

/** The start step: the bed temperature and what happens next. */
function Start({
  control,
  screws,
  kiosk,
  error,
  degrees,
  onMeasure,
  onClose,
}: {
  control: ControlView;
  screws: Screws;
  kiosk: boolean;
  error: string | undefined;
  degrees: (value: number) => string;
  onMeasure: (bedC: number) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const actionRefusal = useRefusalText();
  const printerRefusal = usePrinterRefusalText();
  const spoolBedC = control.spoolBedC;
  const [bedC, setBedC] = useState<number | null>(spoolBedC);
  // The field takes the last print's temperature once it is known, unless the person typed one.
  useEffect(() => {
    if (bedC === null && spoolBedC !== null) setBedC(spoolBedC);
  }, [spoolBedC, bedC]);
  const refusal = control.actions.screws_tilt ?? null;
  const refusalText = actionRefusal('screws_tilt', refusal) ?? printerRefusal(refusal);
  const count = screws.screws.length;
  const temp = degrees(bedC ?? 0);
  const size = kiosk ? 'lg' : 'md';
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (bedC !== null) onMeasure(bedC);
      }}
    >
      <NumberField
        label={t`Bed temperature, °C`}
        labelSize="small"
        minValue={0}
        maxValue={MAX_BED_C}
        step={5}
        incrementLabel={t`Warmer`}
        decrementLabel={t`Cooler`}
        value={bedC}
        onChange={setBedC}
        placeholder={t`Type it`}
        description={
          spoolBedC === null
            ? t`0 measures it cold.`
            : t`From the last print: ${degrees(spoolBedC)} °C. 0 measures it cold.`
        }
      />
      <p className="m-0 max-w-prose text-muted">
        {(bedC ?? 0) > 0 ? (
          count > 0 ? (
            <Trans>
              The bed heats to {temp} °C, then the printer homes and measures the height over each
              of the {count} screws. It takes a few minutes.
            </Trans>
          ) : (
            <Trans>
              The bed heats to {temp} °C, then the printer homes and measures the height over each
              screw. It takes a few minutes.
            </Trans>
          )
        ) : count > 0 ? (
          <Trans>
            The printer homes and measures the height over each of the {count} screws. It takes a
            few minutes.
          </Trans>
        ) : (
          <Trans>
            The printer homes and measures the height over each screw. It takes a few minutes.
          </Trans>
        )}
      </p>
      {refusalText !== null && <Alert tone="info">{refusalText}</Alert>}
      {error !== undefined && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" size={size} onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          variant="brass"
          size={size}
          isDisabled={bedC === null || refusal !== null}
        >
          <Trans context="start a measurement">Measure</Trans>
        </Button>
      </div>
    </form>
  );
}

/** The run as it goes: heating, homing, the screw being measured (bed screws 7.2). */
function Running({ printer, run }: { printer: PrinterView; run: Run }) {
  const { t, i18n } = useLingui();
  const degrees = (value: number) => i18n.number(value, { maximumFractionDigits: 0 });
  const bed = printer.snapshot.heaters.find((heater) => heater.kind === 'bed');
  const now = bed?.temperature ?? 0;
  const target = run.bedC;
  let heading: string;
  let progress: number | null;
  let line: string;
  if (run.stage === 'heating') {
    heading = t`Heating the bed: ${degrees(now)} of ${degrees(target)} °C`;
    progress = target > 0 ? Math.min(now / target, 1) : 0;
    line = t`Then homing and a measurement over each screw.`;
  } else if (run.stage === 'homing') {
    heading = t`Homing`;
    progress = null;
    line = t`Then a measurement over each screw.`;
  } else {
    const screw = run.screw ?? 1;
    const of = run.of;
    heading = of > 0 ? t`Measuring: screw ${screw} of ${of}` : t`Measuring: screw ${screw}`;
    progress = of > 0 ? (screw - 1) / of : null;
    line = t`Keep your hands off the bed while the printer measures.`;
  }
  return (
    <div className="flex flex-col gap-3" role="status">
      <span className="font-medium">{heading}</span>
      {progress !== null && <ProgressBar value={progress} label={heading} />}
      <span className="text-muted">{line}</span>
      <span className="text-meta text-muted">
        <Trans>You may close this; the printer carries on.</Trans>
      </span>
    </div>
  );
}

/** The last measurement on the bed, and what to do next (bed screws 5.2 to 5.4, 7.3). */
function Result({
  printer,
  control,
  screws,
  last,
  kiosk,
  error,
  onMeasure,
  onClose,
}: {
  printer: PrinterView;
  control: ControlView;
  screws: Screws;
  last: Last;
  kiosk: boolean;
  error: string | undefined;
  onMeasure: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const { time } = useDates();
  const clock = useClock();
  const placeName = usePlaceName();
  const turnWords = useTurnWords();
  const actionRefusal = useRefusalText();
  const { send, pending, errors } = useControlRequest(printer.id);
  const [meshAt, setMeshAt] = useState<Date | null>(null);
  const fixed = (value: number) =>
    i18n.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const bed = screws.bed ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const level = last.out === 0;
  const heated = (last.bedC ?? 0) > 0;
  const size = kiosk ? 'lg' : 'md';

  const marks: ScrewMark[] = last.screws.flatMap((result) => {
    const screw = screws.screws.find((candidate) => candidate.id === result.id);
    if (screw === undefined) return [];
    const name = placeName(screwPlace(screw, bed));
    const diff = fixed(Math.abs(result.diffMm));
    // A phone keeps the line short, so the result and its buttons fit on one screen.
    const numbers = (
      <span key="numbers" className="mono text-meta text-muted">
        {result.adjust} · <span className="desk:hidden">{t`${diff} mm`}</span>
        <span className="hidden desk:inline">{t`${diff} mm from the base`}</span>
      </span>
    );
    if (result.state === 'base') {
      return [
        {
          ...screw,
          icon: Locked,
          tone: 'text-muted',
          label: (
            <>
              <span className="font-medium">{name}</span>
              <StatusMark
                icon={Locked}
                tone="text-muted"
                label={t`Base, leave it`}
                truncate={false}
              />
            </>
          ),
        },
      ];
    }
    if (result.state === 'level') {
      return [
        {
          ...screw,
          icon: CheckmarkOutline,
          tone: 'text-done',
          label: (
            <>
              <span className="font-medium">{name}</span>
              <StatusMark
                icon={CheckmarkOutline}
                tone="text-done"
                label={t({ message: 'Level', context: 'a bed screw within tolerance' })}
                truncate={false}
              />
              {numbers}
            </>
          ),
        },
      ];
    }
    const icon = result.sign === 'CW' ? RotateClockwise : RotateCounterclockwise;
    return [
      {
        ...screw,
        icon,
        tone: 'text-check',
        label: (
          <>
            <span className="font-medium">{name}</span>
            <StatusMark
              icon={icon}
              tone="text-check"
              label={turnWords(result.adjust, result.sign)}
              truncate={false}
            />
            {numbers}
          </>
        ),
      },
    ];
  });

  const measured = [
    last.at === null ? null : t`Measured at ${time(new Date(last.at))}`,
    last.bedC === null
      ? null
      : last.bedC > 0
        ? t`bed ${i18n.number(last.bedC, { maximumFractionDigits: 0 })} °C`
        : t`bed not heated`,
    t`tolerance ${fixed(screws.toleranceMm)} mm`,
  ]
    .filter((part) => part !== null)
    .join(' · ');

  const done = async () => {
    if (heated) {
      const ok = await send('bed_off', (client) =>
        client.PUT('/api/printers/{id}/heaters/{heater}', {
          params: { path: { id: printer.id, heater: 'heater_bed' } },
          body: { targetC: 0 },
        }),
      );
      if (!ok) return;
    }
    onClose();
  };
  const mesh = control.bindings.bed_mesh;
  const meshRefusal = actionRefusal('bed_mesh', control.actions.bed_mesh);
  const offerMesh = level && mesh?.present === true && meshAt === null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {level ? (
          <StatusMark
            icon={CheckmarkOutline}
            tone="text-done"
            label={t`Screws level`}
            truncate={false}
          />
        ) : (
          <StatusMark
            icon={RotateClockwise}
            tone="text-check"
            label={t`${last.out} of ${last.of} out of tolerance`}
            truncate={false}
          />
        )}
        <span className="text-meta text-muted">{measured}</span>
      </div>
      <BedScrews marks={marks} bed={screws.bed} compact={kiosk} />
      {meshAt !== null ? (
        <StatusMark
          icon={CheckmarkOutline}
          tone="text-done"
          label={t`Bed mesh measured at ${time(meshAt)}`}
          truncate={false}
        />
      ) : (
        <p className="m-0 max-w-prose text-muted">
          {level
            ? mesh !== null &&
              t`The bed is still hot: a bed mesh shows whether it is level beyond the screws, and goes into the bed level history.`
            : t({
                message: plural(last.out, {
                  one: 'Turn # screw, then measure again.',
                  other: 'Turn # screws, then measure again.',
                }),
              })}
        </p>
      )}
      {offerMesh && meshRefusal !== null && (
        <span className="text-meta text-muted">{meshRefusal}</span>
      )}
      {error !== undefined && <Alert tone="error">{error}</Alert>}
      {errors.bed_mesh !== undefined && <Alert tone="error">{errors.bed_mesh}</Alert>}
      {errors.bed_off !== undefined && <Alert tone="error">{errors.bed_off}</Alert>}
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap justify-end gap-2">
          {level ? (
            <>
              <Button variant="quiet" size={size} onPress={onMeasure}>
                <Trans>Measure again</Trans>
              </Button>
              <Button
                variant={offerMesh ? 'plain' : 'brass'}
                size={size}
                isPending={pending === 'bed_off'}
                onPress={() => void done()}
              >
                <Trans context="finish the steps">Done</Trans>
              </Button>
              {offerMesh && (
                <Button
                  variant="brass"
                  size={size}
                  isDisabled={control.actions.bed_mesh !== null}
                  isPending={pending === 'bed_mesh'}
                  onPress={() =>
                    void send('bed_mesh', (client) =>
                      client.POST('/api/printers/{id}/maintenance/{action}', {
                        params: { path: { id: printer.id, action: 'bed_mesh' } },
                        body: {},
                      }),
                    ).then((ok) => {
                      if (ok) setMeshAt(clock.now());
                    })
                  }
                >
                  <Trans>Measure the bed mesh</Trans>
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                variant="plain"
                size={size}
                isPending={pending === 'bed_off'}
                onPress={() => void done()}
              >
                <Trans context="finish the steps">Done</Trans>
              </Button>
              <Button variant="brass" size={size} onPress={onMeasure}>
                <Trans>Measure again</Trans>
              </Button>
            </>
          )}
        </div>
        {heated && (
          <span className="text-right text-meta text-muted">
            <Trans>Done switches the bed off.</Trans>
          </span>
        )}
      </div>
    </div>
  );
}
