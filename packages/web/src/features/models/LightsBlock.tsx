import { Add, Edit, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries, useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useApi } from '../../app/api.ts';
import {
  type CandidateSource,
  KIND_PARAMS,
  type LightDescriptor,
  type LightOwner,
  lightCandidatesQuery,
  lightDescriptorsQuery,
  useLightSaves,
} from '../../app/lightDescriptors.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { LightFields } from '../settings/LightFields.tsx';
import {
  camerasOf,
  type DraftProblems,
  draftOf,
  hasProblems,
  type LightDefaults,
  type LightDraft,
  newDraft,
  paramsOf,
  problemsOf,
  tuningOf,
} from '../settings/lightDraft.ts';
import { useKindNames } from '../settings/lightTexts.ts';

export type { LightDefaults };

/** A level above the owner whose lights the owner inherits. */
export interface LightsAbove {
  kind: 'model' | 'profile';
  id: string;
}

export interface LightsBlockProps {
  /** Whose lights these are; they are saved here as a whole ordered list. */
  owner: LightOwner;
  /** Whose candidates the form offers: the printer's own, or any printer of the model. */
  candidates: CandidateSource;
  /** The printer's cameras; without them (a model, a profile) the cameras are typed as names. */
  cameras?: readonly string[] | undefined;
  /** The levels above the owner, nearest first; a profile or a printer can switch a light of one off. */
  above?: readonly LightsAbove[];
  /** What a light with no value of its own follows. */
  follows: LightDefaults;
}

/** What a light is made of, in a line: its kind and its names or address. */
function useSummary() {
  const kindNames = useKindNames();
  return (light: LightDescriptor) => ({
    kind: kindNames[light.kind],
    params: KIND_PARAMS[light.kind].map((key) => light.params[key] ?? '').join(' / '),
  });
}

/**
 * The lights described on a printer model, a printer profile or a printer (camera light spec,
 * sections 2 and 7), with a form to add or change one. Every change is saved at once as the whole
 * ordered list. Only with `lights.manage`: it chooses the names and addresses the server calls.
 */
export function LightsBlock(props: LightsBlockProps) {
  const me = useMe().data;
  if (me == null || !can(me, 'lights.manage')) return null;
  return <LightsList {...props} />;
}

function LightsList({ owner, candidates, cameras, above = [], follows }: LightsBlockProps) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const saves = useLightSaves();
  const summary = useSummary();
  const titleId = useId();
  const own = useQuery(lightDescriptorsQuery(api, owner));
  const aboves = useQueries({ queries: above.map((level) => lightDescriptorsQuery(api, level)) });
  /** Which light is in the form: its place in the list, or null for a new one. */
  const [editing, setEditing] = useState<{ index: number | null } | null>(null);
  const [draft, setDraft] = useState<LightDraft>(newDraft);
  const [problems, setProblems] = useState<DraftProblems | null>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const group = useRef<HTMLFieldSetElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  /** Counts the saves that were refused, so focus goes to the first field with a problem. */
  const [refused, setRefused] = useState(0);
  useEffect(() => {
    if (refused > 0) group.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);
  // Closing the form hands focus back to the button that opened it.
  const formOpen = editing !== null;
  useEffect(() => {
    if (wasEditing.current && !formOpen) addButton.current?.focus();
    wasEditing.current = formOpen;
  }, [formOpen]);
  const found = useQuery({ ...lightCandidatesQuery(api, candidates), enabled: editing !== null });
  const reported = found.data ?? (found.isError ? null : undefined);

  const lights = own.data;
  const description =
    owner.kind === 'model'
      ? t`Every printer of this model has these lights. A profile or a printer can replace one.`
      : owner.kind === 'profile'
        ? t`Every printer with this profile has these lights, besides those of the model. A printer can replace one.`
        : t`This printer’s own lights, besides those of its model and its profile.`;

  function open(index: number | null, from: LightDraft) {
    setEditing({ index });
    setDraft(from);
    setProblems(null);
    setAddressError(null);
    setError(null);
  }

  function close() {
    setEditing(null);
    setProblems(null);
    setAddressError(null);
    setError(null);
  }

  /** Saves the list as it should be and tells how it went; the list on the page follows the answer. */
  async function put(next: LightDescriptor[]): Promise<boolean> {
    setPending(true);
    setError(null);
    setAddressError(null);
    try {
      const result = await saves.saveDescriptors(owner, next);
      if (result.ok) return true;
      if (result.code === 'light_address_refused') setAddressError(result.error);
      else setError(result.error ?? t`The server did not accept the lights. Check the fields.`);
      return false;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
  }

  async function save() {
    if (lights === undefined || editing === null) return;
    const name = draft.name.trim();
    const clash = lights.some(
      (light, index) => index !== editing.index && light.name.toLowerCase() === name.toLowerCase(),
    );
    const base = problemsOf(draft);
    const found: DraftProblems = clash && base.name === null ? { ...base, name: 'taken' } : base;
    setProblems(found);
    if (hasProblems(found)) {
      setRefused((count) => count + 1);
      return;
    }
    const previous = editing.index === null ? undefined : lights[editing.index];
    const light: LightDescriptor = {
      name,
      kind: draft.kind,
      params: paramsOf(draft),
      cameras: camerasOf(draft, cameras !== undefined),
      disabled: previous?.disabled ?? false,
      tuning: tuningOf(draft, follows),
    };
    const next =
      editing.index === null
        ? [...lights, light]
        : lights.map((existing, index) => (index === editing.index ? light : existing));
    if (await put(next)) close();
  }

  /** Enter in a field saves the light, not the dialog the block sits in. */
  function enter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    if (!(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    void save();
  }

  // What the levels above give, from the farthest to the nearest: a nearer light of the same name
  // replaces one, and `disabled` takes it away.
  const inherited = new Map<string, { light: LightDescriptor; from: LightsAbove['kind'] }>();
  for (let index = above.length - 1; index >= 0; index--) {
    const level = above[index];
    for (const light of aboves[index]?.data ?? []) {
      if (level === undefined) continue;
      if (light.disabled) inherited.delete(light.name);
      else inherited.set(light.name, { light, from: level.kind });
    }
  }
  const switchedOff = (name: string) =>
    lights?.some((light) => light.name === name && light.disabled) === true;
  const replaced = (name: string) =>
    lights?.some((light) => light.name === name && !light.disabled) === true;
  const hidden = new Set(
    (lights ?? [])
      .filter((light) => light.disabled && inherited.has(light.name))
      .map((light) => light.name),
  );
  /** The owner's own lights that its list shows; a light switched off from above shows with that one. */
  const shown = (lights ?? []).flatMap((light, index) =>
    hidden.has(light.name) ? [] : [{ light, index }],
  );

  async function switchOff(light: LightDescriptor) {
    if (lights === undefined) return;
    await put([...lights.filter((one) => one.name !== light.name), { ...light, disabled: true }]);
  }

  async function switchOn(name: string) {
    if (lights === undefined) return;
    await put(lights.filter((one) => one.name !== name));
  }

  const editedName = editing?.index == null ? '' : (lights?.[editing.index]?.name ?? '');
  const title =
    editing === null ? '' : editing.index === null ? t`Add a light` : t`Change ${editedName}`;
  const deletedName = deleting === null ? '' : (lights?.[deleting]?.name ?? '');
  const fromNames = { model: t`Lights from the model`, profile: t`Lights from the profile` };

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="m-0 font-semibold text-heading">
          <Trans>Lights</Trans>
        </h3>
        <p className="m-0 max-w-prose text-meta text-muted">{description}</p>
      </div>

      {lights === undefined ? (
        <p role={own.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {own.isError ? (
            <Trans>Could not load the lights.</Trans>
          ) : (
            <Trans>Loading the lights…</Trans>
          )}
        </p>
      ) : (
        <>
          {shown.length > 0 && (
            <ul aria-label={t`Lights`} className="m-0 flex list-none flex-col gap-1 p-0">
              {shown.map(({ light, index }) => {
                const line = summary(light);
                const name = light.name;
                const cameraList = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
                  light.cameras,
                );
                return (
                  <li
                    key={light.name}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold text-text">{name}</span>
                        <span className="text-meta text-muted">{line.kind}</span>
                        <span className="mono text-meta text-text">{line.params}</span>
                        {light.disabled && (
                          <span className="text-meta text-muted">
                            <Trans>Switched off here</Trans>
                          </span>
                        )}
                      </span>
                      <span className="text-meta text-muted">
                        {light.cameras.length === 0
                          ? t`Lights every camera`
                          : t`Lights ${cameraList}`}
                      </span>
                    </div>
                    <div className="flex items-center">
                      <Button
                        variant="quiet"
                        aria-label={t`Edit ${name}`}
                        onPress={() => open(index, draftOf(light))}
                      >
                        <Edit size={16} aria-hidden="true" />
                        <Trans>Edit</Trans>
                      </Button>
                      <Button
                        variant="quietDanger"
                        size="icon"
                        aria-label={t`Delete ${name}`}
                        onPress={() => setDeleting(index)}
                      >
                        <TrashCan size={16} aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {(['profile', 'model'] as const).map((source) => {
            const entries = [...inherited.values()].filter((entry) => entry.from === source);
            if (entries.length === 0) return null;
            return (
              <ul
                key={source}
                aria-label={fromNames[source]}
                className="m-0 flex list-none flex-col gap-1 p-0"
              >
                {entries.map(({ light }) => {
                  const line = summary(light);
                  const name = light.name;
                  return (
                    <li
                      key={name}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                    >
                      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold text-text">{name}</span>
                        <span className="text-meta text-muted">{line.kind}</span>
                        <span className="mono text-meta text-text">{line.params}</span>
                        <span className="text-meta text-muted">
                          {source === 'model' ? t`From the model` : t`From the profile`}
                        </span>
                      </span>
                      {replaced(name) ? (
                        <span className="text-meta text-muted">
                          <Trans>Replaced here</Trans>
                        </span>
                      ) : switchedOff(name) ? (
                        <span className="flex flex-wrap items-center gap-x-3">
                          <span className="text-meta text-muted">
                            <Trans>Switched off here</Trans>
                          </span>
                          <Button
                            variant="quiet"
                            aria-label={t`Switch on ${name}`}
                            isPending={pending}
                            onPress={() => void switchOn(name)}
                          >
                            <Trans>Switch on</Trans>
                          </Button>
                        </span>
                      ) : (
                        <Button
                          variant="quiet"
                          aria-label={t`Switch off ${name}`}
                          isPending={pending}
                          onPress={() => void switchOff(light)}
                        >
                          <Trans>Switch off</Trans>
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            );
          })}

          {shown.length === 0 && inherited.size === 0 && editing === null && (
            <p className="m-0 text-muted">
              <Trans>No lights described here yet.</Trans>
            </p>
          )}

          {editing === null ? (
            <Button
              ref={addButton}
              variant="plain"
              className="self-start"
              onPress={() => open(null, newDraft())}
            >
              <Add size={16} aria-hidden="true" />
              <Trans>Add a light</Trans>
            </Button>
          ) : (
            // Not a form of its own: a dialog's form holds it, and a form cannot hold a form.
            <fieldset
              ref={group}
              aria-label={title}
              onKeyDown={enter}
              className="m-0 flex min-w-0 flex-col gap-4 rounded-surface border border-rule p-4"
            >
              <h4 className="m-0 font-semibold text-heading">{title}</h4>
              <LightFields
                autoFocus
                draft={draft}
                onChange={(next) => {
                  setDraft(next);
                  setAddressError(null);
                }}
                candidates={reported}
                reportedBy={candidates.kind}
                problems={problems}
                addressError={addressError}
                {...(owner.kind === 'model'
                  ? { nameHint: t`Profiles and printers use this name.` }
                  : {})}
                cameras={
                  cameras === undefined ? { picked: false } : { picked: true, names: cameras }
                }
                follows={follows}
                whose="printer"
              />
              {error !== null && <Alert tone="error">{error}</Alert>}
              <div className="flex flex-wrap justify-end gap-2">
                <Button onPress={close}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button variant="brass" isPending={pending} onPress={() => void save()}>
                  <Trans>Save light</Trans>
                </Button>
              </div>
            </fieldset>
          )}
          {editing === null && error !== null && <Alert tone="error">{error}</Alert>}
        </>
      )}

      <ConfirmDialog
        title={t`Delete ${deletedName}?`}
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        confirmLabel={t`Delete light`}
        confirmIcon={TrashCan}
        onConfirm={async () => {
          if (lights === undefined || deleting === null) return null;
          const result = await saves.saveDescriptors(
            owner,
            lights.filter((_light, index) => index !== deleting),
          );
          return result.ok ? null : (result.error ?? t`The server did not accept the lights.`);
        }}
      >
        <Trans>The printers that get this light from here will no longer have it.</Trans>
      </ConfirmDialog>
    </section>
  );
}
