import { Trans, useLingui } from '@lingui/react/macro';
import {
  builtinRole,
  isRoleName,
  LANGUAGES,
  type Labels,
  type Language,
} from '@plastic-barrel/core';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { AUTONYMS } from '../../app/LanguageSwitch.tsx';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { useRoles } from './labels.ts';
import { machineNameFromLabel } from './machineName.ts';
import type { Role } from './queries.ts';
import { useCreateRole, useSaveRole } from './roleActions.ts';

const MAX_LABEL = 80;

type Draft = Record<Language, string>;

function draftOf(labels: Labels): Draft {
  return Object.fromEntries(
    LANGUAGES.map((language) => [language, labels[language] ?? '']),
  ) as Draft;
}

/** The labels to store: trimmed, and an empty input means "use the default", so it is left out. */
function labelsOf(draft: Draft): Labels {
  const labels: Labels = {};
  for (const language of LANGUAGES) {
    const text = draft[language].trim();
    if (text !== '') labels[language] = text;
  }
  return labels;
}

/**
 * Creates a role or edits the labels of one. A new role has a machine name that follows the first
 * label until the owner types in it; an existing role shows its machine name as text, because it
 * never changes. Permissions are ticked in the table, not here.
 */
export function RoleDialog({ role, onDone }: { role: Role | null; onDone: () => void }) {
  const { t } = useLingui();
  const save = useSaveRole();
  const create = useCreateRole();
  const roles = useRoles().data ?? [];
  const [draft, setDraft] = useState<Draft>(() => draftOf(role?.labels ?? {}));
  const [typedName, setTypedName] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noLabel, setNoLabel] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const labels = labelsOf(draft);
  const first = LANGUAGES.find((language) => draft[language].trim() !== '');
  const followed = first === undefined ? '' : machineNameFromLabel(draft[first]);
  const name = typedName ?? followed;

  function nameProblem(value: string): string | null {
    if (role !== null) return null;
    if (value === '') {
      return first === undefined ? null : t`Enter a machine name made of letters, digits and _.`;
    }
    if (!isRoleName(value)) {
      return t`Start with a letter; use a-z, 0-9 and _, up to 32 characters.`;
    }
    return roles.some((item) => item.name === value)
      ? t`This machine name is already taken.`
      : null;
  }
  const problem = nameProblem(name);

  const unsaved = useUnsavedChanges({
    isDirty:
      role === null
        ? first !== undefined || typedName !== null
        : differs(labels, labelsOf(draftOf(role.labels))),
    onSave: submit,
    formRef,
  });

  /** Saves the role; resolves to whether the server took it. */
  async function submit(): Promise<boolean> {
    if (role === null && first === undefined) {
      setNoLabel(true);
      return false;
    }
    if (problem !== null) return false;
    setPending(true);
    setError(null);
    const failure = role === null ? await create(name, labels) : await save(role.name, { labels });
    setPending(false);
    if (failure !== null) setError(failure);
    return failure === null;
  }

  const builtin = role === null ? undefined : builtinRole(role.name);

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit().then((saved) => saved && onDone());
        }}
      >
        <FieldGroup
          legend={t`Name`}
          description={
            role === null
              ? t`At least one language is required.`
              : t`An empty language uses the default name.`
          }
        >
          {LANGUAGES.map((language, index) => (
            <TextField
              key={language}
              label={AUTONYMS[language]}
              name={`label-${language}`}
              autoFocus={index === 0}
              maxLength={MAX_LABEL}
              placeholder={builtin?.labels[language] ?? ''}
              value={draft[language]}
              onChange={(value) => {
                setNoLabel(false);
                setDraft((previous) => ({ ...previous, [language]: value }));
              }}
            />
          ))}
        </FieldGroup>
        {noLabel && first === undefined && (
          <p role="alert" className="m-0 text-meta text-err">
            <Trans>Add a name in at least one language.</Trans>
          </p>
        )}
        {role === null ? (
          <TextField
            label={t`Machine name`}
            name="name"
            maxLength={32}
            description={t`Fixed once the role is saved.`}
            value={name}
            onChange={(value) => setTypedName(value)}
            validationBehavior="aria"
            validate={nameProblem}
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            <span className="font-semibold text-heading text-text">
              <Trans>Machine name</Trans>
            </span>
            <span className="mono min-h-11 content-center">{role.name}</span>
            <span className="text-meta text-muted">
              <Trans>Fixed once the role is saved.</Trans>
            </span>
          </div>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={problem !== null}>
            {role === null ? <Trans>Add role</Trans> : <Trans>Save</Trans>}
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}
