import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { ORDINARY } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select, type SelectOption } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useAiFailureText } from '../settings/aiFailureText.ts';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import type { LabelSpool } from '../spools/spoolLabel.ts';
import { useEffectName } from './effects.ts';
import {
  type ColourSuggestions,
  FILAMENT_EFFECTS_KEY,
  filamentEffectsQuery,
  NAMED_COLOURS_KEY,
  type NamedColour,
  namedColoursQuery,
  SPOOLMAN_FILAMENTS_KEY,
  type SpoolmanFilament,
  spoolmanFilamentsQuery,
} from './queries.ts';
import { NEW, type SuggestedEffect, SuggestionEffect } from './SuggestionEffect.tsx';

type Row = ColourSuggestions['rows'][number];
/** What found a colour or an effect. */
interface Signal {
  source: Row['signals'][number]['source'];
  word: string | null;
}

/** No colour chosen for the filament: its row applies at most an effect. */
const NONE = 'none';

/** Where the AI part of the suggestions is. */
type AiPhase =
  | { phase: 'idle' }
  | { phase: 'asking'; serving: string | null }
  | { phase: 'failed'; name: string; reason: string }
  /** `unchecked`: filaments with a colour name the AI did not look at for effects. */
  | { phase: 'done'; name: string; unchecked: number };

/** What a person decided for a row, and whether they touched it. */
export interface RowChoice {
  /** A colour's id, `new:` and a key, or `none`. */
  choice: string;
  /** An effect's id, `ordinary`, `new:` and a key, or null: the filament's mark stays as it is. */
  effect: string | null;
  ticked: boolean;
  touched: boolean;
}

function suggestedChoice(row: Row): string {
  if (row.suggestion.colourId !== null) return row.suggestion.colourId;
  if (row.suggestion.newColour !== null) return `${NEW}${row.suggestion.newColour}`;
  return NONE;
}

/** A new effect is chosen only for people who may add it: it must not hold back the row's colour. */
function suggestedEffect(effect: SuggestedEffect, mayCreate: boolean): string | null {
  if (effect === null) return null;
  const { effectId, newEffect } = effect.suggestion;
  return effectId ?? (newEffect !== null && mayCreate ? `${NEW}${newEffect}` : null);
}

/** The filaments without a colour suggestion, as rows a person may still pick a colour in. */
function bareRows(answer: ColourSuggestions): Row[] {
  return answer.withoutSuggestion.map((entry) => ({
    filamentId: entry.filamentId,
    suggestion: { colourId: null, newColour: null },
    signals: [],
    ticked: entry.ticked,
    allowedColourIds: entry.allowedColourIds,
    effect: entry.effect,
  }));
}

/** The filaments that have a colour name, as rows a person may pick only an effect in. */
function colouredRows(answer: ColourSuggestions): Row[] {
  return answer.coloured.map((entry) => ({
    ...entry,
    suggestion: { colourId: null, newColour: null },
    signals: [],
    allowedColourIds: [],
  }));
}

/**
 * The choices after a (new) answer: rows a person touched keep their choice, the others take the
 * farm's suggestion. Rows the answer lacks are dropped unless touched.
 */
export function mergeChoices(
  previous: ReadonlyMap<string, RowChoice>,
  answer: ColourSuggestions,
  mayCreate: boolean,
): Map<string, RowChoice> {
  const next = new Map<string, RowChoice>();
  for (const row of [...answer.rows, ...colouredRows(answer), ...bareRows(answer)]) {
    const kept = previous.get(row.filamentId);
    next.set(
      row.filamentId,
      kept?.touched === true
        ? kept
        : {
            choice: suggestedChoice(row),
            effect: suggestedEffect(row.effect, mayCreate),
            ticked: row.ticked,
            touched: false,
          },
    );
  }
  return next;
}

function labelOf(filament: SpoolmanFilament): LabelSpool {
  return {
    source: 'spoolman',
    id: null,
    filamentId: filament.id,
    material: filament.material,
    colour: filament.colourHex ?? '',
    filamentName: filament.name,
    vendor: filament.vendor,
    multiColourHexes: filament.multiColourHexes,
    multiColourKind: filament.multiColourKind,
    comment: null,
  };
}

/** The button that opens the suggestions; there whenever the farm has a Spoolman list, old or new. */
export function SuggestButton({
  mayCreate,
}: {
  /** Whether the person may add colours and effects (`catalog.manage`). */
  mayCreate: boolean;
}) {
  const api = useApi();
  const colours = useQuery(namedColoursQuery(api));
  const filaments = useQuery(spoolmanFilamentsQuery(api));
  const [isOpen, setIsOpen] = useState(false);
  const noList =
    filaments.data !== undefined &&
    filaments.data.spoolman !== 'available' &&
    filaments.data.filaments.length === 0;
  // An open dialog stays: it may hold the reasons why some rows were not applied.
  if (noList && !isOpen) return null;
  return (
    <>
      <Button
        isDisabled={colours.data === undefined || filaments.data === undefined}
        onPress={() => setIsOpen(true)}
      >
        <Trans>Suggest colours and effects</Trans>
      </Button>
      <ColourSuggestionsDialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        colours={colours.data ?? []}
        filaments={filaments.data?.filaments ?? []}
        mayCreate={mayCreate}
      />
    </>
  );
}

/**
 * Suggests named colours and effects for the filaments without them; a person ticks, corrects and
 * applies them (colour suggestions spec, "The dialog"; filament effects spec, "The dialog").
 */
function ColourSuggestionsDialog({
  isOpen,
  onClose,
  colours,
  filaments,
  mayCreate,
}: {
  isOpen: boolean;
  onClose: () => void;
  colours: readonly NamedColour[];
  filaments: readonly SpoolmanFilament[];
  mayCreate: boolean;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const effectNameOf = useEffectName();
  const knownEffects = useQuery(filamentEffectsQuery(api)).data ?? [];
  const effects = [...knownEffects].sort((a, b) =>
    effectNameOf(a).localeCompare(effectNameOf(b), i18n.locale),
  );
  const [answer, setAnswer] = useState<ColourSuggestions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Map<string, RowChoice>>(new Map());
  /** Names a person typed for a new colour, by filament: a rename changes that row only. */
  const [newNames, setNewNames] = useState<Map<string, string>>(new Map());
  /** The same for a new effect. */
  const [newEffectNames, setNewEffectNames] = useState<Map<string, string>>(new Map());
  const [failures, setFailures] = useState<Map<string, string>>(new Map());
  const [pending, setPending] = useState(false);

  /** The AI part: asked alongside the built-in matcher, merged in when it answers. */
  const [ai, setAi] = useState<AiPhase>({ phase: 'idle' });
  const [seconds, setSeconds] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const failureText = useAiFailureText();

  function takeAnswer(data: ColourSuggestions) {
    setAnswer(data);
    setChoices((previous) => mergeChoices(previous, data, mayCreate));
  }

  /** Asks with the AI; resolves to whether the dialog now shows the AI's answer. */
  async function askAi(controller: AbortController, serving: string | null): Promise<boolean> {
    setAi({ phase: 'asking', serving });
    setSeconds(0);
    const { data } = await api.POST('/api/filaments/colour-suggestions', {
      body: { ai: true },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return false;
    if (data === undefined) {
      setAi({ phase: 'failed', name: serving ?? '', reason: 'unreachable' });
      return false;
    }
    if (data.ai.state === 'answered') {
      takeAnswer(data);
      setAi({ phase: 'done', name: data.ai.connection ?? '', unchecked: data.ai.unchecked });
      return true;
    }
    if (data.ai.state === 'failed') {
      setAi({ phase: 'failed', name: data.ai.connection ?? '', reason: data.ai.reason ?? '' });
    } else {
      setAi({ phase: 'done', name: '', unchecked: 0 });
    }
    return false;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `askAi` reads only state setters, `api` and a permission.
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setAnswer(null);
    setLoadError(null);
    setChoices(new Map());
    setNewNames(new Map());
    setNewEffectNames(new Map());
    setFailures(new Map());
    setAi({ phase: 'idle' });
    let aiAnswered = false;
    void askAi(controller, null)
      .then((answered) => {
        aiAnswered = answered;
      })
      .catch(() => {});
    void (async () => {
      const { data, error } = await api.POST('/api/filaments/colour-suggestions', {
        body: { ai: false },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (data === undefined) {
        setLoadError(errorMessage(error) ?? '');
        return;
      }
      if (aiAnswered) return;
      setAnswer((current) => current ?? data);
      setChoices((previous) =>
        previous.size > 0 ? previous : mergeChoices(previous, data, mayCreate),
      );
      setAi((current) =>
        current.phase === 'asking' ? { phase: 'asking', serving: data.ai.serving } : current,
      );
    })().catch(() => {});
    return () => controller.abort();
  }, [isOpen, api]);

  useEffect(() => {
    if (ai.phase !== 'asking') return;
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [ai.phase]);

  const colourName = (id: string | null) => colours.find((colour) => colour.id === id)?.name ?? '';
  const suggestedName = (key: string) =>
    answer?.newColours.find((entry) => entry.key === key)?.name ?? key;
  const newColourName = (key: string, filamentId: string) =>
    newNames.get(filamentId) ?? suggestedName(key);
  const effectText = (id: string | null) => {
    const effect = knownEffects.find((entry) => entry.id === id);
    return effect === undefined ? '' : effectNameOf(effect);
  };
  const newEffectName = (key: string, filamentId: string) =>
    newEffectNames.get(filamentId) ??
    answer?.newEffects.find((entry) => entry.key === key)?.name ??
    key;
  const filamentOf = (id: string) => filaments.find((filament) => filament.id === id);
  /** The colour of a filament that has one; it stays, so its row offers only an effect. */
  const ownColourOf = (filamentId: string) =>
    colours.find((colour) => colour.filamentIds.includes(filamentId));
  /** What a person said about the effect before; the Effects section changes it. */
  const ownEffectOf = (filament: SpoolmanFilament | undefined): string | null => {
    if (filament?.effect != null) return effectNameOf(filament.effect);
    return filament?.ordinary === true ? t`Ordinary` : null;
  };
  /** What a row would set: nothing the filament already has, since the row shows that as text. */
  const settable = (filamentId: string, row: RowChoice): RowChoice => ({
    ...row,
    choice: ownColourOf(filamentId) === undefined ? row.choice : NONE,
    effect: ownEffectOf(filamentOf(filamentId)) === null ? row.effect : null,
  });
  const update = (filamentId: string, change: Partial<RowChoice>) =>
    setChoices((previous) => {
      const next = new Map(previous);
      const current = next.get(filamentId);
      if (current !== undefined) next.set(filamentId, { ...current, ...change, touched: true });
      return next;
    });
  /** Takes a changed colour or effect; the row is ticked while it has something to apply. */
  const choose = (filamentId: string, change: Partial<RowChoice>) => {
    const current = choices.get(filamentId);
    if (current !== undefined) {
      update(filamentId, {
        ...change,
        ticked: isApplicable(filamentId, { ...current, ...change }),
      });
    }
  };
  const isApplicable = (filamentId: string, row: RowChoice) => {
    const { choice, effect } = settable(filamentId, row);
    return (choice !== NONE || effect !== null) && (mayCreate || !choice.startsWith(NEW));
  };

  const selected = [...choices.entries()]
    .filter(([filamentId, row]) => row.ticked && isApplicable(filamentId, row))
    .map(([filamentId, row]) => [filamentId, settable(filamentId, row)] as const);

  async function apply() {
    // Rows of one suggested new colour stay one while they keep one name; a row renamed apart gets
    // its own. Effects have nothing but a name, so rows with one name share one effect.
    const newColours: { key: string; name: string; hex: string | null }[] = [];
    const newEffects: { key: string; name: string }[] = [];
    const colourOf = (filamentId: string, choice: string) => {
      if (choice === NONE) return {};
      if (!choice.startsWith(NEW)) return { colourId: choice };
      const suggested = choice.slice(NEW.length);
      const name = newColourName(suggested, filamentId).trim();
      const key = `${suggested}/${name.toLocaleLowerCase()}`;
      if (!newColours.some((entry) => entry.key === key)) {
        const hex = answer?.newColours.find((entry) => entry.key === suggested)?.hex ?? null;
        newColours.push({ key, name, hex });
      }
      return { newColour: key };
    };
    const effectOf = (filamentId: string, effect: string | null) => {
      if (effect === null) return {};
      if (effect === ORDINARY) return { effectId: null };
      if (!effect.startsWith(NEW)) return { effectId: effect };
      const suggested = effect.slice(NEW.length);
      const name = newEffectName(suggested, filamentId).trim();
      const key = name.toLocaleLowerCase();
      if (!newEffects.some((entry) => entry.key === key)) newEffects.push({ key, name });
      return { newEffect: key };
    };
    const links = selected.map(([filamentId, row]) => ({
      filamentId,
      ...colourOf(filamentId, row.choice),
      ...effectOf(filamentId, row.effect),
    }));
    setPending(true);
    const { data, error } = await api.POST('/api/filaments/colour-links', {
      body: { newColours, newEffects, links },
    });
    setPending(false);
    if (data === undefined) {
      setLoadError(errorMessage(error) ?? '');
      return;
    }
    // The answer has no deleted colours, whose names old orders still show.
    const now = new Set(data.colours.map((colour) => colour.id));
    queryClient.setQueryData<NamedColour[]>(NAMED_COLOURS_KEY, (list) => [
      ...data.colours,
      ...(list ?? []).filter((colour) => colour.deleted && !now.has(colour.id)),
    ]);
    void queryClient.invalidateQueries({ queryKey: FILAMENT_EFFECTS_KEY });
    void queryClient.invalidateQueries({ queryKey: SPOOLMAN_FILAMENTS_KEY });
    const failed = new Map(
      data.results.flatMap((result) =>
        result.ok ? [] : [[result.filamentId, result.error ?? result.code ?? ''] as const],
      ),
    );
    if (failed.size === 0) {
      onClose();
      return;
    }
    setFailures(failed);
    setChoices((previous) => new Map([...previous].filter(([id]) => failed.has(id))));
  }

  function failedText(name: string, reason: string): string {
    const why = failureText(reason);
    return t`AI did not answer (${name}: ${why}). Suggestions come from the built-in matcher only.`;
  }

  function signalText(signal: Signal): string {
    if (signal.source === 'word') return t`word “${signal.word ?? ''}”`;
    if (signal.source === 'hex') return t`hex`;
    return t`AI`;
  }

  function disagreement(row: Row, choice: string): string | null {
    const others = row.signals.filter((signal) =>
      signal.newColour !== null
        ? `${NEW}${signal.newColour}` !== choice
        : signal.colourId !== choice,
    );
    const notes = others.map((signal) => {
      if (signal.newColour !== null) {
        const name = newColourName(signal.newColour, row.filamentId);
        return t`AI suggests new: ${name}`;
      }
      const name = colourName(signal.colourId);
      if (signal.source === 'hex') return t`hex says: ${name}`;
      if (signal.source === 'ai') return t`AI says: ${name}`;
      return t`word says: ${name}`;
    });
    return notes.length === 0 ? null : notes.join(' · ');
  }

  /** What found the row's effect, and what names another one than the row has. */
  function effectSignalsText(row: Row, choice: string | null): string {
    const signals = row.effect?.signals ?? [];
    const notes = signals.flatMap(({ source, effectId, newEffect }) => {
      if (newEffect !== null) {
        const name = newEffectName(newEffect, row.filamentId);
        return `${NEW}${newEffect}` === choice ? [] : [t`AI suggests new: ${name}`];
      }
      if (effectId === choice) return [];
      const name = effectText(effectId);
      return [source === 'ai' ? t`AI says: ${name}` : t`word says: ${name}`];
    });
    const found = signals.map(signalText).join(' · ');
    return notes.length === 0 ? found : `${found} (${notes.join(' · ')})`;
  }

  function optionsOf(row: Row): SelectOption[] {
    const allowed = new Set(row.allowedColourIds);
    const ownNew = row.signals.flatMap((signal) =>
      signal.newColour === null ? [] : [signal.newColour],
    );
    return [
      ...colours
        .filter((colour) => allowed.has(colour.id))
        .map((colour) => ({ id: colour.id, label: colour.name })),
      ...ownNew.map((key) => {
        const name = newColourName(key, row.filamentId);
        return {
          id: `${NEW}${key}`,
          label: t`New: ${name}`,
          isDisabled: !mayCreate,
          ...(mayCreate ? {} : { line: t`Only people who manage the catalog can add colours` }),
        };
      }),
      { id: NONE, label: t`No colour` },
    ];
  }

  /** An AI answer computed before an apply brings its rows back: those with nothing left stay out. */
  const isShown = (row: Row) => {
    const state = choices.get(row.filamentId);
    if (state === undefined) return false;
    if (state.touched || ownColourOf(row.filamentId) === undefined) return true;
    return row.effect !== null && ownEffectOf(filamentOf(row.filamentId)) === null;
  };
  const rows = (answer?.rows ?? []).filter(isShown);
  const bare = (answer === null ? [] : bareRows(answer)).filter(isShown);
  const coloured = (answer === null ? [] : colouredRows(answer)).filter(isShown);
  const unchecked = ai.phase === 'done' ? ai.unchecked : 0;
  const count = selected.length;
  const bareId = useId();
  const colouredId = useId();
  const namesMissing = colours.some((colour) => colour.otherNames.length === 0);

  function renderRow(row: Row) {
    const filament = filamentOf(row.filamentId);
    const state = choices.get(row.filamentId);
    if (filament === undefined || state === undefined) return null;
    const name = filament.name;
    const isNew = state.choice.startsWith(NEW);
    const note = disagreement(row, state.choice);
    const colourFound = `${row.signals.map(signalText).join(' · ')}${note === null ? '' : ` (${note})`}`;
    const effectFound = effectSignalsText(row, state.effect);
    const ownEffect = ownEffectOf(filament);
    const ownColour = ownColourOf(row.filamentId);
    const failure = failures.get(row.filamentId);
    return (
      <li
        key={row.filamentId}
        className="flex flex-col gap-2 border-rule border-t py-3 desk:flex-row desk:flex-wrap desk:items-center desk:gap-4"
      >
        <Checkbox
          isSelected={state.ticked}
          isDisabled={!isApplicable(row.filamentId, state)}
          onChange={(ticked) => update(row.filamentId, { ticked })}
          aria-label={t`Apply to ${name}`}
          className="min-w-0 desk:w-80"
        >
          <SpoolLabel spool={labelOf(filament)} left={null} />
        </Checkbox>
        {ownColour === undefined ? (
          <div className="flex min-w-0 flex-col gap-1">
            <Select
              label={t`Colour for ${name}`}
              labelHidden
              options={optionsOf(row)}
              value={state.choice}
              onChange={(choice) => choose(row.filamentId, { choice })}
            />
            {isNew && mayCreate && (
              <TextField
                label={t`Name of the new colour`}
                value={newColourName(state.choice.slice(NEW.length), row.filamentId)}
                onChange={(value) =>
                  setNewNames((previous) => new Map(previous).set(row.filamentId, value))
                }
              />
            )}
          </div>
        ) : (
          <span className="min-w-40 text-muted desk:px-3">{ownColour.name}</span>
        )}
        {ownEffect !== null ? (
          <span className="min-w-40 text-muted desk:px-3">{ownEffect}</span>
        ) : (
          <SuggestionEffect
            filamentName={name}
            effects={effects}
            suggested={row.effect}
            value={state.effect}
            mayCreate={mayCreate}
            newName={(key) => newEffectName(key, row.filamentId)}
            onChange={(effect) => choose(row.filamentId, { effect })}
            onRename={(value) =>
              setNewEffectNames((previous) => new Map(previous).set(row.filamentId, value))
            }
          />
        )}
        {ownColour === undefined && effectFound !== '' ? (
          <span className="flex flex-col text-meta text-muted">
            {colourFound !== '' && <span>{t`colour: ${colourFound}`}</span>}
            <span>{t`effect: ${effectFound}`}</span>
          </span>
        ) : (
          <span className="text-meta text-muted">{colourFound || effectFound}</span>
        )}
        {failure !== undefined && (
          <span role="alert" className="text-err text-meta desk:basis-full">
            {failure}
          </span>
        )}
      </li>
    );
  }

  const tryAgain = (
    <Button
      onPress={() => {
        const controller = controllerRef.current;
        if (controller !== null && 'name' in ai) void askAi(controller, ai.name).catch(() => {});
      }}
    >
      <Trans>Try again</Trans>
    </Button>
  );

  return (
    <Modal
      title={t`Suggested colours and effects`}
      isOpen={isOpen}
      wide
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {ai.phase === 'asking' && ai.serving !== null && (
        <p role="status" className="m-0 text-muted">
          <Trans>AI is checking… {seconds} s</Trans>
        </p>
      )}
      {ai.phase === 'failed' && (
        <Alert tone="warning">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span>{failedText(ai.name, ai.reason)}</span>
            {tryAgain}
          </div>
        </Alert>
      )}
      {unchecked > 0 && (
        <Alert tone="warning">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span>
              {t({
                message: plural(unchecked, {
                  one: 'The AI did not check # filament for effects.',
                  other: 'The AI did not check # filaments for effects.',
                }),
              })}
            </span>
            {tryAgain}
          </div>
        </Alert>
      )}
      {loadError !== null && (
        <Alert tone="error">
          {loadError === '' ? <Trans>Could not reach the farm. Try again.</Trans> : loadError}
        </Alert>
      )}
      {answer === null && loadError === null && (
        <p role="status" className="m-0 text-muted">
          <Trans>Looking for colours and effects…</Trans>
        </p>
      )}
      {answer !== null && choices.size === 0 && failures.size === 0 && (
        <p className="m-0 text-muted">
          <Trans>
            Nothing to suggest. Every filament has a colour name, and no more effects were found.
          </Trans>
        </p>
      )}
      {rows.length > 0 && (
        <ul aria-label={t`Suggested`} className="m-0 flex list-none flex-col p-0">
          {rows.map(renderRow)}
        </ul>
      )}
      {coloured.length > 0 && (
        <section aria-labelledby={colouredId} className="flex flex-col">
          <h3 id={colouredId} className="m-0 font-semibold text-label">
            {t({
              message: plural(coloured.length, {
                one: 'The colour is set, an effect is possible: # filament',
                other: 'The colour is set, an effect is possible: # filaments',
              }),
            })}
          </h3>
          <p className="m-0 text-meta text-muted">
            <Trans>
              The colour will not change. The farm remembers “Ordinary” and will not ask again.
            </Trans>
          </p>
          <ul className="m-0 mt-2 flex list-none flex-col p-0">{coloured.map(renderRow)}</ul>
        </section>
      )}
      {bare.length > 0 && (
        <section aria-labelledby={bareId} className="flex flex-col">
          <h3 id={bareId} className="m-0 font-semibold text-label">
            {t({
              message: plural(bare.length, {
                one: 'No colour suggestion for # filament',
                other: 'No colour suggestion for # filaments',
              }),
            })}
          </h3>
          <p className="m-0 text-meta text-muted">
            <Trans>Pick a colour here, or leave them for the table.</Trans>
          </p>
          <ul className="m-0 mt-2 flex list-none flex-col p-0">{bare.map(renderRow)}</ul>
        </section>
      )}
      {answer !== null && namesMissing && (
        <p className="m-0 text-muted">
          <Trans>Add other names to your colours for better suggestions.</Trans>
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={count === 0}
          onPress={() => void apply()}
        >
          <Trans>Apply selected ({count})</Trans>
        </Button>
      </div>
    </Modal>
  );
}
