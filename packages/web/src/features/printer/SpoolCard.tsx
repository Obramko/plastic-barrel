import { Add, Close, Edit, Renew, Unlink } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, lazy, Suspense, useState } from 'react';
import { Meter } from 'react-aria-components';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { useSettings } from '../../app/settings.ts';
import { type RunoutAdvice, visitForecastQuery } from '../../app/visits.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ComboBox } from '../../ui/ComboBox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { useTimeText } from '../farm/time.ts';
import { Chip, hexOf } from '../production/bits.tsx';
import {
  type NamedColour,
  namedColoursQuery,
  type SpoolmanFilament,
  spoolmanFilamentsQuery,
} from '../production/queries.ts';
import { externalServicesQuery } from '../settings/externalServicesQuery.ts';
import { SpoolPicker } from '../spools/SpoolPicker.tsx';
import { filamentOf, useSpoolTitle } from '../spools/spoolTitle.ts';
import { Panel } from './panels.tsx';
import { SpoolQuestionButtons } from './SpoolQuestion.tsx';
import { type UnlinkCard, UnlinkDialog } from './UnlinkDialog.tsx';
import { UnlinkedPanel } from './UnlinkedPanel.tsx';

/** The colour chooser loads with the form that enters a filament by hand, the one place it shows. */
const FarmColourChooser = lazy(() =>
  import('../production/FarmColourChooser.tsx').then((module) => ({
    default: module.FarmColourChooser,
  })),
);

/** Holds the chooser's place while it loads, so the colour row keeps its shape. */
const CHOOSER_LOADING = <span aria-hidden="true" className="field inline-flex size-11 shrink-0" />;

type Spool = NonNullable<PrinterView['spool']>;
type ColourKind = SpoolmanFilament['multiColourKind'];

/**
 * Below this share of a full spool, or below LOW_G when a full spool's weight is unknown, the card
 * says the spool is nearly empty. Neither the spec nor the frames set a threshold.
 */
const LOW_SHARE = 0.1;
const LOW_G = 100;
/** The API keeps a hand-entered material and colour to this many characters. */
const MAX_TEXT = 40;
/** Manual colours travel in one text field, in the order they run on the spool. */
const COLOUR_JOIN = ', ';
const MATERIALS = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU'];

export interface SpoolCardProps {
  printer: PrinterView;
  /** Whether the person may change the spool (`printers.operate`); without it the card reads only. */
  canOperate: boolean;
}

/**
 * The filament on a printer (scheduler spec 8, M3 frames `spool-*`): its colour, material, where it
 * comes from, the grams left and the runout advice, with "Spool replaced" and "Change filament".
 * With Spoolman both open the spool picker; a farm without one enters the filament by hand (I18).
 */
export function SpoolCard({ printer, canOperate }: SpoolCardProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const spool = printer.spool;
  const services = useQuery(externalServicesQuery(api));
  const filaments = useQuery({
    ...spoolmanFilamentsQuery(api),
    enabled: spool?.filamentId != null,
  });
  const named = useQuery(namedColoursQuery(api)).data ?? [];
  const advice = useQuery(visitForecastQuery(api)).data?.advice[printer.id];

  // Only a farm that has no Spoolman at all enters filament by hand; while Spoolman is down or
  // refuses the login, the picker says so and nothing offers to type the filament instead.
  const manual = services.data?.spoolman.status === 'unconfigured';
  const ready = services.data !== undefined || services.isError;
  const [picker, setPicker] = useState<'change' | 'replaced' | null>(null);
  const [entering, setEntering] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [unlinking, setUnlinking] = useState<UnlinkCard | null>(null);
  // "Spool replaced?" takes the place of "Spool replaced" while the farm asks (spec 4.5.16).
  const asked = printer.spoolQuestion != null;
  // The farm unlinks only a Spoolman spool, on a farm that has Spoolman (untracked filament 5.7).
  const unlinkable = ready && !manual;
  const untracked = printer.untracked ?? null;
  const empty = printer.empty ?? null;

  const filament = filamentOf(spool, filaments.data?.filaments);

  function change() {
    setResult(null);
    if (manual) setEntering(true);
    else setPicker('change');
  }

  async function replaced() {
    setResult(null);
    if (!manual) {
      setPicker('replaced');
      return;
    }
    // Without Spoolman the farm only needs to hear that a full spool of the same filament is on.
    await send(false);
  }

  /** "Spool replaced" without Spoolman, or "No" to "Spool replaced?" (`kept`, spec 4.5.16). */
  async function send(kept: boolean) {
    setResult(null);
    setReplacing(true);
    const params = { path: { id: printer.id } };
    const answer = await (kept
      ? api.POST('/api/printers/{id}/spool-kept', { params })
      : api.POST('/api/printers/{id}/spool-replaced', { params, body: {} })
    ).catch(() => null);
    setReplacing(false);
    if (answer?.data !== undefined) {
      const view = answer.data;
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, view));
      if (!kept) {
        setResult({ ok: true, text: t`Spool replaced: ${printer.name} has a full spool now.` });
      }
    } else {
      setResult({
        ok: false,
        text:
          (answer === null ? null : errorMessage(answer.error)) ??
          t`Could not reach the server. Try again in a moment.`,
      });
    }
  }

  const source =
    spool === null ? null : spool.id !== null ? t`Spoolman #${spool.id}` : t`Entered by hand`;

  return (
    <Panel title={t`Filament`} aside={source === null ? undefined : <Chip>{source}</Chip>}>
      {untracked !== null || empty !== null ? (
        <>
          <UnlinkedPanel
            printer={printer}
            canOperate={canOperate}
            onChoose={change}
            onList={() => setUnlinking('untracked')}
          />
          {printer.spoolQuestion?.untracked === true && (
            <SameFilament printer={printer} canOperate={canOperate} />
          )}
        </>
      ) : spool === null ? (
        <NoFilament
          name={printer.name}
          manual={manual}
          canOperate={canOperate}
          ready={ready}
          onChoose={change}
          {...(unlinkable ? { onUnlinked: () => setUnlinking('empty') } : {})}
        />
      ) : (
        <>
          <SpoolLine spool={spool} filament={filament} named={named} />
          <Grams spool={spool} />
          {advice !== undefined && <Advice advice={advice} />}
          {asked && (
            <p className="m-0 font-medium">
              <Trans>The print went on after a runout. Spool replaced?</Trans>
            </p>
          )}
          {canOperate && (
            <div className="flex flex-wrap gap-2">
              {/* While the farm asks, "Spool replaced" is the answer "Yes". */}
              <Button
                variant="brass"
                isDisabled={!ready}
                isPending={replacing}
                onPress={() => void replaced()}
              >
                {asked ? (
                  <Trans>Yes</Trans>
                ) : (
                  <>
                    <Renew size={16} aria-hidden="true" />
                    <Trans>Spool replaced</Trans>
                  </>
                )}
              </Button>
              {asked && (
                <Button isDisabled={replacing} onPress={() => void send(true)}>
                  <Trans>No</Trans>
                </Button>
              )}
              <Button isDisabled={!ready} onPress={change}>
                <Edit size={16} aria-hidden="true" />
                <Trans>Change filament</Trans>
              </Button>
              {unlinkable && (
                <Button onPress={() => setUnlinking('empty')}>
                  <Unlink size={16} aria-hidden="true" />
                  <Trans>Unlink the spool</Trans>
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {result !== null &&
        (result.ok ? (
          <p role="status" className="m-0 text-muted">
            {result.text}
          </p>
        ) : (
          <Alert tone="error">{result.text}</Alert>
        ))}
      {canOperate && (
        <>
          <SpoolPicker
            isOpen={picker !== null}
            onClose={() => setPicker(null)}
            printer={{ id: printer.id, name: printer.name }}
            profileId={null}
            mode={picker ?? 'change'}
            {...(spool?.filamentId != null ? { loadedFilamentId: spool.filamentId } : {})}
            onDone={() => {}}
          />
          <UnlinkDialog
            printer={printer}
            isOpen={unlinking !== null}
            onClose={() => setUnlinking(null)}
            card={unlinking ?? 'empty'}
          />
          <Modal
            title={t`Filament on ${printer.name}`}
            isOpen={entering}
            onOpenChange={setEntering}
          >
            <ManualFilamentForm printer={printer} named={named} onDone={() => setEntering(false)} />
          </Modal>
        </>
      )}
    </Panel>
  );
}

function NoFilament({
  name,
  manual,
  canOperate,
  ready,
  onChoose,
  onUnlinked,
}: {
  name: string;
  manual: boolean;
  canOperate: boolean;
  ready: boolean;
  onChoose: () => void;
  /** "Empty or not tracked…", for a spool cleared outside the farm (untracked filament 5.6). */
  onUnlinked?: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="m-0 font-medium">
        <Trans>{name} has no known filament</Trans>
      </p>
      {canOperate && (
        <>
          <p className="m-0 max-w-prose text-muted">
            {manual ? (
              <Trans>
                Enter what is loaded first, then “Spool replaced” will know what a new spool holds.
              </Trans>
            ) : (
              <Trans>
                Pick the spool that is on it first, then “Spool replaced” will know which one to
                look for.
              </Trans>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button isDisabled={!ready} onPress={onChoose}>
              {manual ? <Trans>Enter the filament</Trans> : <Trans>Choose a spool</Trans>}
            </Button>
            {onUnlinked !== undefined && (
              <Button onPress={onUnlinked}>
                <Trans>Empty or not tracked…</Trans>
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * "Same filament loaded?" after a runout on a printer without tracking (untracked filament design
 * 8.5): "Yes" keeps the list; changing the list or choosing a spool answers it too.
 */
function SameFilament({ printer, canOperate }: { printer: PrinterView; canOperate: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 font-medium">
        <Trans>The filament ran out. Same filament loaded?</Trans>
      </p>
      {canOperate && <SpoolQuestionButtons printer={printer} yesOnly />}
    </div>
  );
}

/** The disc, the material with the colour name, and the colours in words for several. */
function SpoolLine({
  spool,
  filament,
  named,
}: {
  spool: Spool;
  filament: SpoolmanFilament | undefined;
  named: NamedColour[];
}) {
  const { t } = useLingui();
  const spoolTitle = useSpoolTitle();
  const several = filament?.multiColourHexes != null && filament.multiColourHexes.length > 1;
  const hexes = several
    ? (filament?.multiColourHexes ?? []).flatMap((hex) => hexOf(hex) ?? [])
    : filament !== undefined
      ? [hexOf(filament.colourHex)].flatMap((hex) => hex ?? [])
      : hexesOf(spool.colour, named);
  const title = spoolTitle(spool, filament);
  let detail: string | null = null;
  if (several) {
    const words = hexes.map((hex) => nameOfHex(hex, named)).join(COLOUR_JOIN);
    detail =
      filament?.multiColourKind === 'coaxial'
        ? t`Coextruded: ${words}`
        : filament?.multiColourKind === 'longitudinal'
          ? t`Longitudinal: ${words}`
          : words;
  }
  return (
    <div className="flex items-center gap-3">
      <SpoolDisc hexes={hexes} kind={several ? (filament?.multiColourKind ?? null) : null} />
      <div className="flex min-w-0 flex-col">
        <span className="font-semibold text-label">{title}</span>
        {detail !== null && <span className="text-meta text-muted">{detail}</span>}
      </div>
    </div>
  );
}

/**
 * A spool seen from the side. Several colours side by side (coextruded) split it into sectors;
 * colours one after another along the filament make rings from the first colour in the centre.
 */
function SpoolDisc({ hexes, kind }: { hexes: readonly string[]; kind: ColourKind }) {
  const last = hexes.length - 1;
  const background =
    hexes.length === 0
      ? 'transparent'
      : hexes.length === 1
        ? (hexes[0] ?? 'transparent')
        : kind === 'longitudinal'
          ? `radial-gradient(circle closest-side, ${hexes
              .map((hex, i) => `${hex} ${Math.round((i / last) * 100)}%`)
              .join(', ')})`
          : `conic-gradient(${hexes
              .map(
                (hex, i) =>
                  `${hex} ${(i / hexes.length) * 100}% ${((i + 1) / hexes.length) * 100}%`,
              )
              .join(', ')})`;
  return (
    <span
      aria-hidden="true"
      data-testid="spool-disc"
      className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-control-edge"
      style={{ background }}
    >
      {hexes.length > 0 && (
        <span className="size-3 rounded-full border border-control-edge bg-ground" />
      )}
    </span>
  );
}

function Grams({ spool }: { spool: Spool }) {
  const { t } = useLingui();
  if (spool.remainingG === null) {
    return (
      <p className="m-0 text-muted">
        <Trans>How much is left is not known. The scheduler assumes there is enough.</Trans>
      </p>
    );
  }
  const left = Math.round(spool.remainingG);
  const full = spool.initialG === null ? null : Math.round(spool.initialG);
  const low = spool.remainingG < (spool.initialG === null ? LOW_G : spool.initialG * LOW_SHARE);
  const share = full === null || full <= 0 ? null : Math.min(1, Math.max(0, left / full));
  return (
    <div className="flex flex-col gap-1.5">
      <p className="m-0 flex flex-wrap items-baseline gap-x-1.5">
        <strong className="mono">{t`${left} g`}</strong>
        {full !== null && <span className="text-muted">{t`of ${full} g`}</span>}
      </p>
      {share !== null && (
        <Meter
          aria-label={t`Left on the spool`}
          value={Math.round(share * 100)}
          className="field h-2 w-full overflow-hidden rounded-full border-0"
        >
          <span
            className={`block h-full rounded-full ${low ? 'bg-check' : 'bg-brass'}`}
            style={{ width: `${Math.round(share * 100)}%` }}
          />
        </Meter>
      )}
      {low && (
        <p className="m-0 text-meta text-text">
          <Trans>Nearly empty: have a new spool ready.</Trans>
        </p>
      )}
      {spool.source === 'spoolman' && (
        <p className="m-0 text-meta text-muted">
          <Trans>Planning uses the low end of the estimate.</Trans>
        </p>
      )}
    </div>
  );
}

/** The runout advice of the visit forecast for this printer (scheduler spec 8.3). */
function Advice({ advice }: { advice: RunoutAdvice }) {
  const { t } = useLingui();
  const now = useNow();
  const time = useTimeText();
  if (advice.advice === 'none') return null;
  const runoutAt = advice.runoutAt === null ? null : new Date(advice.runoutAt);
  const at = runoutAt === null ? null : time.clock(runoutAt, now);
  const idle = time.duration(advice.idleS);
  if (advice.advice === 'change_now') {
    // An estimate the spool outlived: it runs out any moment, and the idle counts from now.
    const past = runoutAt !== null && runoutAt <= now;
    return (
      <Alert tone="warning">
        <strong>{t`Change the spool now.`}</strong>
        {at !== null && (
          <>
            {' '}
            {past
              ? advice.idleS > 0
                ? t`It was due to run out around ${at}; once it does, the printer idles about ${idle}.`
                : t`It was due to run out around ${at}.`
              : advice.idleS > 0
                ? t`It runs out around ${at}; otherwise the printer idles about ${idle}.`
                : t`It runs out around ${at}.`}
          </>
        )}
      </Alert>
    );
  }
  return (
    <Alert tone="info">
      <strong>{t`Leave the spool on.`}</strong>
      {at !== null && (
        <>
          {' '}
          {advice.idleS > 0
            ? t`It runs out around ${at}; the printer waits about ${idle} for the next visit.`
            : t`It runs out around ${at}, while someone is there.`}
        </>
      )}
    </Alert>
  );
}

/** The colours of a hand-entered or unmapped spool, when every one of them is known. */
function hexesOf(colour: string, named: NamedColour[]): string[] {
  const hexes = colour
    .split(',')
    .map((word) => word.trim())
    .filter((word) => word !== '')
    .map((word) =>
      /^#?[0-9a-f]{6}$/i.test(word)
        ? hexOf(word)
        : (named.find((entry) => entry.name.toLowerCase() === word.toLowerCase())?.hex ?? null),
    );
  return hexes.every((hex) => hex !== null) ? (hexes as string[]) : [];
}

function nameOfHex(hex: string, named: NamedColour[]): string {
  return named.find((entry) => entry.hex?.toLowerCase() === hex.toLowerCase())?.name ?? hex;
}

/** What is loaded, typed in for a farm without Spoolman (I18; frames `spool-dialog-manual`). */
export function ManualFilamentForm({
  printer,
  named,
  runId,
  onDone,
}: {
  printer: PrinterView;
  named: NamedColour[];
  /** The run whose next slot this filament is for, when it is not the printer's own (spec 6.1). */
  runId?: string;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const farmFull = useSettings().data?.effective.fullSpoolG;
  const spool = printer.spool;
  const [material, setMaterial] = useState(spool?.material ?? '');
  const [colours, setColours] = useState<string[]>(
    spool?.source === 'manual' ? spool.colour.split(COLOUR_JOIN) : [''],
  );
  const [left, setLeft] = useState<number | null>(
    spool?.remainingG == null ? null : Math.round(spool.remainingG),
  );
  const [full, setFull] = useState<number | null>(
    spool?.initialG == null ? null : Math.round(spool.initialG),
  );
  const [unknown, setUnknown] = useState(spool?.source === 'manual' && spool.remainingG === null);
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = colours.map((colour) => colour.trim()).filter((colour) => colour !== '');
  const joined = typed.join(COLOUR_JOIN);
  const materialError =
    material.trim() === ''
      ? t`Enter the material.`
      : material.trim().length > MAX_TEXT
        ? t`At most ${MAX_TEXT} characters.`
        : null;
  const colourError =
    typed.length === 0
      ? t`Enter a colour.`
      : joined.length > MAX_TEXT
        ? t`The colours together take at most ${MAX_TEXT} characters.`
        : null;
  const leftError =
    !unknown && left === null ? t`Enter how much is left, or tick that you do not know.` : null;
  const colourOptions = named.map((entry) => ({ id: entry.id, label: entry.name }));

  async function save(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (materialError !== null || colourError !== null || leftError !== null) return;
    setPending(true);
    setError(null);
    const filament = {
      material: material.trim(),
      colour: joined,
      remainingG: unknown ? null : left,
      initialG: full,
    };
    if (runId !== undefined) {
      const answer = await api
        .POST('/api/print-runs/{id}/next-spool', {
          params: { path: { id: runId } },
          body: { manual: filament },
        })
        .catch(() => null);
      setPending(false);
      if (answer?.response.ok !== true) {
        setError(
          (answer === null ? null : errorMessage(answer.error)) ??
            t`Could not reach the server. Try again in a moment.`,
        );
        return;
      }
      onDone();
      return;
    }
    const answer = await api
      .PUT('/api/printers/{id}/filament', {
        params: { path: { id: printer.id } },
        body: { filament },
      })
      .catch(() => null);
    setPending(false);
    if (answer?.data === undefined) {
      setError(
        (answer === null ? null : errorMessage(answer.error)) ??
          t`Could not reach the server. Try again in a moment.`,
      );
      return;
    }
    const view = answer.data;
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, view));
    onDone();
  }

  const several = colours.length > 1;
  return (
    <form noValidate onSubmit={(event) => void save(event)} className="flex flex-col gap-4">
      <p className="m-0 max-w-prose text-muted">
        <Trans>This farm has no Spoolman, so tell us what is loaded.</Trans>
      </p>
      <ComboBox
        label={t`Material`}
        value={material}
        onChange={setMaterial}
        options={MATERIALS.map((entry) => ({ id: entry, label: entry }))}
        isRequired
        errorMessage={tried ? materialError : null}
      />
      <div className="flex flex-col gap-2">
        {colours.map((colour, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a colour's place on the spool is its key
          <div key={index} className="flex items-end gap-2">
            <div className="min-w-0 grow">
              <ComboBox
                label={several ? t`Colour ${index + 1}` : t`Colour`}
                value={colour}
                onChange={(next) =>
                  setColours((list) => list.map((entry, i) => (i === index ? next : entry)))
                }
                options={colourOptions}
                isRequired={index === 0}
                errorMessage={
                  tried && index === (typed.length === 0 ? 0 : colours.length - 1)
                    ? colourError
                    : null
                }
              />
            </div>
            <Suspense fallback={CHOOSER_LOADING}>
              <FarmColourChooser
                label={several ? t`Choose colour ${index + 1}` : t`Choose the colour`}
                labelHidden
                value={hexesOf(colour, named)[0] ?? null}
                onChange={(hex, name) =>
                  setColours((list) =>
                    list.map((entry, i) =>
                      i === index ? (hex === null ? '' : (name ?? nameOfHex(hex, named))) : entry,
                    ),
                  )
                }
              />
            </Suspense>
            {several && (
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Remove colour ${index + 1}`}
                onPress={() => setColours((list) => list.filter((_, i) => i !== index))}
              >
                <Close size={16} aria-hidden="true" />
              </Button>
            )}
          </div>
        ))}
        {several && (
          <p className="m-0 text-meta text-muted">
            <Trans>In the order they run on the spool.</Trans>
          </p>
        )}
        <Button
          variant="quiet"
          className="self-start px-0"
          onPress={() => setColours((list) => [...list, ''])}
        >
          <Add size={16} aria-hidden="true" />
          <Trans>Add a colour</Trans>
        </Button>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        {!unknown && (
          <NumberField
            label={t`Left on the spool`}
            value={left}
            onChange={setLeft}
            placeholder={t`grams`}
            minValue={0}
            maxValue={100_000}
            incrementLabel={t`One gram more`}
            decrementLabel={t`One gram less`}
          />
        )}
        <NumberField
          label={t`Full spool weighs`}
          value={full}
          onChange={setFull}
          placeholder={farmFull === undefined ? t`grams` : String(farmFull)}
          minValue={0}
          maxValue={100_000}
          incrementLabel={t`One gram more`}
          decrementLabel={t`One gram less`}
          description={
            farmFull === undefined
              ? t`Optional. Empty uses the farm’s full spool weight.`
              : t`Optional. Empty uses the farm’s ${farmFull} g.`
          }
        />
      </div>
      <Checkbox isSelected={unknown} onChange={setUnknown} className="items-start">
        <span className="flex flex-col pt-2.5">
          <span>
            <Trans>I do not know how much is left</Trans>
          </span>
          <span className="text-meta text-muted">
            <Trans>The scheduler then assumes there is enough.</Trans>
          </span>
        </span>
      </Checkbox>
      {tried && leftError !== null && <Alert tone="error">{leftError}</Alert>}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </form>
  );
}
