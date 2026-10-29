import { Trans, useLingui } from '@lingui/react/macro';
import { type FormEvent, type ReactNode, useRef } from 'react';
import type { SaveResult } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';

export type SaveState = 'idle' | 'pending' | 'saved' | { error: string | null } | 'unreachable';

/** Runs a save and reports how it went, for `SettingsForm`. */
export async function runSave(save: () => Promise<SaveResult>): Promise<SaveState> {
  try {
    const result = await save();
    return result.ok ? 'saved' : { error: result.error };
  } catch {
    return 'unreachable';
  }
}

export interface SettingsFormProps {
  label: string;
  submitLabel: string;
  state: SaveState;
  /** Whether the settings differ from the stored ones. */
  isDirty: boolean;
  /** Saves and resolves to whether it worked; `state` shows how it went. */
  onSave: () => Promise<boolean>;
  children: ReactNode;
  /** Room for settings side by side, such as one for a computer and one for a phone. */
  wide?: boolean;
}

/**
 * A column of settings with one save button, and what came of the last save. Leaving it with
 * unsaved changes asks first.
 */
export function SettingsForm({
  label,
  submitLabel,
  state,
  isDirty,
  onSave,
  children,
  wide = false,
}: SettingsFormProps) {
  const { t } = useLingui();
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({ isDirty, onSave, formRef });
  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave();
  }
  return (
    <>
      <form
        ref={formRef}
        aria-label={label}
        onSubmit={submit}
        className={`flex ${wide ? 'max-w-[62.5rem]' : 'max-w-[40rem]'} flex-col gap-6`}
      >
        {children}
        <div className="flex flex-col items-start gap-3">
          <Button type="submit" variant="brass" isPending={state === 'pending'}>
            {submitLabel}
          </Button>
          {state === 'saved' && (
            <Alert tone="info">
              <Trans>Saved.</Trans>
            </Alert>
          )}
          {state === 'unreachable' && (
            <Alert tone="error">{t`Could not reach the server. Try again in a moment.`}</Alert>
          )}
          {typeof state === 'object' && (
            <Alert tone="error">
              <Trans>The server did not save the settings.</Trans>
              {state.error !== null && <> {state.error}</>}
            </Alert>
          )}
        </div>
      </form>
      {unsaved.dialog}
    </>
  );
}
