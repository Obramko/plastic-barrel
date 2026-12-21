import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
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
import type { ColourSuggestions, NamedColour, SpoolmanFilament } from './queries.ts';

type Row = ColourSuggestions['rows'][number];
type Signal = Row['signals'][number];

/** No colour for the filament: the row stays out of what is applied. */
const NONE = 'none';
const NEW = 'new:';

/** Where the AI part of the suggestions is. */
type AiPhase =
  | { phase: 'idle' }
  | { phase: 'asking'; serving: string | null }
  | { phase: 'failed'; name: string; reason: string }
  | { phase: 'done' };

/** What a person decided for a row, and whether they touched it. */
export interface RowChoice {
  choice: string;
  ticked: boolean;
  touched: boolean;
}

function suggestedChoice(row: Row): string {
  if (row.suggestion.colourId !== null) return row.suggestion.colourId;
  if (row.suggestion.newColour !== null) return `${NEW}${row.suggestion.newColour}`;
  return NONE;
}

/** The filaments without a suggestion, as rows a person may still pick a colour in. */
function bareRows(answer: ColourSuggestions): Row[] {
  return answer.withoutSuggestion.map((entry) => ({
    filamentId: entry.filamentId,
    suggestion: { colourId: null, newColour: null },
    signals: [],
    ticked: false,
    allowedColourIds: entry.allowedColourIds,
  }));
}

/**
 * The choices after a (new) answer: rows a person touched keep their choice, the others take the
 * farm's suggestion. Rows the answer lacks are dropped unless touched.
 */
export function mergeChoices(
  previous: ReadonlyMap<string, RowChoice>,
  answer: ColourSuggestions,
): Map<string, RowChoice> {
  const next = new Map<string, RowChoice>();
  for (const row of [...answer.rows, ...bareRows(answer)]) {
    const kept = previous.get(row.filamentId);
    next.set(
      row.filamentId,
      kept?.touched === true
        ? kept
        : { choice: suggestedChoice(row), ticked: row.ticked, touched: false },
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

/**
 * Suggests named colours for the filaments without one; a person ticks, corrects and applies them
 * (colour suggestions spec, "The dialog").
 */
export function ColourSuggestionsDialog({
  isOpen,
  onClose,
  colours,
  filaments,
  mayCreate,
  onApplied,
}: {
  isOpen: boolean;
  onClose: () => void;
  colours: readonly NamedColour[];
  filaments: readonly SpoolmanFilament[];
  /** Whether the person may add colours (`catalog.manage`). */
  mayCreate: boolean;
  /** Every named colour after links were applied. */
  onApplied: (colours: NamedColour[]) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const [answer, setAnswer] = useState<ColourSuggestions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Map<string, RowChoice>>(new Map());
  /** Names a person typed for a new colour, by filament: a rename changes that row only. */
  const [newNames, setNewNames] = useState<Map<string, string>>(new Map());
  const [failures, setFailures] = useState<Map<string, string>>(new Map());
  const [pending, setPending] = useState(false);

  /** The AI part: asked alongside the built-in matcher, merged in when it answers. */
  const [ai, setAi] = useState<AiPhase>({ phase: 'idle' });
  const [seconds, setSeconds] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const failureText = useAiFailureText();

  function takeAnswer(data: ColourSuggestions) {
    setAnswer(data);
    setChoices((previous) => mergeChoices(previous, data));
  }

  async function askAi(controller: AbortController, serving: string | null) {
    setAi({ phase: 'asking', serving });
    setSeconds(0);
    const { data } = await api.POST('/api/filaments/colour-suggestions', {
      body: { ai: true },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    if (data === undefined) {
      setAi({ phase: 'failed', name: serving ?? '', reason: 'unreachable' });
      return;
    }
    if (data.ai.state === 'answered') {
      takeAnswer(data);
      setAi({ phase: 'done' });
    } else if (data.ai.state === 'failed') {
      setAi({ phase: 'failed', name: data.ai.connection ?? '', reason: data.ai.reason ?? '' });
    } else {
      setAi({ phase: 'done' });
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `askAi` reads only state setters and `api`.
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setAnswer(null);
    setLoadError(null);
    setChoices(new Map());
    setNewNames(new Map());
    setFailures(new Map());
    setAi({ phase: 'idle' });
    let aiFinished = false;
    void askAi(controller, null)
      .catch(() => {})
      .finally(() => {
        aiFinished = true;
      });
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
      if (aiFinished) return;
      setAnswer((current) => current ?? data);
      setChoices((previous) => (previous.size > 0 ? previous : mergeChoices(previous, data)));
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
  const filamentOf = (id: string) => filaments.find((filament) => filament.id === id);
  const update = (filamentId: string, change: Partial<RowChoice>) =>
    setChoices((previous) => {
      const next = new Map(previous);
      const current = next.get(filamentId) ?? { choice: NONE, ticked: false, touched: false };
      next.set(filamentId, { ...current, ...change, touched: true });
      return next;
    });

  const selected = [...choices.entries()].filter(
    ([, row]) => row.ticked && row.choice !== NONE && (mayCreate || !row.choice.startsWith(NEW)),
  );

  async function apply() {
    // Rows of one suggested new colour stay one colour while they keep one name; a row renamed
    // apart becomes a colour of its own.
    const newColours: { key: string; name: string; hex: string | null }[] = [];
    const links = selected.map(([filamentId, row]) => {
      if (!row.choice.startsWith(NEW)) return { filamentId, colourId: row.choice };
      const suggested = row.choice.slice(NEW.length);
      const name = newColourName(suggested, filamentId).trim();
      const key = `${suggested}/${name.toLocaleLowerCase()}`;
      if (!newColours.some((entry) => entry.key === key)) {
        const hex = answer?.newColours.find((entry) => entry.key === suggested)?.hex ?? null;
        newColours.push({ key, name, hex });
      }
      return { filamentId, newColour: key };
    });
    setPending(true);
    const { data, error } = await api.POST('/api/filaments/colour-links', {
      body: { newColours, links },
    });
    setPending(false);
    if (data === undefined) {
      setLoadError(errorMessage(error) ?? '');
      return;
    }
    onApplied(data.colours);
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

  const rows = (answer?.rows ?? []).filter((row) => choices.has(row.filamentId));
  const bare = (answer === null ? [] : bareRows(answer)).filter((row) =>
    choices.has(row.filamentId),
  );
  const count = selected.length;
  const bareId = useId();
  const namesMissing = colours.some((colour) => colour.otherNames.length === 0);

  function renderRow(row: Row) {
    const filament = filamentOf(row.filamentId);
    const state = choices.get(row.filamentId);
    if (filament === undefined || state === undefined) return null;
    const name = filament.name;
    const isNew = state.choice.startsWith(NEW);
    const note = disagreement(row, state.choice);
    const failure = failures.get(row.filamentId);
    return (
      <li
        key={row.filamentId}
        className="flex flex-col gap-2 border-rule border-t py-3 desk:flex-row desk:flex-wrap desk:items-center desk:gap-4"
      >
        <Checkbox
          isSelected={state.ticked}
          isDisabled={state.choice === NONE || (isNew && !mayCreate)}
          onChange={(ticked) => update(row.filamentId, { ticked })}
          aria-label={t`Apply to ${name}`}
          className="min-w-0 desk:w-80"
        >
          <SpoolLabel spool={labelOf(filament)} left={null} />
        </Checkbox>
        <div className="flex min-w-0 flex-col gap-1">
          <Select
            label={t`Colour for ${name}`}
            labelHidden
            options={optionsOf(row)}
            value={state.choice}
            onChange={(choice) => update(row.filamentId, { choice, ticked: choice !== NONE })}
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
        <span className="text-meta text-muted">
          {row.signals.map(signalText).join(' · ')}
          {note !== null && ` (${note})`}
        </span>
        {failure !== undefined && (
          <span role="alert" className="text-err text-meta desk:basis-full">
            {failure}
          </span>
        )}
      </li>
    );
  }

  return (
    <Modal
      title={t`Suggested colours`}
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
            <Button
              onPress={() => {
                const controller = controllerRef.current;
                if (controller !== null) void askAi(controller, ai.name).catch(() => {});
              }}
            >
              <Trans>Try again</Trans>
            </Button>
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
          <Trans>Looking for colours…</Trans>
        </p>
      )}
      {answer !== null && rows.length === 0 && bare.length === 0 && failures.size === 0 && (
        <p className="m-0 text-muted">
          <Trans>No suggestions. Name the filaments in the table one by one.</Trans>
        </p>
      )}
      {rows.length > 0 && (
        <ul aria-label={t`Suggested`} className="m-0 flex list-none flex-col p-0">
          {rows.map(renderRow)}
        </ul>
      )}
      {bare.length > 0 && (
        <section aria-labelledby={bareId} className="flex flex-col">
          <h3 id={bareId} className="m-0 font-semibold text-label">
            {t({
              message: plural(bare.length, {
                one: 'No suggestion for # filament',
                other: 'No suggestion for # filaments',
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
