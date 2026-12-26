import { Add, Edit, Password, Renew, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { type Api, errorMessage, type SettingsBody, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { QUESTION_USES_KEY } from '../../app/questions.ts';
import {
  type FarmSettingsChanges,
  SETTINGS_KEY,
  useSaveSettings,
  useSettings,
} from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ComboBox } from '../../ui/ComboBox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { NameDialog } from '../production/NameDialog.tsx';
import { KeyState } from './AiKeyState.tsx';
import { useAiFailureText } from './aiFailureText.ts';
import { QUESTION_CONSENT_KEYS, QUESTION_LIMIT_KEYS } from './farmSettingsKeys.ts';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { bounds } from './texts.ts';

type Preset =
  paths['/api/settings/ai-presets']['get']['responses'][200]['content']['application/json'][number];
type Connection =
  paths['/api/settings/ai-connections']['get']['responses'][200]['content']['application/json'][number];
type Use =
  paths['/api/settings/ai-uses']['get']['responses'][200]['content']['application/json'][number];
type Model =
  paths['/api/settings/ai-models']['post']['responses'][200]['content']['application/json']['models'][number];

const AI_KEY = ['settings', 'ai'] as const;
const NOT_USED = 'not-used';
const TEXT_LINK =
  'text-text underline decoration-control-edge underline-offset-4 hover:decoration-text';

function aiQuery(api: Api) {
  return queryOptions({
    queryKey: AI_KEY,
    queryFn: async () => {
      const [presets, connections, uses] = await Promise.all([
        api.GET('/api/settings/ai-presets'),
        api.GET('/api/settings/ai-connections'),
        api.GET('/api/settings/ai-uses'),
      ]);
      if (presets.data === undefined || connections.data === undefined || uses.data === undefined) {
        throw new Error('AI settings did not load');
      }
      return { presets: presets.data, connections: connections.data, uses: uses.data };
    },
  });
}

/** A preset's name; the one that is words, not a brand, in the person's language. */
function usePresetLabel() {
  const { t } = useLingui();
  return (preset: Preset | undefined, fallback: string) =>
    preset === undefined ? fallback : preset.id === 'custom' ? t`Your own address` : preset.label;
}

interface UseTexts {
  label: string;
  /** What the farm does while no connection serves the use. */
  off: string;
  when: string;
  /** What it always sends. */
  sends: string[];
  /** What it may send besides, by the extra's name. */
  extras: Record<string, string>;
  notSent: string;
}

/** What a use is called and what it sends, in the words of the opt-in (colour suggestions spec, "Uses"). */
function useUseTexts() {
  const { t } = useLingui();
  return (use: string): UseTexts => {
    switch (use) {
      case 'colour_suggestions':
        return {
          label: t`Colour suggestions`,
          off: t`The built-in matcher only. Nothing leaves the farm.`,
          when: t`each time someone presses “Suggest colours and effects”`,
          sends: [
            t`the farm’s colour names, their other names and hex values;`,
            t`the farm’s effects and their other names;`,
            t`the maker, name, material and colours of each filament without a colour name or an effect mark.`,
          ],
          extras: {},
          notSent: t`Filament comments, spools, orders and people are not sent.`,
        };
      case 'part_suggestions':
        return {
          label: t`Part suggestions`,
          off: t`The farm proposes the parts it knows. Nothing leaves the farm.`,
          when: t`each time someone presses “Ask AI” while linking a file`,
          sends: [
            t`the names of the file’s objects the farm does not know;`,
            t`the names of the farm’s parts.`,
          ],
          extras: {
            file_name: t`The name of the file`,
            product_names: t`The products each part belongs to`,
            confirmed_objects: t`Object names already linked to parts or marked as not a part`,
          },
          notSent: t`The file itself, its picture, orders, printers and people are not sent.`,
        };
      case 'farm_questions':
        return {
          label: t`Farm questions`,
          off: t`Nobody can ask about the farm. Nothing leaves it.`,
          when: t`each time someone asks a question in the app or the bot`,
          sends: [
            t`the question and up to three earlier ones with their answers;`,
            t`what the question needs of: printers and what they print, queues, orders, spools, the catalog and the prints of the last 7 days, with their names and file names;`,
            t`logins of the people in it, such as who started a print or set a clearing hold; for questions about people also when they are at the farm;`,
            t`notes on clearing holds, print blocks and repairs, and error messages of printers, as they are written;`,
            t`for a question asked at a printer or a print: Klipper’s message, the farm’s explanation of the stop with the printers that stopped at the same time, and the printer’s recent log entries in the farm;`,
            t`for a question asked at a print also: its plate, how it went and ended, the filament loaded, its rejected parts and spool changes; the slicer and its version, the profiles and the settings that shape it: nozzle, layers, walls, temperatures, speeds, flow, retraction, infill, fan, supports and brim.`,
          ],
          extras: {},
          notSent: t`Customers, email addresses, passwords, keys and comments of spools are not sent. Pictures and the end of the printer’s own log are sent only if you allow them below. Names of orders are sent as you wrote them.`,
        };
      case 'docs_questions':
        return {
          label: t`Documentation questions`,
          off: t`Questions about how to do something get a link to the documentation. Nothing leaves the farm.`,
          when: t`each time someone asks how to use the manager`,
          sends: [
            t`the question, and up to three earlier ones with their answers while farm questions are off;`,
            t`pages of the documentation.`,
          ],
          extras: {},
          notSent: t`Nothing else about the farm is sent, only what the person wrote in the question.`,
        };
      case 'commands':
        return {
          label: t`Commands in the bot`,
          off: t`Nobody can give the farm commands in the bot. Nothing leaves it.`,
          when: t`each time someone writes a command to the bot`,
          sends: [
            t`the message, a text forwarded with it, and up to three earlier messages with their answers if this connection got them;`,
            t`while both kinds of questions are off, every other message to the bot, to tell commands from the rest;`,
            t`the names of printers, parts, products, plates, queues, orders, locations, colours, materials and filaments, and which of them are paused;`,
            t`in the Smart mode also what the model looks up: printers and what they print, queues, orders, spools, the catalog, the last prints, holds and repairs, with their notes and the logins of people in them.`,
          ],
          extras: {},
          notSent: t`Customers of the farm, email addresses, passwords and keys are not sent. A forwarded text is sent as it is written, with everything its author put into it.`,
        };
      default:
        return { label: use, off: '', when: '', sends: [], extras: {}, notSent: '' };
    }
  };
}

/**
 * Farm settings > External services > AI (colour suggestions spec, "AI connections"): models at
 * AI providers the farm may ask, and which of them each use asks. Nothing leaves the farm for a use
 * until a connection is picked for it.
 */
export function AiConnections() {
  const api = useApi();
  const query = useQuery(aiQuery(api));
  const settings = useSettings().data;
  const titleId = useId();
  const usesId = useId();
  const [adding, setAdding] = useState(false);
  const [checks, setChecks] = useState<Map<string, { ok: boolean; text: string }>>(new Map());

  if (query.data === undefined) {
    return (
      <p role={query.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {query.isError ? (
          <Trans>Could not load the AI connections.</Trans>
        ) : (
          <Trans>Loading the AI connections…</Trans>
        )}
      </p>
    );
  }
  const { presets, connections, uses } = query.data;
  const setCheck = (id: string, check: { ok: boolean; text: string }) =>
    setChecks((previous) => new Map(previous).set(id, check));

  return (
    <div className="flex max-w-[45rem] flex-col gap-6">
      <section aria-labelledby={titleId} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id={titleId} className="m-0 font-semibold text-heading">
              <Trans>AI connections</Trans>
            </h2>
            <p className="m-0 max-w-prose text-muted">
              <Trans>
                Models at AI providers the farm may ask. Nothing is sent until a use below picks
                one.
              </Trans>
            </p>
          </div>
          <Button onPress={() => setAdding(true)}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add</Trans>
          </Button>
        </div>
        {connections.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>
              No AI connections. The farm makes its suggestions by itself, and nobody can ask
              questions.
            </Trans>
          </p>
        ) : (
          connections.map((connection) => (
            <ConnectionCard
              key={connection.id}
              connection={connection}
              preset={presets.find((preset) => preset.id === connection.preset)}
              uses={uses.filter((use) => use.connectionId === connection.id)}
              check={checks.get(connection.id) ?? null}
              onCheck={(check) => setCheck(connection.id, check)}
            />
          ))
        )}
      </section>
      <section aria-labelledby={usesId} className="flex flex-col gap-3">
        <h2 id={usesId} className="m-0 font-semibold text-heading">
          <Trans>What they are used for</Trans>
        </h2>
        {uses.map((use) => (
          <div key={use.use} className="flex flex-col gap-2">
            <UsePicker use={use} connections={connections} presets={presets} />
            {use.use === 'farm_questions' &&
              use.connectionId !== null &&
              settings !== undefined && (
                <QuestionConsents
                  farm={settings.farm}
                  connection={connections.find(({ id }) => id === use.connectionId)}
                />
              )}
            {use.use === 'commands' && settings !== undefined && (
              <CommandsMode
                mode={settings.farm.commandsMode}
                connection={connections.find(({ id }) => id === use.connectionId)}
                presets={presets}
              />
            )}
          </div>
        ))}
      </section>
      {settings !== undefined && <QuestionLimits farm={settings.farm} />}
      <AddConnectionDialog
        isOpen={adding}
        presets={presets}
        onClose={() => setAdding(false)}
        onAdded={(id, check) => setCheck(id, check)}
      />
    </div>
  );
}

/** Runs the check of a stored connection and words its outcome. */
function useCheck() {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const failureText = useAiFailureText();
  return async (id: string): Promise<{ ok: boolean; text: string }> => {
    try {
      const { data, error } = await api.POST('/api/settings/ai-connections/{id}/check', {
        params: { path: { id } },
      });
      if (data === undefined)
        return { ok: false, text: errorMessage(error) ?? t`The check failed.` };
      void queryClient.invalidateQueries({ queryKey: AI_KEY });
      if (data.ok) {
        const seconds = i18n.number((data.ms ?? 0) / 1000, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        });
        return { ok: true, text: t`Works, ${seconds} s` };
      }
      const reason = failureText(data.reason ?? 'unreachable');
      const said = data.message ?? '';
      return { ok: false, text: said === '' ? reason : `${reason} ${said}` };
    } catch {
      return { ok: false, text: t`Could not reach the server. Try again in a moment.` };
    }
  };
}

function ConnectionCard({
  connection,
  preset,
  uses,
  check,
  onCheck,
}: {
  connection: Connection;
  preset: Preset | undefined;
  uses: Use[];
  check: { ok: boolean; text: string } | null;
  onCheck: (check: { ok: boolean; text: string }) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const queryClient = useQueryClient();
  const textsOf = useUseTexts();
  const runCheck = useCheck();
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const takesKey = preset === undefined || preset.needsKey || preset.editableAddress;
  const provider = usePresetLabel()(preset, connection.preset);
  const model = connection.model;
  const checkedAt =
    connection.checkedAt === null
      ? null
      : dates.format(new Date(connection.checkedAt), { day: 'numeric', month: 'short' });
  const usedBy = uses.map((use) => textsOf(use.use).label).join(', ');

  return (
    <article aria-label={connection.name} className="surface flex flex-col gap-3 p-4">
      <div className="flex min-w-0 flex-col">
        <h3 className="m-0 font-semibold text-label">{connection.name}</h3>
        <span className="text-meta text-muted">
          {checkedAt === null ? (
            <Trans>
              {model} at {provider}, not checked yet
            </Trans>
          ) : (
            <Trans>
              {model} at {provider}, checked {checkedAt}
            </Trans>
          )}
        </span>
        <KeyState connection={connection} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          isPending={checking}
          onPress={() => {
            setChecking(true);
            void runCheck(connection.id).then((outcome) => {
              setChecking(false);
              onCheck(outcome);
            });
          }}
        >
          {!checking && <Renew size={16} aria-hidden="true" />}
          <Trans>Check</Trans>
        </Button>
        <Button onPress={() => setRenaming(true)}>
          <Edit size={16} aria-hidden="true" />
          <Trans>Rename</Trans>
        </Button>
        {takesKey && (
          <Button onPress={() => setReplacing(true)}>
            <Password size={16} aria-hidden="true" />
            <Trans>Replace key</Trans>
          </Button>
        )}
        <Button variant="quietDanger" onPress={() => setRemoving(true)}>
          <TrashCan size={16} aria-hidden="true" />
          <Trans>Remove</Trans>
        </Button>
      </div>
      {check !== null && (
        <Alert tone={check.ok ? 'info' : 'error'}>
          <span aria-live="polite">{check.text}</span>
        </Alert>
      )}
      <ReplaceKeyDialog
        connection={connection}
        preset={preset}
        isOpen={replacing}
        onClose={() => setReplacing(false)}
        onReplaced={onCheck}
      />
      <NameDialog
        title={t`Rename the connection`}
        isOpen={renaming}
        onClose={() => setRenaming(false)}
        label={t`Name`}
        submitLabel={t`Rename`}
        initial={connection.name}
        onSubmit={async (name) => {
          const { data, error } = await api.PATCH('/api/settings/ai-connections/{id}', {
            params: { path: { id: connection.id } },
            body: { name },
          });
          if (data === undefined) return errorMessage(error);
          await queryClient.invalidateQueries({ queryKey: AI_KEY });
          return null;
        }}
      />
      <ConfirmDialog
        title={t`Remove ${connection.name}`}
        isOpen={removing}
        onClose={() => setRemoving(false)}
        confirmLabel={t`Remove`}
        confirmIcon={TrashCan}
        onConfirm={async () => {
          const { response, error } = await api.DELETE('/api/settings/ai-connections/{id}', {
            params: { path: { id: connection.id } },
          });
          if (!response.ok) return errorMessage(error);
          void queryClient.invalidateQueries({ queryKey: AI_KEY });
          void queryClient.invalidateQueries({ queryKey: QUESTION_USES_KEY });
          return null;
        }}
      >
        {uses.length === 0 ? (
          <Trans>The farm forgets the connection and its key.</Trans>
        ) : (
          <Trans>
            The farm forgets the connection and its key. {usedBy} will not use AI any more.
          </Trans>
        )}
      </ConfirmDialog>
    </article>
  );
}

/** Picks the connection a use asks; picking one asks first, naming what it sends and to whom. */
function UsePicker({
  use,
  connections,
  presets,
}: {
  use: Use;
  connections: Connection[];
  presets: Preset[];
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const texts = useUseTexts()(use.use);
  const [asking, setAsking] = useState<Connection | null>(null);
  const [allowed, setAllowed] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const needsImages = use.needs.includes('images');

  async function save(connectionId: string | null): Promise<string | null> {
    const { response, error: failure } = await api.PUT('/api/settings/ai-uses/{use}', {
      params: { path: { use: use.use } },
      body: { connectionId, ...(connectionId === null ? {} : { sends: [...allowed] }) },
    });
    if (!response.ok) return errorMessage(failure) ?? t`The server did not save the choice.`;
    await queryClient.invalidateQueries({ queryKey: AI_KEY });
    void queryClient.invalidateQueries({ queryKey: QUESTION_USES_KEY });
    // Another connection for commands starts with the simple mode.
    if (use.use === 'commands') void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    return null;
  }

  /** Opens what the use sends: everything ticked for a use turned on now, else what was allowed. */
  const ask = (connectionId: string) => {
    setAllowed(use.connectionId === null ? use.extras : use.sends);
    setAsking(connections.find((connection) => connection.id === connectionId) ?? null);
  };

  const label = texts.label;
  const presetLabel = usePresetLabel();
  const preset = presets.find((entry) => entry.id === asking?.preset);
  const provider = presetLabel(preset, asking?.preset ?? '');
  const when = texts.when;

  return (
    <div className="flex flex-col gap-2">
      <Select
        label={texts.label}
        layout="stacked"
        value={use.connectionId ?? NOT_USED}
        options={[
          { id: NOT_USED, label: t`Not used` },
          ...connections.map((connection) => ({
            id: connection.id,
            label: connection.name,
            isDisabled: needsImages && !connection.acceptsImages,
          })),
        ]}
        description={use.connectionId === null && texts.off !== '' ? texts.off : undefined}
        onChange={(value) => {
          setError(null);
          if (value === NOT_USED) {
            void save(null).then(setError);
            return;
          }
          ask(value);
        }}
      />
      {use.extras.length > 0 && use.connectionId !== null && (
        <Button
          variant="quiet"
          className="self-start"
          onPress={() => use.connectionId !== null && ask(use.connectionId)}
        >
          <Trans>What is sent</Trans>
        </Button>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      <ConfirmDialog
        title={
          asking !== null && asking.id === use.connectionId
            ? t`What ${label} send`
            : t`Use ${asking?.name ?? ''} for ${label}`
        }
        isOpen={asking !== null}
        onClose={() => setAsking(null)}
        tone="brass"
        confirmLabel={asking !== null && asking.id === use.connectionId ? t`Save` : t`Turn on`}
        onConfirm={() => (asking === null ? Promise.resolve(null) : save(asking.id))}
      >
        <div className="flex flex-col gap-2">
          <p className="m-0">
            <Trans>
              Sent to {provider} {when}:
            </Trans>
          </p>
          <ul className="m-0 pl-5">
            {texts.sends.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {use.extras.length > 0 && (
            <div className="flex flex-col">
              <p className="m-0">
                <Trans>Also sent, if ticked. More makes the suggestions better:</Trans>
              </p>
              {use.extras.map((extra) => (
                <Checkbox
                  key={extra}
                  isSelected={allowed.includes(extra)}
                  onChange={(on) =>
                    setAllowed((current) =>
                      use.extras.filter((name) => (name === extra ? on : current.includes(name))),
                    )
                  }
                >
                  {texts.extras[extra] ?? extra}
                </Checkbox>
              ))}
            </div>
          )}
          <p className="m-0 text-muted">{texts.notSent}</p>
          {preset?.trainingWarning === true && (
            <Alert tone="warning">
              <Trans>This provider’s free models may use requests for training.</Trans>
            </Alert>
          )}
        </div>
      </ConfirmDialog>
    </div>
  );
}

/** What more a question about the farm may send: each its own consent, off until someone gives it. */
function QuestionConsents({
  farm,
  connection,
}: {
  farm: SettingsBody['farm'];
  connection: Connection | undefined;
}) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const queryClient = useQueryClient();
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const texts: Record<(typeof QUESTION_CONSENT_KEYS)[number], { label: string; sends: string }> = {
    questionsSendLog: {
      label: t`Also send the printer’s log`,
      sends: t`When someone asks about a printer that stopped: up to 80 lines from the end of Klipper’s log. The farm removes the printer’s configuration, commands, addresses, file names and keys, but text a macro wrote may remain.`,
    },
    questionsAllowPhotos: {
      label: t`Allow photos in questions`,
      sends: t`A photo a person attaches, or a picture from the printer’s camera that a person has looked at and attached. People or the room may be in it.`,
    },
  };

  async function change(key: (typeof QUESTION_CONSENT_KEYS)[number], on: boolean) {
    setError(null);
    setSaving(true);
    try {
      const result = await save.farm({ [key]: on ? 'on' : 'off' });
      if (!result.ok) setError(result.error ?? t`The server did not save the choice.`);
      void queryClient.invalidateQueries({ queryKey: QUESTION_USES_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {QUESTION_CONSENT_KEYS.map((key) => (
        <div key={key}>
          <Checkbox
            isSelected={farm[key] === 'on'}
            isDisabled={saving}
            onChange={(on) => void change(key, on)}
            aria-describedby={`${id}-${key}`}
          >
            {texts[key].label}
          </Checkbox>
          <p id={`${id}-${key}`} className="m-0 pl-7 text-meta text-muted">
            {texts[key].sends}
            {key === 'questionsAllowPhotos' && connection?.acceptsImages === false && (
              <>
                {' '}
                <Trans>
                  The connection chosen above does not take images, so none can be sent.
                </Trans>
              </>
            )}
          </p>
        </div>
      ))}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

/**
 * How commands in the bot are understood (bot commands spec, "The switch"): **Smart** is saved only
 * after the model showed that it can call tools.
 */
function CommandsMode({
  mode,
  connection,
  presets,
}: {
  mode: SettingsBody['farm']['commandsMode'];
  connection: Connection | undefined;
  presets: Preset[];
}) {
  const { t } = useLingui();
  const api = useApi();
  const save = useSaveSettings();
  const failureText = useAiFailureText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (connection === undefined) return null;
  const { id, model } = connection;
  const checked =
    presets.find((preset) => preset.id === connection.preset)?.commandModels[mode] ?? [];

  /** Why the model cannot serve the smart mode; null when it can. */
  async function toolsFail(): Promise<string | null> {
    const { data, error: failure } = await api.POST(
      '/api/settings/ai-connections/{id}/check-tools',
      { params: { path: { id } } },
    );
    if (data === undefined) return errorMessage(failure) ?? t`The check failed.`;
    if (data.ok) return null;
    if (data.reason === 'bad_answer') return t`it answers, but does not call tools.`;
    return `${failureText(data.reason ?? 'unreachable')}. ${data.message ?? ''}`.trim();
  }

  async function choose(next: typeof mode) {
    if (busy || next === mode) return;
    setError(null);
    setBusy(true);
    try {
      const why = next === 'smart' ? await toolsFail() : null;
      if (why !== null) {
        setError(
          t`${model} did not pass the check for the Smart mode, so commands stay on Simple: ${why}`,
        );
        return;
      }
      const result = await save.farm({ commandsMode: next });
      if (!result.ok) setError(result.error ?? t`The server did not save the choice.`);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <ChoiceCards
        label={t`How commands are understood`}
        value={mode}
        columns={2}
        options={[
          {
            id: 'simple',
            label: t`Simple`,
            description: t`Cheap. Does what the message names: “pause Tiger”. Fine with small models, such as Claude Haiku 5.5.`,
          },
          {
            id: 'smart',
            label: t`Smart`,
            description: t`Looks around the farm first: “pause everything that prints PETG”. Much more expensive. Use it only with a strong model, such as Claude Sonnet 5.6 or Claude Opus 5.6.`,
          },
        ]}
        onChange={(next) => void choose(next)}
      />
      {busy && (
        <p role="status" className="m-0 text-meta text-muted">
          <Trans>Checking {model}…</Trans>
        </p>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
      {!checked.includes(model) && (
        <Alert tone="warning">
          {mode === 'smart' ? (
            <Trans>
              Nobody has checked {model} for the Smart mode. It may misread commands; nothing
              happens until a person presses the button.
            </Trans>
          ) : (
            <Trans>
              Nobody has checked {model} for the Simple mode. It may misread commands; nothing
              happens until a person presses the button.
            </Trans>
          )}
          {checked.length > 0 && (
            <>
              {' '}
              <Trans>Checked: {checked.join(', ')}.</Trans>
            </>
          )}
        </Alert>
      )}
    </div>
  );
}

/** How many questions people may ask: each one may cost money at the provider. */
function QuestionLimits({ farm }: { farm: SettingsBody['farm'] }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');
  const changes: FarmSettingsChanges = {};
  for (const key of QUESTION_LIMIT_KEYS) if (draft[key] !== farm[key]) changes[key] = draft[key];
  const field = (
    key: (typeof QUESTION_LIMIT_KEYS)[number],
    label: string,
    help: string,
    [more, less]: [string, string] = [t`One question more`, t`One question less`],
  ) => (
    <NumberField
      label={label}
      value={draft[key]}
      onChange={(value) => {
        setDraft((previous) => ({ ...previous, [key]: value }));
        setState('idle');
      }}
      {...bounds(key)}
      incrementLabel={more}
      decrementLabel={less}
      description={help}
    />
  );
  return (
    <SettingsForm
      label={t`Question limits`}
      submitLabel={t`Save the limits`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={async () => {
        setState('pending');
        const result = await runSave(() => save.farm(changes));
        setState(result);
        return result === 'saved';
      }}
    >
      <FieldGroup legend={t`Question limits`}>
        {field(
          'questionsPerPersonHour',
          t`Questions a person may ask in an hour`,
          t`In the bot and in Help together. Then the farm says when to ask again.`,
        )}
        {field(
          'questionsPerFarmDay',
          t`Questions the whole farm may ask in 24 hours`,
          t`For everyone together. Caps what the provider may charge.`,
        )}
        {field(
          'smartCommandsPerFarmDay',
          t`Smart commands the whole farm may give in 24 hours`,
          t`Commands in the Smart mode cost the most. Over this number the farm reads them the simple way.`,
          [t`One command more`, t`One command less`],
        )}
      </FieldGroup>
    </SettingsForm>
  );
}

interface Draft {
  presetId: string;
  baseUrl: string;
  key: string;
  model: string;
  name: string;
  acceptsImages: boolean;
  /** The last day the key is valid, "YYYY-MM-DD"; empty for none. */
  keyValidUntil: string;
}

const EMPTY: Draft = {
  presetId: 'kilo',
  baseUrl: '',
  key: '',
  keyValidUntil: '',
  model: '',
  name: '',
  acceptsImages: false,
};

/** Adds a connection: a preset tile, the key, a model from the provider's list, then a check. */
function AddConnectionDialog({
  isOpen,
  presets,
  onClose,
  onAdded,
}: {
  isOpen: boolean;
  presets: Preset[];
  onClose: () => void;
  onAdded: (id: string, check: { ok: boolean; text: string }) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const failureText = useAiFailureText();
  const runCheck = useCheck();
  const presetLabel = usePresetLabel();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [models, setModels] = useState<Model[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDraft({ ...EMPTY, presetId: presets[0]?.id ?? EMPTY.presetId });
    setModels(null);
    setError(null);
  }, [isOpen, presets]);

  const preset = presets.find((entry) => entry.id === draft.presetId);
  if (preset === undefined) return null;
  const change = (next: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...next }));
  const address = preset.editableAddress ? draft.baseUrl.trim() || (preset.baseUrl ?? '') : null;
  const label = presetLabel(preset, preset.id);
  const name = draft.name.trim() || `${draft.model.trim()} (${label})`;

  async function loadModels() {
    if (preset === undefined) return;
    setLoadingModels(true);
    setError(null);
    try {
      const {
        data,
        error: failure,
        response,
      } = await api.POST('/api/settings/ai-models', {
        body: {
          preset: preset.id,
          ...(address === null || address === '' ? {} : { baseUrl: address }),
          ...(draft.key.trim() === '' ? {} : { key: draft.key.trim() }),
        },
      });
      if (data !== undefined) {
        setModels(data.models);
        return;
      }
      const reason =
        response.status === 502 && failure !== undefined && 'reason' in failure
          ? failureText(failure.reason)
          : (errorMessage(failure) ?? t`The provider did not list its models.`);
      setError(reason);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setLoadingModels(false);
    }
  }

  async function add() {
    if (preset === undefined) return;
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.POST('/api/settings/ai-connections', {
        body: {
          name,
          preset: preset.id,
          model: draft.model.trim(),
          acceptsImages: draft.acceptsImages,
          ...(address === null || address === '' ? {} : { baseUrl: address }),
          ...(draft.key.trim() === ''
            ? {}
            : {
                key: draft.key.trim(),
                ...(draft.keyValidUntil === '' ? {} : { keyValidUntil: draft.keyValidUntil }),
              }),
        },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not add the connection.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: AI_KEY });
      onAdded(data.id, await runCheck(data.id));
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const options = [
    ...preset.checkedModels.filter((id) => !(models ?? []).some((model) => model.id === id)),
    ...(models ?? []).map((model) => model.id),
  ].map((id) => ({ id, label: id }));
  const checkedModels = preset.checkedModels.join(', ');
  const keyMissing = preset.needsKey && draft.key.trim() === '';
  const ready = draft.model.trim() !== '' && !keyMissing && address !== '';

  return (
    <Modal
      title={t`Add an AI connection`}
      isOpen={isOpen}
      wide
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void add();
        }}
      >
        <ChoiceCards
          label={t`Provider`}
          columns={2}
          value={draft.presetId}
          onChange={(presetId) => {
            change({ presetId, model: '', baseUrl: '' });
            setModels(null);
          }}
          options={presets.map((entry) => ({
            id: entry.id,
            label: presetLabel(entry, entry.id),
            ...(entry.needsKey ? {} : { description: t`No key needed` }),
          }))}
        />
        {preset.editableAddress && (
          <TextField
            label={t`Address`}
            value={draft.baseUrl}
            onChange={(baseUrl) => change({ baseUrl })}
            placeholder={preset.baseUrl ?? 'http://192.168.1.40:11434/v1'}
            description={t`The base address of an OpenAI-compatible API.`}
            isRequired={preset.baseUrl === null}
          />
        )}
        {(preset.needsKey || preset.editableAddress) && (
          <div className="flex flex-col gap-1">
            <TextField
              label={t`Key`}
              type="password"
              autoComplete="off"
              value={draft.key}
              onChange={(key) => change({ key })}
              isRequired={preset.needsKey}
              description={t`Stored encrypted and never shown again.`}
            />
            {preset.keyUrl !== null && (
              <a
                href={preset.keyUrl}
                target="_blank"
                rel="noreferrer"
                className={`${TEXT_LINK} text-meta`}
              >
                <Trans>Where to get a key</Trans>
              </a>
            )}
          </div>
        )}
        {(preset.needsKey || preset.editableAddress) && (
          <KeyValidUntilField
            value={draft.keyValidUntil}
            onChange={(keyValidUntil) => change({ keyValidUntil })}
          />
        )}
        <div className="flex flex-col gap-2">
          <ComboBox
            label={t`Model`}
            value={draft.model}
            onChange={(model) => {
              const listed = models?.find((entry) => entry.id === model);
              change({ model, acceptsImages: listed?.acceptsImages ?? draft.acceptsImages });
            }}
            options={options}
            optionsLabel={t`Models of ${label}`}
            footer={t`A model that is not listed can be typed.`}
            mono
            isRequired
            {...(checkedModels === ''
              ? {}
              : { description: t`Checked on colour suggestions: ${checkedModels}` })}
          />
          <Button
            className="self-start"
            isPending={loadingModels}
            isDisabled={keyMissing}
            onPress={() => void loadModels()}
          >
            {!loadingModels && <Renew size={16} aria-hidden="true" />}
            <Trans>Load the model list</Trans>
          </Button>
        </div>
        <Checkbox
          isSelected={draft.acceptsImages}
          onChange={(acceptsImages) => change({ acceptsImages })}
        >
          <Trans>Accepts images</Trans>
        </Checkbox>
        <TextField
          label={t`Name`}
          value={draft.name}
          onChange={(value) => change({ name: value })}
          placeholder={name}
        />
        {preset.trainingWarning && (
          <Alert tone="warning">
            <Trans>This provider’s free models may use requests for training.</Trans>
          </Alert>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={!ready}>
            <Trans>Add and check</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The optional last day of a key, as the provider shows it (AI key expiry spec). */
function KeyValidUntilField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  return (
    <TextField
      label={t`Key valid until`}
      type="date"
      value={value}
      onChange={onChange}
      description={t`Optional. The farm reminds you a month and a week before. Leave it empty for a key that does not expire.`}
    />
  );
}

/**
 * A new key for a connection, with the date it is valid until (AI key expiry spec): the connection
 * keeps its name, model and uses, and is checked at once.
 */
function ReplaceKeyDialog({
  connection,
  preset,
  isOpen,
  onClose,
  onReplaced,
}: {
  connection: Connection;
  preset: Preset | undefined;
  isOpen: boolean;
  onClose: () => void;
  onReplaced: (check: { ok: boolean; text: string }) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const runCheck = useCheck();
  const [key, setKey] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setKey('');
    setValidUntil('');
    setError(null);
  }, [isOpen]);

  async function replace() {
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.PATCH('/api/settings/ai-connections/{id}', {
        params: { path: { id: connection.id } },
        body: { key: key.trim(), keyValidUntil: validUntil === '' ? null : validUntil },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not save the key.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: AI_KEY });
      onReplaced(await runCheck(connection.id));
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`Replace key: ${connection.name}`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (key.trim() !== '') void replace();
        }}
      >
        <div className="flex flex-col gap-1">
          <TextField
            label={t`Key`}
            type="password"
            autoComplete="off"
            value={key}
            onChange={setKey}
            isRequired
            description={t`The connection keeps its model and the uses that picked it.`}
          />
          {preset?.keyUrl != null && (
            <a
              href={preset.keyUrl}
              target="_blank"
              rel="noreferrer"
              className={`${TEXT_LINK} text-meta`}
            >
              <Trans>Where to get a key</Trans>
            </a>
          )}
        </div>
        <KeyValidUntilField value={validUntil} onChange={setValidUntil} />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={key.trim() === ''}>
            <Trans>Replace and check</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
