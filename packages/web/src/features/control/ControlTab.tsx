import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  type CarbonIconType,
  CheckmarkOutline,
  Home,
  Information,
  Power,
  TemperatureFrigid,
  WindStream,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { GaugeRing, HeaterGauge } from '../printer/HeaterGauge.tsx';
import { useHeaterName } from '../printer/heaterName.ts';
import { InterruptingRestart } from '../printer/KlipperRestart.tsx';
import { ColdPullDialog } from './ColdPullDialog.tsx';
import { type FilamentAction, FilamentDialog } from './FilamentDialog.tsx';
import {
  type ControlActionName,
  type ControlView,
  controlErrorText,
  controlKey,
  controlQuery,
  macrosQuery,
  useControlRequest,
} from './queries.ts';
import { PRINTER_REFUSALS, usePrinterRefusalText, useRefusalText } from './refusals.ts';
import { ScrewsDialog } from './ScrewsDialog.tsx';

type Request = ReturnType<typeof useControlRequest>;

interface BlockProps {
  printer: PrinterView;
  control: ControlView;
  request: Request;
  /** On a kiosk: dialogs with large buttons (kiosk design, section 8). */
  kiosk: boolean;
}

/**
 * The heading row of every block holds a 44 px button's height, so the two columns' headings line up
 * whether a block has a button beside its heading or not.
 */
const BLOCK = '[&>div:first-child]:min-h-11';

/** Why a control is greyed, under it (printer control spec 12.4). */
function Refused({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-start gap-1.5 text-meta text-muted">
      <Information size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </span>
  );
}

/** A refusal line for an action, when it has one of its own. */
function useRefusal(control: ControlView) {
  const text = useRefusalText();
  return (action: ControlActionName) => text(action, control.actions[action]);
}

/** A number with a fixed count of decimals in the app language, such as "0,025". */
function useFixed() {
  const { i18n } = useLingui();
  return (value: number, digits: number) =>
    i18n.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** The tool a heater serves: `extruder` is 0, `extruder1` is 1; null for any other heater. */
function heaterTool(id: string): number | null {
  if (id === 'extruder') return 0;
  const match = /^extruder(\d+)$/.exec(id);
  return match === null ? null : Number(match[1]);
}

function HeaterRow({
  printer,
  control,
  request,
  heater,
}: BlockProps & { heater: PrinterView['snapshot']['heaters'][number] }) {
  const { t, i18n } = useLingui();
  const name = useHeaterName()(heater);
  const [draft, setDraft] = useState<number | null>(null);
  const tool = heaterTool(heater.id);
  const quick =
    tool !== null
      ? (control.spoolTempsC[String(tool)] ?? null)
      : heater.kind === 'bed'
        ? control.spoolBedC
        : null;
  const value = draft ?? (heater.target > 0 ? heater.target : (quick ?? 0));
  const refused = control.actions.set_heater !== null;
  const key = `heater:${heater.id}`;
  const set = (targetC: number) =>
    void request
      .send(key, (client) =>
        client.PUT('/api/printers/{id}/heaters/{heater}', {
          params: { path: { id: printer.id, heater: heater.id } },
          body: { targetC },
        }),
      )
      .then((ok) => {
        if (ok) setDraft(null);
      });
  const quickText = quick === null ? null : i18n.number(quick, { maximumFractionDigits: 0 });
  return (
    <li className="flex flex-col gap-3">
      <HeaterGauge heater={heater} as="div" />
      <div className="flex flex-wrap items-end gap-2">
        <NumberField
          label={t`Target for ${name}, °C`}
          labelHidden
          minValue={0}
          maxValue={400}
          step={5}
          incrementLabel={t`Warmer`}
          decrementLabel={t`Cooler`}
          value={value}
          onChange={setDraft}
          isDisabled={refused}
        />
        <Button isDisabled={refused} isPending={request.pending === key} onPress={() => set(value)}>
          <Trans>Set</Trans>
        </Button>
        {quickText !== null && quick !== null && (
          <Button variant="quiet" isDisabled={refused} onPress={() => set(quick)}>
            <Trans>Spool {quickText} °C</Trans>
          </Button>
        )}
        <Button variant="quiet" isDisabled={refused} onPress={() => set(0)}>
          <Trans context="switch a heater or a fan off">Off</Trans>
        </Button>
      </div>
      {request.errors[key] !== undefined && <Alert tone="error">{request.errors[key]}</Alert>}
    </li>
  );
}

/** A fan in a person's words: the part cooling fan, or the name of its `fan_generic`. */
function useFanName(): (id: string) => string {
  const { t } = useLingui();
  return (id) => (id === 'fan' ? t`Part cooling` : id.replace(/^[a-z_]+ /, ''));
}

function FanRow({
  printer,
  control,
  request,
  fan,
}: BlockProps & { fan: ControlView['fans'][number] }) {
  const { t, i18n } = useLingui();
  const name = useFanName()(fan.id);
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? (fan.speedPct > 0 ? fan.speedPct : 100);
  const refused = control.actions.set_fan !== null;
  const key = `fan:${fan.id}`;
  const on = fan.speedPct > 0;
  const speed = i18n.number(fan.speedPct, { maximumFractionDigits: 0 });
  const set = (speedPct: number) =>
    void request
      .send(key, (client) =>
        client.PUT('/api/printers/{id}/fans/{fan}', {
          params: { path: { id: printer.id, fan: fan.id } },
          body: { speedPct },
        }),
      )
      .then((ok) => {
        if (ok) setDraft(null);
      });
  return (
    <li className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <GaugeRing share={on ? fan.speedPct / 100 : null} active={on}>
          <WindStream size={24} aria-hidden="true" />
        </GaugeRing>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-muted">{name}</span>
          <span className="mono font-semibold text-heading">
            {on ? t`${speed} %` : <Trans>off</Trans>}
          </span>
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <NumberField
          label={t`Speed of ${name}, %`}
          labelHidden
          minValue={0}
          maxValue={100}
          step={10}
          incrementLabel={t`Faster`}
          decrementLabel={t`Slower`}
          value={value}
          onChange={setDraft}
          isDisabled={refused}
        />
        <Button isDisabled={refused} isPending={request.pending === key} onPress={() => set(value)}>
          <Trans>Set</Trans>
        </Button>
        <Button variant="quiet" isDisabled={refused} onPress={() => set(100)}>
          <Trans>Full</Trans>
        </Button>
        <Button variant="quiet" isDisabled={refused} onPress={() => set(0)}>
          <Trans context="switch a heater or a fan off">Off</Trans>
        </Button>
      </div>
      {fan.kind === 'part' && printer.snapshot.job.state === 'printing' && (
        <Refused>
          <Trans>
            During a print the file sets this fan and overrides your speed at the next layer.
          </Trans>
        </Refused>
      )}
      {request.errors[key] !== undefined && <Alert tone="error">{request.errors[key]}</Alert>}
    </li>
  );
}

/** Heat and fans (printer control spec 4, 12.5). */
function HeatBlock(props: BlockProps) {
  const { t, i18n } = useLingui();
  const { printer, control, request } = props;
  const refusal = useRefusal(control);
  const fanName = useFanName();
  const coolRefused = refusal('cool_down');
  const autoFans = control.autoFans.map(fanName);
  const autoList = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(autoFans);
  return (
    <Section
      title={t`Heat and fans`}
      divider={false}
      className={BLOCK}
      aside={
        <Button
          isDisabled={control.actions.cool_down !== null}
          isPending={request.pending === 'cool_down'}
          onPress={() =>
            void request.send('cool_down', (client) =>
              client.POST('/api/printers/{id}/cool-down', { params: { path: { id: printer.id } } }),
            )
          }
        >
          <TemperatureFrigid size={16} aria-hidden="true" />
          <Trans>Switch heaters off</Trans>
        </Button>
      }
    >
      {coolRefused !== null && <Refused>{coolRefused}</Refused>}
      {request.errors.cool_down !== undefined && (
        <Alert tone="error">{request.errors.cool_down}</Alert>
      )}
      {printer.snapshot.heaters.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No heaters reported yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {printer.snapshot.heaters.map((heater) => (
            <HeaterRow key={heater.id} {...props} heater={heater} />
          ))}
        </ul>
      )}
      {(control.fans.length > 0 || autoFans.length > 0) && (
        <div className="flex flex-col gap-4 border-rule border-t pt-4">
          {control.fans.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-4 p-0">
              {control.fans.map((fan) => (
                <FanRow key={fan.id} {...props} fan={fan} />
              ))}
            </ul>
          )}
          {autoFans.length > 0 && (
            <p className="m-0 text-meta text-muted">
              <Trans>Klipper runs these fans by itself; they are not set here: {autoList}.</Trans>
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

function PadButton({
  icon: Icon,
  axis,
  label,
  isDisabled,
  onPress,
}: {
  icon: CarbonIconType;
  axis: string;
  label: string;
  isDisabled: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      aria-label={label}
      isDisabled={isDisabled}
      onPress={onPress}
      className="aspect-square w-full flex-col gap-0 px-0 desk:size-16"
    >
      <Icon size={32} aria-hidden="true" />
      <span aria-hidden="true" className="mono text-meta text-muted">
        {axis}
      </span>
    </Button>
  );
}

type Axis = 'X' | 'Y' | 'Z';
const AXES: readonly Axis[] = ['X', 'Y', 'Z'];

/** What the printer's config needs before Klipper moves an axis that is not homed. */
const FORCE_MOVE_CONFIG = '[force_move]\nenable_force_move: True';

/**
 * The axes that are not homed and that the pad moves by `FORCE_MOVE` instead of an ordinary move.
 * None on a kiosk, where the question before such a move has no place, and while the printer cannot
 * be asked.
 */
function unhomedAxes(control: ControlView, kiosk: boolean): Axis[] {
  if (kiosk || control.forceMove === null) return [];
  return AXES.filter((axis) => !control.homedAxes.includes(axis.toLowerCase()));
}

/** Under the pad: which axes are not homed, and how they move or why they do not. */
function UnhomedNote({
  control,
  axes,
  stepMm,
}: {
  control: ControlView;
  axes: Axis[];
  stepMm: number;
}) {
  const { t, i18n } = useLingui();
  const offer = control.forceMove;
  if (axes.length === 0 || offer === null) return null;
  const list = (names: readonly string[]) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(names);
  const names = list(axes);
  const reasons = {
    two_heads: t`two heads share it`,
    several_motors: t`several motors pull it together`,
    unknown_kinematics: t`the farm does not know which motors move it`,
  };
  const open = axes.filter((axis) => offer.axes[axis] === null);
  const steps = control.steps.forceMoveMm;
  const tooFar = open.some(
    (axis) => !steps[axis].includes(stepMm) || !steps[axis].includes(-stepMm),
  );
  const most = i18n.number(Math.max(...open.flatMap((axis) => steps[axis])));
  const down = i18n.number(Math.abs(Math.min(...steps.Z)));
  if (!offer.enabled && open.length > 0) {
    return (
      <div className="flex flex-col gap-2">
        <Refused>
          <Trans>
            Not homed: {names}. Home the axes first. To move one without homing, add this to the
            printer's config and restart Klipper:
          </Trans>
        </Refused>
        <pre className="mono m-0 overflow-auto whitespace-pre rounded-control bg-ground p-3 text-meta">
          {FORCE_MOVE_CONFIG}
        </pre>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Refused>
        {open.length > 0 ? (
          <Trans>Not homed: {names}. An arrow asks first, then moves without homing.</Trans>
        ) : (
          <Trans>Not homed: {names}. Home the axes first.</Trans>
        )}
      </Refused>
      {axes.map((axis) => {
        const block = offer.axes[axis];
        if (block === null) return null;
        const reason = reasons[block];
        return (
          <Refused key={axis}>
            <Trans>
              {axis} does not move without homing: {reason}.
            </Trans>
          </Refused>
        );
      })}
      {tooFar && (
        <Refused>
          {open.includes('Z') ? (
            <Trans>
              Without homing an axis moves {most} mm at most, and Z− {down} mm.
            </Trans>
          ) : (
            <Trans>Without homing an axis moves {most} mm at most.</Trans>
          )}
        </Refused>
      )}
    </div>
  );
}

/** Asks before an axis that is not homed moves, naming it, the direction and what can go wrong. */
function ForceMoveDialog({
  printer,
  move,
  onClose,
}: {
  printer: PrinterView;
  /** The move in question; null while the dialog is closed. */
  move: { axis: Axis; distanceMm: number } | null;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  // Keeps the last move's words while the dialog closes.
  const [shown, setShown] = useState(move);
  if (move !== null && move !== shown) setShown(move);
  if (shown === null) return null;
  const { axis, distanceMm } = shown;
  const distance = i18n.number(distanceMm, { signDisplay: 'always', maximumFractionDigits: 3 });
  return (
    <ConfirmDialog
      title={t`Move ${axis} by ${distance} mm without homing?`}
      isOpen={move !== null}
      onClose={onClose}
      confirmLabel={t`Move ${axis} by ${distance} mm`}
      tone="brass"
      onConfirm={async () => {
        const { response, error } = await api.POST('/api/printers/{id}/force-move', {
          params: { path: { id: printer.id } },
          body: { axis, distanceMm },
        });
        void queryClient.invalidateQueries({ queryKey: controlKey(printer.id) });
        return response.ok
          ? null
          : (controlErrorText(error) ?? t`The server did not answer. Try again in a moment.`);
      }}
    >
      <span className="flex flex-col gap-3">
        {axis === 'Z' && (
          <span className="font-medium text-text">
            {distanceMm > 0 ? (
              <Trans>The nozzle and the bed move apart.</Trans>
            ) : (
              <Trans>The nozzle and the bed move closer together.</Trans>
            )}
          </span>
        )}
        <span>
          <Trans>
            Klipper does not know where this axis is, so nothing stops it at the end of its travel.
            Look at the printer first.
          </Trans>
        </span>
        <span>
          <Trans>The axis still has to be homed afterwards.</Trans>
        </span>
      </span>
    </ConfirmDialog>
  );
}

/** Movement: home, motors off, the axis pad and babystep (printer control spec 5, 12.6). */
function MoveBlock({
  printer,
  control,
  request,
  kiosk,
  canControl,
  canMotors,
}: BlockProps & { canControl: boolean; canMotors: boolean }) {
  const { t, i18n } = useLingui();
  const fixed = useFixed();
  const refusal = useRefusal(control);
  const xySteps = control.steps.moveMm.X;
  const zSteps = control.steps.moveMm.Z;
  const [step, setStep] = useState(String(xySteps.includes(10) ? 10 : (xySteps[0] ?? 1)));
  const babySteps = control.steps.babystepMm;
  const [baby, setBaby] = useState(
    String(babySteps.includes(0.025) ? 0.025 : (babySteps[0] ?? 0.01)),
  );
  const stepMm = Number(step);
  const moveRefused = !canControl || control.actions.move !== null;
  const zTooFar = !zSteps.includes(stepMm);
  const maxZ = fixed(Math.max(...zSteps), 0);
  const homeRefusal = refusal('home') ?? refusal('motors_off');
  const position = control.position;
  const decimal = (value: number) => i18n.number(value, { maximumFractionDigits: 3 });

  const unhomed = unhomedAxes(control, kiosk);
  const [asking, setAsking] = useState<{ axis: Axis; distanceMm: number } | null>(null);
  /** Whether an arrow is greyed: by the rules of a forced move on an axis that is not homed. */
  const arrowRefused = (axis: Axis, sign: 1 | -1): boolean => {
    if (!unhomed.includes(axis)) return moveRefused || (axis === 'Z' && zTooFar);
    return (
      !canControl ||
      control.actions.force_move !== null ||
      control.forceMove?.enabled !== true ||
      control.forceMove.axes[axis] !== null ||
      !control.steps.forceMoveMm[axis].includes(sign * stepMm)
    );
  };
  const move = (axis: Axis, sign: 1 | -1) => {
    if (unhomed.includes(axis)) {
      setAsking({ axis, distanceMm: sign * stepMm });
      return;
    }
    void request.send('move', (client) =>
      client.POST('/api/printers/{id}/move', {
        params: { path: { id: printer.id } },
        body: { axis, distanceMm: sign * stepMm },
      }),
    );
  };
  const babystep = (sign: 1 | -1) =>
    void request.send('babystep', (client) =>
      client.POST('/api/printers/{id}/babystep', {
        params: { path: { id: printer.id } },
        body: { adjustMm: sign * Number(baby) },
      }),
    );
  const padLabel = (axis: string, sign: 1 | -1) => {
    const distance = decimal(sign * stepMm);
    return t`Move ${axis} by ${distance} mm`;
  };
  const offset = control.unsavedZOffsetMm;
  const offsetText = fixed(offset, 3);
  const babyRefusal = refusal('babystep');
  const moveError = request.errors.move ?? request.errors.home ?? request.errors.motors_off;

  return (
    <Section title={t`Movement`} className={`${BLOCK} desk:border-t-0 desk:pt-0`}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {canControl && (
            <Button
              isDisabled={control.actions.home !== null}
              isPending={request.pending === 'home'}
              onPress={() =>
                void request.send('home', (client) =>
                  client.POST('/api/printers/{id}/home', { params: { path: { id: printer.id } } }),
                )
              }
            >
              <Home size={16} aria-hidden="true" />
              <Trans>Home all axes</Trans>
            </Button>
          )}
          {canMotors && (
            <Button
              isDisabled={control.actions.motors_off !== null}
              isPending={request.pending === 'motors_off'}
              onPress={() =>
                void request.send('motors_off', (client) =>
                  client.POST('/api/printers/{id}/motors-off', {
                    params: { path: { id: printer.id } },
                  }),
                )
              }
            >
              <Power size={16} aria-hidden="true" />
              <Trans>Motors off</Trans>
            </Button>
          )}
          {position !== null && (
            <span className="mono text-muted">
              {`X ${fixed(position.X, 1)} · Y ${fixed(position.Y, 1)} · Z ${fixed(position.Z, 1)}`}
            </span>
          )}
        </div>
        {homeRefusal !== null && <Refused>{homeRefusal}</Refused>}
      </div>
      {canControl && (
        <div className="flex flex-col gap-3">
          <InGroupContext.Provider value={true}>
            <SegmentedControl
              label={t`Step, mm`}
              value={step}
              onChange={setStep}
              isDisabled={moveRefused}
              options={xySteps.map((value) => ({ id: String(value), label: decimal(value) }))}
            />
          </InGroupContext.Provider>
          <div className="flex gap-4 desk:gap-6">
            <div className="grid flex-[3] grid-cols-3 gap-2 desk:flex-none desk:grid-cols-[repeat(3,4rem)]">
              <span />
              <PadButton
                icon={ArrowUp}
                axis="Y+"
                label={padLabel('Y', 1)}
                isDisabled={arrowRefused('Y', 1)}
                onPress={() => move('Y', 1)}
              />
              <span />
              <PadButton
                icon={ArrowLeft}
                axis="X−"
                label={padLabel('X', -1)}
                isDisabled={arrowRefused('X', -1)}
                onPress={() => move('X', -1)}
              />
              <span />
              <PadButton
                icon={ArrowRight}
                axis="X+"
                label={padLabel('X', 1)}
                isDisabled={arrowRefused('X', 1)}
                onPress={() => move('X', 1)}
              />
              <span />
              <PadButton
                icon={ArrowDown}
                axis="Y−"
                label={padLabel('Y', -1)}
                isDisabled={arrowRefused('Y', -1)}
                onPress={() => move('Y', -1)}
              />
              <span />
            </div>
            <div className="grid flex-1 grid-rows-3 gap-2 desk:flex-none">
              <PadButton
                icon={ArrowUp}
                axis="Z+"
                label={padLabel('Z', 1)}
                isDisabled={arrowRefused('Z', 1)}
                onPress={() => move('Z', 1)}
              />
              <span />
              <PadButton
                icon={ArrowDown}
                axis="Z−"
                label={padLabel('Z', -1)}
                isDisabled={arrowRefused('Z', -1)}
                onPress={() => move('Z', -1)}
              />
            </div>
          </div>
          {refusal('move') !== null ? (
            <Refused>{refusal('move')}</Refused>
          ) : (
            zTooFar &&
            !unhomed.includes('Z') && (
              <Refused>
                <Trans>Z moves {maxZ} mm at most.</Trans>
              </Refused>
            )
          )}
          {control.actions.force_move === null && (
            <UnhomedNote control={control} axes={unhomed} stepMm={stepMm} />
          )}
          <ForceMoveDialog printer={printer} move={asking} onClose={() => setAsking(null)} />
        </div>
      )}
      {moveError !== undefined && <Alert tone="error">{moveError}</Alert>}
      {canControl && (
        <div className="flex flex-col gap-3 border-rule border-t pt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium text-label">
              <Trans>Z offset during a print</Trans>
            </span>
            <span className="mono text-heading">{t`${offsetText} mm`}</span>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <SegmentedControl
              label={t`Babystep, mm`}
              labelHidden
              value={baby}
              onChange={setBaby}
              isDisabled={control.actions.babystep !== null}
              options={babySteps.map((value) => ({ id: String(value), label: decimal(value) }))}
            />
            <Button
              isDisabled={control.actions.babystep !== null}
              isPending={request.pending === 'babystep'}
              onPress={() => babystep(-1)}
            >
              <Trans>Closer to the bed</Trans>
            </Button>
            <Button isDisabled={control.actions.babystep !== null} onPress={() => babystep(1)}>
              <Trans>Further from the bed</Trans>
            </Button>
          </div>
          {babyRefusal !== null && <Refused>{babyRefusal}</Refused>}
          {request.errors.babystep !== undefined && (
            <Alert tone="error">{request.errors.babystep}</Alert>
          )}
        </div>
      )}
    </Section>
  );
}

function ActionRow({
  name,
  line,
  button,
  refusal,
  isDisabled = false,
  isPending = false,
  onPress,
  mono = false,
  error,
}: {
  name: string;
  line: ReactNode;
  button: string;
  refusal: string | null;
  isDisabled?: boolean;
  isPending?: boolean;
  onPress: () => void;
  mono?: boolean;
  error?: string | undefined;
}) {
  return (
    <li className="flex flex-col gap-2 border-rule border-t py-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={`font-medium [overflow-wrap:anywhere] ${mono ? 'mono' : ''}`}>
            {name}
          </span>
          <span className="text-meta text-muted">{refusal ?? line}</span>
        </span>
        <Button isDisabled={isDisabled || refusal !== null} isPending={isPending} onPress={onPress}>
          {button}
        </Button>
      </div>
      {error !== undefined && <Alert tone="error">{error}</Alert>}
    </li>
  );
}

/** Maintenance (printer control spec 6, 12.7). */
function MaintenanceBlock({ printer, control, request, kiosk }: BlockProps) {
  const { t, i18n } = useLingui();
  const { time } = useDates();
  const clock = useClock();
  const api = useApi();
  const fixed = useFixed();
  const refusal = useRefusal(control);
  const [filament, setFilament] = useState<FilamentAction | null>(null);
  const [coldPull, setColdPull] = useState(false);
  const [screwsOpen, setScrewsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [doneAt, setDoneAt] = useState<Record<string, Date>>({});
  const degrees = (value: number) => i18n.number(value, { maximumFractionDigits: 0 });
  const tool = String(printer.snapshot.activeTool ?? 0);
  const spoolC = control.spoolTempsC[tool] ?? null;
  const name = printer.name;

  const run = (action: 'level' | 'bed_mesh' | 'cold_pull') =>
    void request
      .send(action, (client) =>
        client.POST('/api/printers/{id}/maintenance/{action}', {
          params: { path: { id: printer.id, action } },
          body: {},
        }),
      )
      .then((ok) => {
        if (ok) setDoneAt((current) => ({ ...current, [action]: clock.now() }));
      });
  const done = (action: string, otherwise: ReactNode): ReactNode => {
    const at = doneAt[action];
    return at === undefined ? (
      otherwise
    ) : (
      <StatusMark
        icon={CheckmarkOutline}
        tone="text-done"
        label={t`Done at ${time(at)}`}
        truncate={false}
      />
    );
  };
  const missing = (command: string) => t`${command} is not on the printer`;

  const filamentLine = (action: FilamentAction) => {
    const binding = control.bindings[action];
    if (binding === null) return null;
    const command = binding.command;
    if (!binding.present) return missing(command);
    if (spoolC === null) return t`${command}, at a temperature you enter`;
    const temp = degrees(spoolC);
    return binding.tempParam !== null
      ? t`${command} at ${temp} °C`
      : t`${command} after heating to ${temp} °C`;
  };

  const offset = control.unsavedZOffsetMm;
  const offsetText = fixed(offset, 3);
  const sections = control.saveSections;
  const saveLine =
    offset !== 0 && sections.length > 0
      ? t`Waiting to be saved: Z offset ${offsetText} mm and ${sections.join(', ')}`
      : offset !== 0
        ? t`Waiting to be saved: Z offset ${offsetText} mm`
        : sections.length > 0
          ? t`Waiting to be saved: ${sections.join(', ')}`
          : t`Nothing to save`;
  const probe = printer.capabilities.includes('bed_probe');
  const cold = control.bindings.cold_pull;
  const hot = degrees(control.coldPull.hotC);
  const coldC = degrees(control.coldPull.coldC);

  const rows: ReactNode[] = [];
  for (const action of ['load_filament', 'unload_filament'] as const) {
    const line = filamentLine(action);
    if (line === null) continue;
    rows.push(
      <ActionRow
        key={action}
        name={
          action === 'load_filament'
            ? t({ message: 'Load filament', context: 'a maintenance action' })
            : t({ message: 'Unload filament', context: 'a maintenance action' })
        }
        line={line}
        button={action === 'load_filament' ? t`Load…` : t`Unload…`}
        refusal={refusal(action)}
        isDisabled={control.actions[action] !== null || control.bindings[action]?.present !== true}
        onPress={() => setFilament(action)}
      />,
    );
  }
  rows.push(
    cold === null ? (
      <ActionRow
        key="cold_pull"
        name="Cold pull"
        line={t`Step by step: heat to ${hot} °C, push through, cool to ${coldC} °C, pull`}
        button={t`Start…`}
        refusal={refusal('cold_pull')}
        isDisabled={control.actions.cold_pull !== null}
        onPress={() => setColdPull(true)}
      />
    ) : (
      <ActionRow
        key="cold_pull"
        name="Cold pull"
        line={done('cold_pull', cold.present ? cold.command : missing(cold.command))}
        button={t`Run`}
        refusal={refusal('cold_pull')}
        isDisabled={control.actions.cold_pull !== null || !cold.present}
        isPending={request.pending === 'cold_pull'}
        onPress={() => run('cold_pull')}
        error={request.errors.cold_pull}
      />
    ),
  );
  for (const action of ['level', 'screws_tilt', 'bed_mesh'] as const) {
    const binding = control.bindings[action];
    if (binding === null) continue;
    if (action === 'screws_tilt') {
      const bedC = control.spoolBedC;
      const command = binding.command;
      // A run under way keeps the dialog within reach, though the printer takes nothing else.
      const running = control.screwsTilt?.run != null;
      rows.push(
        <ActionRow
          key={action}
          name={t({ message: 'Bed screws', context: 'a maintenance action' })}
          line={
            !binding.present
              ? missing(command)
              : bedC === null
                ? t`${command}, at a bed temperature you enter`
                : t`${command} after heating the bed to ${degrees(bedC)} °C`
          }
          button={t`Measure…`}
          refusal={running ? null : refusal(action)}
          isDisabled={(!running && control.actions.screws_tilt !== null) || !binding.present}
          onPress={() => setScrewsOpen(true)}
        />,
      );
      continue;
    }
    rows.push(
      <ActionRow
        key={action}
        name={
          action === 'level'
            ? t({ message: 'Level the gantry', context: 'a maintenance action' })
            : t({ message: 'Bed mesh', context: 'a maintenance action' })
        }
        line={done(action, binding.present ? binding.command : missing(binding.command))}
        button={action === 'level' ? t`Level` : t`Measure`}
        refusal={refusal(action)}
        isDisabled={control.actions[action] !== null || !binding.present}
        isPending={request.pending === action}
        onPress={() => run(action)}
        error={request.errors[action]}
      />,
    );
  }
  rows.push(
    <ActionRow
      key="save_config"
      name={t`Save to config`}
      line={saveLine}
      button={t`Save…`}
      refusal={refusal('save_config')}
      isDisabled={control.actions.save_config !== null}
      onPress={() => setSaving(true)}
    />,
  );

  return (
    <Section title={t`Maintenance`} className={BLOCK}>
      <ul className="m-0 flex list-none flex-col p-0">{rows}</ul>
      <FilamentDialog printer={printer} action={filament} onClose={() => setFilament(null)} />
      <ScrewsDialog
        printer={printer}
        isOpen={screwsOpen}
        onClose={() => setScrewsOpen(false)}
        kiosk={kiosk}
      />
      <ColdPullDialog
        printer={printer}
        isOpen={coldPull}
        onClose={() => setColdPull(false)}
        hotC={control.coldPull.hotC}
        coldC={control.coldPull.coldC}
      />
      <ConfirmDialog
        title={t`Save to the config of ${name}?`}
        isOpen={saving}
        onClose={() => setSaving(false)}
        confirmLabel={t`Save and restart`}
        tone="brass"
        onConfirm={async () => {
          const { response, error } = await api.POST('/api/printers/{id}/save-config', {
            params: { path: { id: printer.id } },
          });
          return response.ok
            ? null
            : (controlErrorText(error) ?? t`The server did not answer. Try again in a moment.`);
        }}
      >
        <span className="flex flex-col gap-3">
          <span>
            <Trans>This is saved:</Trans>
          </span>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
            {offset !== 0 && (
              <li>
                {probe
                  ? t`Z offset ${offsetText} mm, added to the probe offset`
                  : t`Z offset ${offsetText} mm, added to the endstop position`}
                <span className="mono block text-meta">
                  {probe ? 'Z_OFFSET_APPLY_PROBE' : 'Z_OFFSET_APPLY_ENDSTOP'}
                </span>
              </li>
            )}
            {sections.length > 0 && (
              <li>
                <Trans>Changes Klipper holds:</Trans>
                {sections.map((section) => (
                  <span key={section} className="mono block text-meta">
                    {section}
                  </span>
                ))}
              </li>
            )}
          </ul>
          <span>
            <Trans>Klipper on {name} restarts, which takes up to a minute.</Trans>
          </span>
        </span>
      </ConfirmDialog>
    </Section>
  );
}

/** The macros of the allow-list (printer control spec 7). */
function MacrosBlock({
  printer,
  control,
  request,
  canManage,
}: BlockProps & { canManage: boolean }) {
  const { t } = useLingui();
  const { time } = useDates();
  const clock = useClock();
  const api = useApi();
  const refusal = useRefusal(control);
  const macros = useQuery(macrosQuery(api, printer.id));
  const [doneAt, setDoneAt] = useState<Record<string, Date>>({});
  const refused = refusal('macro');
  return (
    <Section
      title={t`Macros`}
      className={BLOCK}
      aside={
        canManage && (
          <Link
            to="/printers/$printerId/settings"
            params={{ printerId: printer.id }}
            search={{ from: 'printer' }}
            className="inline-flex min-h-11 items-center text-muted no-underline hover:text-text"
          >
            <Trans>Which macros are allowed</Trans>
          </Link>
        )
      }
    >
      {macros.isPending ? (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading the macros…</Trans>
        </p>
      ) : macros.isError ? (
        <p role="alert" className="m-0 text-muted">
          <Trans>Could not load the macros.</Trans>
        </p>
      ) : macros.data.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No macros are allowed on this printer yet.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {macros.data.map((macro) => {
            const key = `macro:${macro.name}`;
            const at = doneAt[macro.name];
            return (
              <ActionRow
                key={macro.name}
                name={macro.name}
                mono
                line={
                  at !== undefined ? (
                    <StatusMark
                      icon={CheckmarkOutline}
                      tone="text-done"
                      label={t`Done at ${time(at)}`}
                      truncate={false}
                    />
                  ) : (
                    (macro.description ?? '')
                  )
                }
                button={t`Run`}
                refusal={macro.present ? refused : t`Not on the printer`}
                isDisabled={control.actions.macro !== null}
                isPending={request.pending === key}
                onPress={() =>
                  void request
                    .send(key, (client) =>
                      client.POST('/api/printers/{id}/macros/{name}', {
                        params: { path: { id: printer.id, name: macro.name } },
                      }),
                    )
                    .then((ok) => {
                      if (ok) setDoneAt((current) => ({ ...current, [macro.name]: clock.now() }));
                    })
                }
                error={request.errors[key]}
              />
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** Links that jump to the blocks of the tab, on a phone only (printer control spec 12.9). */
function JumpLinks({ blocks }: { blocks: ReadonlyArray<readonly [string, string]> }) {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Parts of the tab`} className="-mt-2 flex flex-wrap gap-x-1 desk:hidden">
      {blocks.map(([id, label]) => (
        <a
          key={id}
          href={`#${id}`}
          onClick={(event) => {
            event.preventDefault();
            document.getElementById(id)?.scrollIntoView();
          }}
          className="inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-brass-hi no-underline"
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

export interface ControlTabProps {
  printer: PrinterView;
  /** Leaves the macros out, as on a kiosk (printer control spec 10.4, 12.10). */
  withMacros?: boolean;
  /** On a kiosk: dialogs with large buttons and a smaller bed picture (bed screws 7.5). */
  kiosk?: boolean;
}

/**
 * The Control tab of a printer (printer control spec 12.3): heat and fans, movement, maintenance and
 * macros, in two columns on a computer and stacked on a phone. Each block shows only for the people
 * who may use it; what the printer refuses now stays greyed with its reason.
 */
export function ControlTab({ printer, withMacros = true, kiosk = false }: ControlTabProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const may = (permission: Parameters<typeof can>[1]) => me != null && can(me, permission);
  const canControl = may('printers.control');
  const canMotors = canControl || may('printers.operate');
  const canMaintain = may('printers.maintain');
  const canMacros = withMacros && may('printers.macros');
  const canManage = may('printers.manage');
  const control = useQuery(controlQuery(api, printer.id));
  const request = useControlRequest(printer.id);
  const printerRefusalText = usePrinterRefusalText();

  if (control.isPending) {
    return (
      <p role="status" className="m-0 text-muted">
        <Trans>Loading what the printer takes…</Trans>
      </p>
    );
  }
  if (control.isError) {
    return (
      <p role="alert" className="m-0 text-muted">
        <Trans>Could not load what the printer takes.</Trans>
      </p>
    );
  }
  const data = control.data;
  const whole = data.actions.set_heater ?? null;
  // A screw measurement holds the printer for minutes, so the tab says that rather than a start.
  const wholeText =
    (whole === 'start_in_progress' || whole === 'action_in_progress') &&
    data.screwsTilt?.run != null
      ? t`The printer is measuring its bed screws. The controls wait until it is done.`
      : whole !== null && PRINTER_REFUSALS.has(whole)
        ? printerRefusalText(whole)
        : null;
  const state = printer.snapshot.job.state;
  const idle = state !== 'printing' && state !== 'paused';
  const name = printer.name;
  const props = { printer, control: data, request, kiosk };

  const showMove = canControl || canMotors;
  const blocks: Array<readonly [string, string]> = [];
  if (canControl) blocks.push(['control-heat', t`Heat`]);
  if (showMove) blocks.push(['control-move', t`Movement`]);
  if (canMaintain) blocks.push(['control-care', t`Maintenance`]);
  if (canMacros) blocks.push(['control-macros', t`Macros`]);

  if (blocks.length === 0) {
    return (
      <p className="m-0 text-muted">
        <Trans>You may not control printers. Ask an administrator for the permission.</Trans>
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {wholeText !== null && <Alert tone="warning">{wholeText}</Alert>}
      {whole === 'action_in_progress' && (
        <div>
          <InterruptingRestart printer={printer} />
        </div>
      )}
      {wholeText === null && printer.mode === 'auto' && idle && (
        <Alert tone="info">
          <Trans>
            {name} is in auto. The first action here switches it to manual: the scheduler gives it
            no print until you return it to Auto.
          </Trans>
        </Alert>
      )}
      {blocks.length > 1 && <JumpLinks blocks={blocks} />}
      <div className="flex flex-col gap-6 desk:grid desk:grid-cols-2 desk:items-start desk:gap-x-8">
        <div className="contents desk:flex desk:min-w-0 desk:flex-col desk:gap-6">
          {canControl && (
            <div id="control-heat" className="order-1 desk:order-none">
              <HeatBlock {...props} />
            </div>
          )}
          {canMaintain && (
            <div id="control-care" className="order-3 desk:order-none">
              <MaintenanceBlock {...props} />
            </div>
          )}
        </div>
        <div className="contents desk:flex desk:min-w-0 desk:flex-col desk:gap-6">
          {showMove && (
            <div id="control-move" className="order-2 desk:order-none">
              <MoveBlock {...props} canControl={canControl} canMotors={canMotors} />
            </div>
          )}
          {canMacros && (
            <div id="control-macros" className="order-4 desk:order-none">
              <MacrosBlock {...props} canManage={canManage} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
