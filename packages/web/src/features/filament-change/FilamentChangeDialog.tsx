import {
  type CarbonIconType,
  CheckmarkOutline,
  InProgress,
  TouchInteraction,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { StepStrip } from '../../ui/StepStrip.tsx';
import { toolHeater } from '../control/FilamentDialog.tsx';
import { useControlRequest } from '../control/queries.ts';
import { ManualFilamentForm } from '../printer/SpoolCard.tsx';
import { printerOnTool } from '../printer/untracked.ts';
import { namedColoursQuery, type SpoolRow } from '../production/queries.ts';
import { externalServicesQuery } from '../settings/externalServicesQuery.ts';
import type { GramsLeft } from '../spools/SpoolGrams.tsx';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import { type LabelSpool, labelSpoolOfRow } from '../spools/spoolLabel.ts';
import { ChangeSpoolList, type SpoolOrder } from './ChangeSpoolList.tsx';
import {
  type FilamentChange,
  type FilamentSuggestion,
  filamentSuggestionQuery,
  labelSpoolOfChange,
  printerWorks,
} from './queries.ts';
import { SensorLine } from './SensorLine.tsx';

type Press = 'pulled' | 'unload' | 'load' | 'clean' | 'feed' | 'retry';

export interface FilamentChangeDialogProps {
  printer: PrinterView;
  onClose: () => void;
}

/**
 * Leads a person through changing the filament (filament change design, "The steps"). The server
 * keeps the step, so closing the dialog leaves the change where it is, and another device may carry
 * on. It closes by itself once the change ends, from here or elsewhere.
 */
export function FilamentChangeDialog({ printer, onClose }: FilamentChangeDialogProps) {
  const { t } = useLingui();
  const change = printer.filamentChange ?? null;
  const name = printer.name;
  const begun = useRef(change !== null);
  useEffect(() => {
    if (change !== null) begun.current = true;
    else if (begun.current) onClose();
  }, [change, onClose]);
  const steps = [
    t({ message: 'Spool', context: 'step of a filament change' }),
    t({ message: 'Pull out', context: 'step of a filament change' }),
    t({ message: 'Put in', context: 'step of a filament change' }),
    t({ message: 'Check', context: 'step of a filament change' }),
  ];
  return (
    <Modal
      title={t`Filament change on ${name}`}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <StepStrip steps={steps} current={change === null ? 0 : STAGE[change.step]} />
      {change === null ? (
        <StartStep printer={printer} />
      ) : (
        <ChangeStep printer={printer} change={change} />
      )}
    </Modal>
  );
}

/** Which of the four named steps each server step belongs to, from 0. */
const STAGE: Record<FilamentChange['step'], number> = {
  unload: 1,
  pull: 1,
  insert: 2,
  load: 2,
  look: 3,
  feed: 3,
  done: 3,
};

function useWithoutSpoolman(): boolean {
  return useQuery(externalServicesQuery(useApi())).data?.spoolman.status === 'unconfigured';
}

/** What goes in, and at which temperature: the one step before the printer does anything. */
function StartStep({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const byHand = useWithoutSpoolman();
  const { send, pending, errors } = useControlRequest(printer.id);
  const [asked, setAsked] = useState<number | null>(null);
  const [chosen, setChosen] = useState<SpoolRow | null>(null);
  const [typedC, setTypedC] = useState<number | null>(null);
  const [listing, setListing] = useState<boolean | null>(null);
  const [begun, setBegun] = useState(false);
  const suggestion = useQuery(filamentSuggestionQuery(api, printer.id, asked));
  const data = suggestion.data;
  if (data === undefined) {
    return (
      <p role={suggestion.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {suggestion.isError ? (
          <Trans>Could not load which filament the printer needs.</Trans>
        ) : (
          <Trans>Looking up which filament the printer needs…</Trans>
        )}
      </p>
    );
  }
  const { tool, tools } = data;
  const held = printerOnTool(printer, tool).spool;
  const spool = chosen ?? data.spool;
  const tempC = typedC ?? data.tempC;
  const order = orderOf(data, held?.filamentId ?? null);
  // With nothing to suggest the list is the step; "Back" still leads to the rest of it.
  if (!byHand && (listing ?? spool === null)) {
    return (
      <>
        {listing === null && (
          <p className="m-0 text-muted">
            {data.reason === null ? (
              <Trans>Choose the spool you put in.</Trans>
            ) : (
              <Trans>No free spool of the filament needed. Choose what you put in.</Trans>
            )}
          </p>
        )}
        <ChangeSpoolList
          printerId={printer.id}
          order={order}
          spoolId={spool?.id ?? null}
          confirmLabel={t`Take this spool`}
          onChoose={(row) => {
            setChosen(row);
            setListing(false);
          }}
          aside={
            <Button size="lg" onPress={() => setListing(false)}>
              <Trans>Back</Trans>
            </Button>
          }
        />
      </>
    );
  }

  function begin(put: SpoolRow | null) {
    if (tempC === null) return;
    void send('begin', (client) =>
      client.POST('/api/printers/{id}/filament-change', {
        params: { path: { id: printer.id } },
        body: { tool, tempC, spool: put === null ? null : choiceOf(put, printer.id) },
      }),
    ).then((ok) => setBegun(ok));
  }

  const busy = begun || pending !== null;
  return (
    <>
      {tools.length > 1 && (
        <InGroupContext.Provider value={true}>
          <SegmentedControl
            label={t`Tool`}
            value={String(tool)}
            onChange={(value) => {
              setAsked(Number(value));
              setChosen(null);
              setTypedC(null);
              setListing(null);
            }}
            options={tools.map((one) => ({ id: String(one), label: `T${one}` }))}
          />
        </InGroupContext.Provider>
      )}
      <Spool title={t`On the printer now`} spool={held} left={held} printerId={printer.id}>
        {held === null && (
          <span className="text-muted">
            <Trans>The farm does not know what is loaded.</Trans>
          </span>
        )}
        <SensorLine printer={printer} tool={tool} />
      </Spool>
      {byHand ? (
        <p className="m-0 max-w-prose border-rule border-t pt-4 text-muted">
          <Trans>This farm has no Spoolman, so you say what you put in at the end.</Trans>
        </p>
      ) : (
        <div className="flex flex-col items-start gap-3 border-rule border-t pt-4">
          <Spool
            title={t`Put in`}
            spool={spool === null ? null : labelSpoolOfRow(spool)}
            left={spool}
            printerId={printer.id}
          >
            {spool === null ? (
              <span className="text-muted">
                <Trans>No spool chosen yet.</Trans>
              </span>
            ) : (
              chosen === null && <Reason suggestion={data} />
            )}
          </Spool>
          <Button onPress={() => setListing(true)}>
            {spool === null ? <Trans>Choose a spool</Trans> : <Trans>Another spool</Trans>}
          </Button>
        </div>
      )}
      <div className="border-rule border-t pt-4">
        <NumberField
          label={t`Nozzle temperature, °C`}
          labelSize="small"
          minValue={150}
          maxValue={350}
          step={5}
          incrementLabel={t`Warmer`}
          decrementLabel={t`Cooler`}
          value={tempC}
          onChange={setTypedC}
          placeholder={t`Type it`}
          {...(data.tempC === null
            ? {
                description: t`The farm has no print to take it from. Enter the temperature the filament needs.`,
              }
            : {})}
        />
      </div>
      {errors.begin !== undefined && <Alert tone="error">{errors.begin}</Alert>}
      <div className="flex flex-col gap-2">
        <Button
          variant="brass"
          size="lg"
          isPending={busy}
          isDisabled={tempC === null || (spool === null && !byHand)}
          onPress={() => begin(spool)}
        >
          <Trans context="a filament change">Start</Trans>
        </Button>
        {!byHand && (
          <Button
            variant="quiet"
            size="lg"
            isDisabled={tempC === null || busy}
            onPress={() => begin(null)}
          >
            <Trans>Decide later</Trans>
          </Button>
        )}
      </div>
    </>
  );
}

function orderOf(
  suggestion: FilamentSuggestion | undefined,
  filamentId: string | null,
): SpoolOrder {
  return {
    reason: suggestion?.reason ?? null,
    profileId: suggestion?.profileId ?? null,
    filamentId,
  };
}

/** The body of a spool choice: a spool on another printer comes off it. */
function choiceOf(row: SpoolRow, printerId: string) {
  return row.printer === null || row.printer.id === printerId
    ? { spoolId: row.id }
    : { spoolId: row.id, takeFromPrinterId: row.printer.id };
}

/** Why the farm suggests this spool. */
function Reason({ suggestion }: { suggestion: FilamentSuggestion }) {
  const { reason, plate } = suggestion;
  if (reason === null) return null;
  const plateName = plate?.name ?? '';
  return (
    <span className="text-muted">
      {reason === 'next_slot' ? (
        <Trans>The paused print goes on with it.</Trans>
      ) : reason === 'next_plate' ? (
        <Trans>The next plate needs it: {plateName}.</Trans>
      ) : (
        <Trans>The same filament as now.</Trans>
      )}
    </span>
  );
}

/** A spool under a small title, with whatever is said about it. */
function Spool({
  title,
  spool,
  left = null,
  printerId,
  children,
}: {
  title?: string;
  spool: LabelSpool | null;
  left?: GramsLeft | null;
  printerId?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {title !== undefined && <span className="text-meta text-muted">{title}</span>}
      {spool !== null && <SpoolLabel spool={spool} left={left} printerId={printerId} />}
      {children}
    </div>
  );
}

/**
 * What the step is about, read from a metre away: a hand and a large brass line when the person has
 * to act, blue when the printer works and there is nothing to do but wait.
 */
function Headline({ who, title }: { who: 'person' | 'printer' | 'done'; title: string }) {
  const { t } = useLingui();
  const looks: Record<typeof who, { icon: CarbonIconType; label: string; tone: string }> = {
    person: { icon: TouchInteraction, label: t`Your move`, tone: 'text-brass-hi' },
    printer: { icon: InProgress, label: t`The printer is working`, tone: 'text-busy' },
    done: { icon: CheckmarkOutline, label: t`Done`, tone: 'text-done' },
  };
  const { icon: Icon, label, tone } = looks[who];
  return (
    <div role="status" className="flex flex-col gap-1.5">
      <span className={`inline-flex items-center gap-2 font-medium text-label ${tone}`}>
        <Icon size={24} aria-hidden="true" className="shrink-0" />
        {label}
      </span>
      <span
        className={`font-semibold ${who === 'person' ? 'text-brass-hi text-title' : 'text-heading'}`}
      >
        {title}
      </span>
    </div>
  );
}

/** Why the printer's last work failed, in words; the printer's own answer as it gave it. */
function useFailureText(): (failure: string) => string {
  const { t } = useLingui();
  return (failure) => {
    if (failure === 'interrupted') {
      return t`The server restarted meanwhile, so it is not known whether this was finished.`;
    }
    const known = errorMessage({ code: failure });
    return known ?? t`The printer answered: ${failure}`;
  };
}

/** A change under way, at the step the server keeps. */
function ChangeStep({ printer, change }: { printer: PrinterView; change: FilamentChange }) {
  const [stopping, setStopping] = useState(false);
  const request = useControlRequest(printer.id);
  const { step } = change;
  const { errors } = request;

  function press(what: Press) {
    void request.send(step, (client) =>
      client.POST('/api/printers/{id}/filament-change/press', {
        params: { path: { id: printer.id } },
        body: { press: what, step },
      }),
    );
  }

  if (stopping && change.stopping !== true) {
    return (
      <StopQuestion
        printer={printer}
        change={change}
        request={request}
        onBack={() => setStopping(false)}
      />
    );
  }
  if (step === 'done') {
    return (
      <DoneStep
        printer={printer}
        change={change}
        request={request}
        onStop={() => setStopping(true)}
      />
    );
  }
  const refused = errors[step];
  return (
    <>
      {printerWorks(change) ? (
        <Working printer={printer} change={change} />
      ) : (
        <Acting
          printer={printer}
          change={change}
          press={press}
          isPending={request.pending !== null}
        />
      )}
      {refused !== undefined && <Alert tone="error">{refused}</Alert>}
      {change.stopping !== true && <StopButton onPress={() => setStopping(true)} />}
    </>
  );
}

function StopButton({ onPress }: { onPress: () => void }) {
  return (
    <Button variant="quiet" size="lg" onPress={onPress}>
      <Trans>Stop the change</Trans>
    </Button>
  );
}

/** The printer heats, unloads or loads: how far it is and what comes after. */
function Working({ printer, change }: { printer: PrinterView; change: FilamentChange }) {
  const { t, i18n } = useLingui();
  const { step, tempC, spool } = change;
  const nowC =
    printer.snapshot.heaters.find((one) => one.id === toolHeater(change.tool))?.temperature ?? 0;
  const degrees = (value: number) => i18n.number(value, { maximumFractionDigits: 0 });
  // Heaters settle a degree or two under their target.
  const heating = nowC < tempC - 3;
  return (
    <>
      <Headline
        who="printer"
        title={
          heating
            ? t`Heating the nozzle: ${degrees(nowC)} of ${degrees(tempC)} °C`
            : step === 'unload'
              ? t`Unloading the old filament`
              : step === 'load'
                ? t`Loading the new filament`
                : t`Feeding more filament`
        }
      />
      <SensorLine printer={printer} tool={change.tool} />
      {heating && <ProgressBar value={nowC / tempC} label={t`Heating`} size="medium" />}
      <p className="m-0 max-w-prose text-muted">
        {change.stopping === true ? (
          <Trans>The change stops once the printer has finished this.</Trans>
        ) : step === 'unload' ? (
          <Trans>Do not pull yet: the printer says when.</Trans>
        ) : step === 'load' ? (
          <Trans>Then look at the nozzle: the new filament comes out of it.</Trans>
        ) : (
          <Trans>Watch the nozzle for the old colour.</Trans>
        )}
      </p>
      {step === 'unload' && spool !== null && change.stopping !== true && (
        <Spool title={t`Meanwhile, get this spool`} spool={labelSpoolOfChange(spool)} />
      )}
    </>
  );
}

interface Choice {
  press: Press;
  label: string;
}

/** The person has to act: what to do, on which spool, and the buttons that say it is done. */
function Acting({
  printer,
  change,
  press,
  isPending,
}: {
  printer: PrinterView;
  change: FilamentChange;
  press: (what: Press) => void;
  isPending: boolean;
}) {
  const { t, i18n } = useLingui();
  const failureText = useFailureText();
  const { step, failure, spool, attempt } = change;
  const temp = i18n.number(change.tempC, { maximumFractionDigits: 0 });
  const old = printerOnTool(printer, change.tool).spool;
  const again = attempt > 1;
  const incoming = spool === null ? null : labelSpoolOfChange(spool);

  const content: { title: string; spool: LabelSpool | null; text: ReactNode; choices: Choice[] } =
    step === 'unload'
      ? {
          title: t`The filament did not unload`,
          spool: null,
          text: <Trans>Look at the printer, then try again or go on if the filament is out.</Trans>,
          choices: [
            { press: 'unload', label: t`Unload again` },
            { press: 'pulled', label: t`It is out` },
          ],
        }
      : step === 'pull'
        ? {
            title: t`Pull the old filament out`,
            spool: old,
            text: <Trans>If it is stuck, unload it once more rather than pull hard.</Trans>,
            choices: [
              { press: 'pulled', label: t`It is out` },
              { press: 'unload', label: t`Unload again` },
            ],
          }
        : step === 'insert'
          ? {
              title: again ? t`Put the filament in again` : t`Put the new filament in`,
              spool: incoming,
              text: again ? (
                <Trans>
                  Free the filament, cut its tip at an angle and push it in until it stops. If the
                  gears hold it, unload it first.
                </Trans>
              ) : (
                <Trans>Push it in until it stops. The printer pulls it in after you press.</Trans>
              ),
              choices: [
                { press: 'load', label: t`It is in, load it` },
                ...(again ? [{ press: 'unload' as const, label: t`Unload first` }] : []),
              ],
            }
          : step === 'load'
            ? {
                title: t`The filament did not load`,
                spool: null,
                text: (
                  <Trans>Look at the printer, then load again or put the filament in anew.</Trans>
                ),
                choices: [
                  { press: 'load', label: t`Load again` },
                  { press: 'retry', label: t`Put it in anew` },
                ],
              }
            : {
                title: t`Does it run clean?`,
                spool: null,
                text: (
                  <Trans>
                    Look at the nozzle. If the old colour still shows, feed more. If nothing came
                    out, the filament caught on the way.
                  </Trans>
                ),
                choices: [
                  { press: 'clean', label: t`Yes, clean` },
                  { press: 'feed', label: t`Feed more` },
                  { press: 'retry', label: t`It did not load, try again` },
                ],
              };

  return (
    <>
      <Headline who="person" title={content.title} />
      <SensorLine printer={printer} tool={change.tool} />
      {failure !== null && <Alert tone="error">{failureText(failure)}</Alert>}
      {content.spool !== null && <Spool spool={content.spool} />}
      <p className="m-0 max-w-prose">{content.text}</p>
      <p className="m-0 text-meta text-muted">
        {change.heatOff ? (
          <Trans>
            Nobody acted for 15 minutes, so the nozzle is off. The printer heats it again when it
            needs to.
          </Trans>
        ) : (
          <Trans>The nozzle is hot, up to {temp} °C.</Trans>
        )}
      </p>
      <div className="flex flex-col gap-2">
        {content.choices.map((choice, index) => (
          <Button
            key={choice.press}
            size="lg"
            variant={index === 0 ? 'brass' : 'plain'}
            isDisabled={isPending}
            onPress={() => press(choice.press)}
          >
            {choice.label}
          </Button>
        ))}
      </div>
    </>
  );
}

type Request = ReturnType<typeof useControlRequest>;

/** Asks once before a change stops, with what the stop leaves behind. */
function StopQuestion({
  printer,
  change,
  request: { send, pending, errors },
  onBack,
}: {
  printer: PrinterView;
  change: FilamentChange;
  request: Request;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const outAlready = STAGE[change.step] >= 2 && !change.recorded;
  return (
    <>
      <Headline who="person" title={t`Stop the filament change?`} />
      <p className="m-0 max-w-prose">
        {change.inPause ? (
          <Trans>The nozzle goes back to the heat of the print, and the print stays paused.</Trans>
        ) : outAlready ? (
          <Trans>
            The nozzle goes off and the printer is marked as empty: no print starts on it until you
            say what is loaded.
          </Trans>
        ) : (
          <Trans>The nozzle goes off.</Trans>
        )}{' '}
        {printerWorks(change) && <Trans>The printer finishes what it does first.</Trans>}
      </p>
      {errors.stop !== undefined && <Alert tone="error">{errors.stop}</Alert>}
      <div className="flex flex-col gap-2">
        <Button size="lg" onPress={onBack}>
          <Trans>Go on with the change</Trans>
        </Button>
        <Button
          size="lg"
          variant="danger"
          isPending={pending === 'stop'}
          onPress={() =>
            void send('stop', (client) =>
              client.DELETE('/api/printers/{id}/filament-change', {
                params: { path: { id: printer.id } },
              }),
            ).then((ok) => {
              if (ok) onBack();
            })
          }
        >
          <Trans>Stop the change</Trans>
        </Button>
      </div>
    </>
  );
}

/** The filament runs clean: which spool the farm wrote down, or the question which one it is. */
function DoneStep({
  printer,
  change,
  request,
  onStop,
}: {
  printer: PrinterView;
  change: FilamentChange;
  request: Request;
  onStop: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const byHand = useWithoutSpoolman();
  const failureText = useFailureText();
  const { send, pending, errors } = request;
  const [listing, setListing] = useState(false);
  const { recorded, failure, spool, tool } = change;
  const asks = !recorded || listing;
  const suggestion = useQuery({
    ...filamentSuggestionQuery(api, printer.id, tool),
    enabled: asks && !byHand,
  });
  const named = useQuery({ ...namedColoursQuery(api), enabled: asks && byHand }).data ?? [];
  const held = printerOnTool(printer, tool).spool;
  const path = { params: { path: { id: printer.id } } };

  if (!asks) {
    return (
      <>
        <Headline who="done" title={t`The farm knows the new filament`} />
        <Spool spool={held} left={held} printerId={printer.id} />
        <p className="m-0 text-muted">
          {change.inPause ? (
            <Trans>The nozzle is back at the heat of the print.</Trans>
          ) : change.heatOff ? (
            <Trans>The nozzle is off.</Trans>
          ) : (
            <Trans>The nozzle did not go off. Switch it off under Heat.</Trans>
          )}
        </p>
        <Button className="self-start" onPress={() => setListing(true)}>
          {byHand ? <Trans>Correct it</Trans> : <Trans>Another spool was put in</Trans>}
        </Button>
        <Finish printer={printer} change={change} request={request} />
      </>
    );
  }
  // The farm writes the chosen spool down right after "Yes, clean"; there is nothing to ask yet.
  if (!recorded && spool !== null && failure === null) {
    return (
      <>
        <Spool spool={labelSpoolOfChange(spool)} />
        <p role="status" className="m-0 text-muted">
          <Trans>Writing the spool down…</Trans>
        </p>
      </>
    );
  }
  const back = recorded ? (
    <Button size="lg" onPress={() => setListing(false)}>
      <Trans>Back</Trans>
    </Button>
  ) : undefined;
  return (
    <>
      <Headline who="person" title={t`What did you put in?`} />
      {failure !== null && <Alert tone="error">{failureText(failure)}</Alert>}
      {byHand ? (
        <>
          <ManualFilamentForm
            printer={printerOnTool(printer, tool)}
            named={named}
            onSave={async (filament) => {
              const { response, error } = await api
                .PUT('/api/printers/{id}/filament-change/spool', {
                  ...path,
                  body: { manual: filament },
                })
                .catch(() => ({ response: null, error: null }));
              return response?.ok === true
                ? null
                : (errorMessage(error) ?? t`Could not reach the server. Try again in a moment.`);
            }}
            onDone={() => setListing(false)}
          />
          {back}
        </>
      ) : suggestion.isPending ? (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading the spools…</Trans>
        </p>
      ) : (
        <ChangeSpoolList
          printerId={printer.id}
          order={orderOf(suggestion.data, null)}
          spoolId={spool?.id ?? null}
          confirmLabel={t`Write this spool down`}
          isPending={pending === 'spool'}
          onChoose={(row) =>
            void send('spool', (client) =>
              client.PUT('/api/printers/{id}/filament-change/spool', {
                ...path,
                body: choiceOf(row, printer.id),
              }),
            ).then((ok) => {
              if (ok) setListing(false);
            })
          }
          aside={back}
        />
      )}
      {errors.spool !== undefined && <Alert tone="error">{errors.spool}</Alert>}
      {!recorded && <StopButton onPress={onStop} />}
    </>
  );
}

/** What comes next: the paused print goes on, or the printer returns to auto. */
function Finish({
  printer,
  change,
  request: { send, pending, errors },
}: {
  printer: PrinterView;
  change: FilamentChange;
  request: Request;
}) {
  const me = useMe().data;
  const mayResume = me != null && can(me, 'prints.pause');
  const mayAuto = me != null && can(me, 'printers.operate');
  const path = { params: { path: { id: printer.id } } };
  const finish = (backToAuto: boolean) =>
    void send(backToAuto ? 'auto' : 'finish', (client) =>
      client.POST('/api/printers/{id}/filament-change/finish', { ...path, body: { backToAuto } }),
    );
  const error = errors.resume ?? errors.auto ?? errors.finish;
  const resumes = change.inPause && mayResume;
  const toAuto = !change.inPause && change.fromAuto && printer.mode === 'manual' && mayAuto;
  return (
    <>
      {error !== undefined && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col gap-2">
        {/* A print that resumes ends the change by itself, so a refused resume leaves it here. */}
        {resumes && (
          <Button
            variant="go"
            size="lg"
            isPending={pending === 'resume'}
            isDisabled={pending !== null}
            onPress={() =>
              void send('resume', (client) => client.POST('/api/printers/{id}/resume', path))
            }
          >
            <Trans>Resume the print</Trans>
          </Button>
        )}
        {toAuto && (
          <Button
            variant="brass"
            size="lg"
            isPending={pending === 'auto'}
            isDisabled={pending !== null}
            onPress={() => finish(true)}
          >
            <Trans>Done, back to auto</Trans>
          </Button>
        )}
        <Button
          variant={resumes || toAuto ? 'plain' : 'brass'}
          size="lg"
          isPending={pending === 'finish'}
          isDisabled={pending !== null}
          onPress={() => finish(false)}
        >
          {resumes ? (
            <Trans context="resume the print">Not yet</Trans>
          ) : toAuto ? (
            <Trans>Leave in manual</Trans>
          ) : (
            <Trans context="finish the steps">Done</Trans>
          )}
        </Button>
      </div>
    </>
  );
}
