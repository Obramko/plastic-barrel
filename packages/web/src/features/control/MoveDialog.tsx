import { ChevronDown } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import {
  CameraView,
  cameraSources,
  linksToStream,
  pictureRatio,
  shownCameras,
} from '../printer/Cameras.tsx';
import { EmergencyStop } from '../printer/EmergencyStop.tsx';
import { useHeaterName } from '../printer/heaterName.ts';
import { LightControl, LightNote } from '../printer/LightControl.tsx';
import type { CameraLight } from '../printer/useCameraLight.ts';
import { type BlockProps, Refused, useFixed, useRefusal } from './blocks.tsx';
import { HeaterRow } from './HeaterRow.tsx';
import {
  AxisPad,
  ForcedSwitch,
  HomeButton,
  MotorsOffButton,
  MoveRefusal,
  type Moves,
  moveErrorOf,
  StepChoice,
  useMoves,
} from './MovePad.tsx';
import type { Axis, Motion } from './motion.ts';

type Camera = PrinterView['cameras'][number];

const AXES: readonly Axis[] = ['X', 'Y', 'Z'];
/** How soon after one snapshot the next is loaded, for a camera whose stream a browser cannot play. */
const SNAPSHOT_MS = 1000;

/** The cameras a person can move the printer by: those shown on Overview that give an address. */
export function camerasToMoveBy(printer: PrinterView): Camera[] {
  return shownCameras(printer).shown.filter((camera) => {
    const { stream, snapshot } = cameraSources(printer.id, camera, printer.cameraAccess);
    return stream !== null || snapshot !== null;
  });
}

/**
 * How far forced moves took each axis. Klipper does not notice them, so its position is of no use
 * until the printer is homed. `moves` counts them; everything else is as given. One forced move
 * without an answer may or may not have gone, so from then on the distance is `unknown`.
 */
function useForcedDistance(moves: Moves, position: unknown) {
  const [forcedMm, setForcedMm] = useState<Partial<Record<Axis, number>> | 'unknown' | null>(null);
  const wasHomed = useRef(position !== null);
  useEffect(() => {
    const isHomed = position !== null;
    if (isHomed && !wasHomed.current) setForcedMm(null);
    wasHomed.current = isHomed;
  }, [position]);
  const counted: Moves = {
    ...moves,
    move: async (axis, sign) => {
      const { isForced, stepMm } = moves;
      const ok = await moves.move(axis, sign, isForced ? () => setForcedMm('unknown') : undefined);
      if (ok && isForced) {
        setForcedMm((sum) =>
          sum === 'unknown'
            ? sum
            : {
                ...sum,
                [axis]: Math.round(((sum?.[axis] ?? 0) + sign * stepMm) * 1000) / 1000,
              },
        );
      }
      return ok;
    },
    home: async () => {
      const ok = await moves.home();
      if (ok) setForcedMm(null);
      return ok;
    },
  };
  return { forcedMm, moves: counted };
}

/** The picture of one camera at a time, as large as its cell allows, with the light over a corner. */
function MovePicture({
  printer,
  cameras,
  onLight,
}: {
  printer: PrinterView;
  cameras: Camera[];
  onLight: (light: CameraLight) => void;
}) {
  const { t } = useLingui();
  const [chosen, setChosen] = useState<string | null>(null);
  const camera = cameras.find(({ name }) => name === chosen) ?? cameras[0];
  if (camera === undefined) return null;
  const several = cameras.length > 1;
  const ratio = pictureRatio(camera);
  // What stands in the cell with the picture, in rem: the choice of camera, a link to the stream.
  const choice = several ? 3.75 : 0;
  const link = linksToStream(camera, printer.cameraAccess) ? 3.25 : 0;
  const cell = { '--picture': `calc(100vw / ${ratio} + ${choice + link}rem)` } as CSSProperties;
  return (
    <div
      className="-mx-4 flex min-h-32 min-w-0 flex-[1000_1_0%] flex-col gap-2 max-h-(--picture) beside:mx-0 beside:max-h-none"
      style={cell}
    >
      {several && (
        <div className="shrink-0 px-4 beside:px-0">
          <SegmentedControl
            label={t`Camera`}
            labelHidden
            value={camera.name}
            onChange={setChosen}
            options={cameras.map(({ name }) => ({ id: name, label: name }))}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 [container-type:size]">
        <div
          className="relative mx-auto"
          style={{ width: `min(100%, calc((100cqh - ${link}rem) * ${ratio}))` }}
        >
          <CameraView
            key={camera.name}
            camera={camera}
            printerId={printer.id}
            access={printer.cameraAccess}
            refreshMs={SNAPSHOT_MS}
            layout="slide"
            onLight={onLight}
          />
          <div className="absolute top-2 right-2 rounded-control bg-chrome/80">
            <LightControl printerId={printer.id} camera={camera.name} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The heaters behind a line with their temperatures. */
function FoldedHeat(props: BlockProps) {
  const { t, i18n } = useLingui();
  const heaterName = useHeaterName();
  const { heaters } = props.printer.snapshot;
  if (heaters.length === 0) return null;
  const line = heaters
    .map((heater) => {
      const name = heaterName(heater).toLocaleLowerCase(i18n.locale);
      const temperature = i18n.number(heater.temperature, { maximumFractionDigits: 0 });
      return t`${name} ${temperature} °C`;
    })
    .join(', ');
  return (
    <details className="group flex flex-col border-rule border-t pt-2">
      <summary className="-ml-1 flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-control px-1 outline-brass-hi focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="-rotate-90 shrink-0 text-muted group-open:rotate-0"
        />
        <span className="font-medium">
          <Trans context="the heaters of a printer">Heat</Trans>
        </span>
        <span className="mono min-w-0 text-meta text-muted">{line}</span>
      </summary>
      <ul className="m-0 flex list-none flex-col gap-4 p-0 pt-2">
        {heaters.map((heater) => (
          <HeaterRow key={heater.id} {...props} heater={heater} />
        ))}
      </ul>
    </details>
  );
}

export interface MoveDialogProps extends Omit<BlockProps, 'kiosk'> {
  motion: Motion;
  /** Why the whole printer takes no action now; it stands under the arrows, which stay in place. */
  refusal: ReactNode;
  onClose: () => void;
}

/**
 * Moves a printer by what its camera shows, for a person who is not beside it (move with camera
 * design). Mount it to open it: each opening starts at 10 mm with forced moves off.
 */
export function MoveDialog({
  printer,
  control,
  request,
  motion,
  refusal,
  onClose,
}: MoveDialogProps) {
  const { t, i18n } = useLingui();
  const fixed = useFixed();
  const refused = useRefusal(control);
  const [light, setLight] = useState<CameraLight | null>(null);
  const props: BlockProps = { printer, control, request, kiosk: false };
  const { position } = control;
  const { forcedMm, moves } = useForcedDistance(useMoves({ ...props, motion }), position);
  const { name } = printer;
  const jobState = printer.snapshot.job.state;
  const idle = jobState !== 'printing' && jobState !== 'paused';
  // The line under the arrows says why already when it holds for them too.
  const homeRefusal = refused('move') === null ? (refused('home') ?? refused('motors_off')) : null;
  const moveError = moveErrorOf(request);
  const forced = AXES.flatMap((axis) => {
    const sum = forcedMm === 'unknown' ? undefined : forcedMm?.[axis];
    if (sum === undefined) return [];
    const distance = i18n.number(sum, { maximumFractionDigits: 3, signDisplay: 'exceptZero' });
    return [t`${axis} ${distance} mm`];
  }).join(', ');
  // The printer takes one action at a time, so a heater waits for the move as well.
  const heat: BlockProps =
    motion.moving === null
      ? props
      : {
          ...props,
          control: {
            ...control,
            actions: { ...control.actions, set_heater: 'action_in_progress' },
          },
        };

  return (
    <Modal
      full
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t`Movement: ${name}`}
      note={
        printer.mode === 'auto' && idle ? (
          <Trans>In auto: the first action switches it to manual</Trans>
        ) : null
      }
      actions={<EmergencyStop printer={printer} iconOnly />}
    >
      <div className="flex min-h-0 flex-1 flex-col px-4 desk:px-6 beside:grid beside:grid-cols-[minmax(0,1fr)_19rem] beside:gap-6 beside:pb-4">
        <MovePicture printer={printer} cameras={camerasToMoveBy(printer)} onLight={setLight} />
        <div className="flex min-h-[min(18.5rem,60dvh)] flex-1 flex-col gap-4 overflow-y-auto pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] beside:col-start-2 beside:min-h-0 beside:pt-0">
          <div className="flex flex-col gap-2">
            <StepChoice moves={moves} />
            <p className="mono m-0 min-h-5 text-meta text-muted">
              {forcedMm === 'unknown'
                ? t`By force: distance unknown`
                : forcedMm !== null
                  ? t`By force: ${forced}`
                  : position !== null &&
                    `X ${fixed(position.X, 1)} · Y ${fixed(position.Y, 1)} · Z ${fixed(position.Z, 1)}`}
            </p>
            <AxisPad moves={moves} size="small" />
          </div>
          {refusal}
          <MoveRefusal moves={moves} control={control} />
          {moveError !== undefined && <Alert tone="error">{moveError}</Alert>}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <HomeButton moves={moves} control={control} />
              <MotorsOffButton moves={moves} control={control} />
            </div>
            {homeRefusal !== null && <Refused>{homeRefusal}</Refused>}
          </div>
          <ForcedSwitch moves={moves} control={control} />
          <FoldedHeat {...heat} />
          {light !== null && <LightNote light={light} />}
        </div>
      </div>
    </Modal>
  );
}
