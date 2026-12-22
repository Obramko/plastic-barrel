import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  type CarbonIconType,
  Home,
  Power,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { type BlockProps, Refused, type Request, useFixed, useRefusal } from './blocks.tsx';
import type { Axis, Motion } from './motion.ts';
import type { ControlView } from './queries.ts';

/** One key for every motion, so that a new one clears what the last one failed with. */
const MOTION = 'motion';

/** The pad's own state: the step, whether moves are forced, and what a press sends. */
export function useMoves({
  printer,
  control,
  request,
  motion,
  kiosk,
}: BlockProps & { motion: Motion }) {
  const { t } = useLingui();
  const xySteps = control.steps.moveMm.X;
  const [step, setStep] = useState(String(xySteps.includes(10) ? 10 : (xySteps[0] ?? 1)));
  const [forced, setForced] = useState(false);
  const offer = kiosk ? null : control.forceMove;
  const isForced = forced && offer?.enabled === true;
  const stepMm = Number(step);
  const params = { path: { id: printer.id } };
  return {
    step,
    setStep,
    stepMm,
    steps: xySteps,
    zSteps: control.steps.moveMm.Z,
    offer,
    isForced,
    setForced,
    isRefused: control.actions.move !== null,
    motion,
    /** `onUnanswered` runs when no answer came: the printer may have moved all the same. */
    move: (axis: Axis, sign: 1 | -1, onUnanswered?: () => void) =>
      motion.run(`${axis}${sign === 1 ? '+' : '-'}`, () =>
        request.send(
          MOTION,
          (client) =>
            client.POST(isForced ? '/api/printers/{id}/force-move' : '/api/printers/{id}/move', {
              params,
              body: { axis, distanceMm: sign * stepMm },
            }),
          {
            text: t`No answer came, but the printer may have moved. Check before you press again.`,
            onUnanswered,
          },
        ),
      ),
    home: () =>
      motion.run('home', () =>
        request.send(MOTION, (client) => client.POST('/api/printers/{id}/home', { params })),
      ),
    motorsOff: () =>
      motion.run('motors_off', () =>
        request.send(MOTION, (client) => client.POST('/api/printers/{id}/motors-off', { params })),
      ),
  };
}

export type Moves = ReturnType<typeof useMoves>;

/** The printer's or the server's words on the last motion that failed. */
export function moveErrorOf(request: Request): string | undefined {
  return request.errors[MOTION];
}

export function HomeButton({ moves, control }: { moves: Moves; control: ControlView }) {
  const { moving } = moves.motion;
  const isPending = moving === 'home';
  return (
    <Button
      isDisabled={!isPending && (moving !== null || control.actions.home !== null)}
      isPending={isPending}
      onPress={() => void moves.home()}
    >
      <Home size={16} aria-hidden="true" />
      <Trans>Home all axes</Trans>
    </Button>
  );
}

export function MotorsOffButton({ moves, control }: { moves: Moves; control: ControlView }) {
  const { moving } = moves.motion;
  const isPending = moving === 'motors_off';
  return (
    <Button
      isDisabled={!isPending && (moving !== null || control.actions.motors_off !== null)}
      isPending={isPending}
      onPress={() => void moves.motorsOff()}
    >
      <Power size={16} aria-hidden="true" />
      <Trans>Motors off</Trans>
    </Button>
  );
}

export function StepChoice({ moves }: { moves: Moves }) {
  const { t, i18n } = useLingui();
  return (
    <InGroupContext.Provider value={true}>
      <SegmentedControl
        label={t`Step, mm`}
        value={moves.step}
        onChange={moves.setStep}
        isDisabled={moves.isRefused}
        options={moves.steps.map((value) => ({
          id: String(value),
          label: i18n.number(value, { maximumFractionDigits: 3 }),
        }))}
      />
    </InGroupContext.Provider>
  );
}

function PadButton({
  icon: Icon,
  axis,
  sign,
  moves,
  className = 'w-full',
}: {
  icon: CarbonIconType;
  axis: Axis;
  sign: 1 | -1;
  moves: Moves;
  className?: string;
}) {
  const { t, i18n } = useLingui();
  const { isForced, stepMm } = moves;
  const { moving } = moves.motion;
  const isPending = moving === `${axis}${sign === 1 ? '+' : '-'}`;
  const isRefused = moves.isRefused || (axis === 'Z' && !moves.zSteps.includes(stepMm));
  const distance = i18n.number(sign * stepMm, { maximumFractionDigits: 3 });
  return (
    <Button
      // Red when it moves by FORCE_MOVE.
      variant={isForced ? 'danger' : 'plain'}
      aria-label={isForced ? t`Force ${axis} by ${distance} mm` : t`Move ${axis} by ${distance} mm`}
      // The pressed arrow keeps the focus while it waits, so it is never disabled.
      isDisabled={!isPending && (moving !== null || isRefused)}
      isPending={isPending}
      onPress={() => void moves.move(axis, sign)}
      className={`aspect-square flex-col gap-0 px-0 desk:size-16 ${className}`}
    >
      {!isPending && <Icon size={32} aria-hidden="true" />}
      <span aria-hidden="true" className={`mono text-meta ${isForced ? '' : 'text-muted'}`}>
        {`${axis}${sign === 1 ? '+' : '−'}`}
      </span>
    </Button>
  );
}

/**
 * The arrows of X and Y, with Z in a column of its own (printer control spec 12.6). On a phone they
 * fill the width; `small` keeps them at 56 px, so a picture fits above them.
 */
export function AxisPad({ moves, size = 'full' }: { moves: Moves; size?: 'full' | 'small' }) {
  const small = size === 'small';
  const button = small ? 'size-14' : 'w-full';
  return (
    <div className={small ? 'flex justify-center gap-10 desk:gap-6' : 'flex gap-4 desk:gap-6'}>
      <div
        className={`grid gap-2 desk:flex-none desk:grid-cols-[repeat(3,4rem)] ${
          small ? 'grid-cols-[repeat(3,3.5rem)]' : 'flex-[3] grid-cols-3'
        }`}
      >
        <span />
        <PadButton icon={ArrowUp} axis="Y" sign={1} moves={moves} className={button} />
        <span />
        <PadButton icon={ArrowLeft} axis="X" sign={-1} moves={moves} className={button} />
        <span />
        <PadButton icon={ArrowRight} axis="X" sign={1} moves={moves} className={button} />
        <span />
        <PadButton icon={ArrowDown} axis="Y" sign={-1} moves={moves} className={button} />
        <span />
      </div>
      <div className={`grid grid-rows-3 gap-2 desk:flex-none ${small ? '' : 'flex-1'}`}>
        <PadButton icon={ArrowUp} axis="Z" sign={1} moves={moves} className={button} />
        <span />
        <PadButton icon={ArrowDown} axis="Z" sign={-1} moves={moves} className={button} />
      </div>
    </div>
  );
}

/** Why the arrows, or those of Z alone, take no press. */
export function MoveRefusal({ moves, control }: { moves: Moves; control: ControlView }) {
  const fixed = useFixed();
  const refused = useRefusal(control)('move');
  const maxZ = fixed(Math.max(...moves.zSteps), 0);
  if (refused !== null) return <Refused>{refused}</Refused>;
  if (moves.zSteps.includes(moves.stepMm)) return null;
  return (
    <Refused>
      <Trans>Z moves {maxZ} mm at most.</Trans>
    </Refused>
  );
}

/** What the printer's config needs before Klipper has `FORCE_MOVE`. */
const FORCE_MOVE_CONFIG = '[force_move]\nenable_force_move: True';

/**
 * The switch that sends the pad's moves as `FORCE_MOVE`. Turning it on warns first, turning it off
 * asks nothing; without the command in the printer's config it says what to add.
 */
function ForceMoveSwitch({
  isOn,
  isEnabled,
  isDisabled,
  onChange,
}: {
  isOn: boolean;
  /** Whether Klipper has the command. */
  isEnabled: boolean;
  isDisabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const { t } = useLingui();
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex flex-col items-start gap-1">
      <Switch
        isSelected={isOn}
        isDisabled={isDisabled || !isEnabled}
        onChange={(on) => (on ? setAsking(true) : onChange(false))}
      >
        <Trans>Forced moves (FORCE_MOVE)</Trans>
      </Switch>
      {isEnabled ? (
        <span className="text-meta text-muted">
          {isOn ? (
            <Trans>The red arrows move with no homing and no limits.</Trans>
          ) : (
            <Trans>Move without homing and without limits.</Trans>
          )}
        </span>
      ) : (
        <>
          <Refused>
            <Trans>
              Off in the printer's config. To use it, add this to printer.cfg and restart Klipper:
            </Trans>
          </Refused>
          <pre className="mono m-0 self-stretch overflow-auto whitespace-pre rounded-control bg-ground p-3 text-meta">
            {FORCE_MOVE_CONFIG}
          </pre>
        </>
      )}
      <ConfirmDialog
        title={t`Turn on forced moves?`}
        isOpen={asking}
        onClose={() => setAsking(false)}
        confirmLabel={t`Turn on`}
        onConfirm={async () => {
          onChange(true);
          return null;
        }}
      >
        <span className="flex flex-col gap-3">
          <span className="font-medium text-text">
            <Trans>This can damage the printer.</Trans>
          </span>
          <span>
            <Trans>
              Klipper does not know where the axis is, so nothing stops it at the end of its travel
              or at the bed. The arrows move at once, without asking again.
            </Trans>
          </span>
          <span>
            <Trans>Home the axes afterwards, even if they were homed before.</Trans>
          </span>
        </span>
      </ConfirmDialog>
    </div>
  );
}

/** The switch for forced moves, where the printer may have them. */
export function ForcedSwitch({ moves, control }: { moves: Moves; control: ControlView }) {
  if (moves.offer === null) return null;
  return (
    <ForceMoveSwitch
      isOn={moves.isForced}
      isEnabled={moves.offer.enabled}
      isDisabled={control.actions.force_move !== null}
      onChange={moves.setForced}
    />
  );
}
