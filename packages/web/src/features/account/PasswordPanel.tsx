import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { IDENTITIES_KEY, identitiesQuery } from './identities.ts';

const MIN_PASSWORD = 8;

type Outcome =
  | { kind: 'changed'; endedOthers: boolean }
  | { kind: 'set' }
  | { kind: 'refused'; message: string }
  | { kind: 'unreachable' };

/**
 * The signed-in person's own password: the current one, the new one twice, and whether to sign out
 * every other browser (spec 6.3a). The browser it is changed from stays signed in, and API tokens
 * are never touched. A person whom signing in with Google created has no password yet and sets a
 * first one without a current one (Google spec 5.7).
 */
export function PasswordPanel() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  // Until the server says otherwise the account has a password, as almost every one does.
  const first = useQuery(identitiesQuery(api)).data?.password === false;
  const hintId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [endOthers, setEndOthers] = useState(true);
  const [wrongCurrent, setWrongCurrent] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, setPending] = useState(false);
  const unsaved = useUnsavedChanges({
    isDirty: current !== '' || next !== '' || repeat !== '',
    onSave: submit,
    formRef,
  });

  async function submit(): Promise<boolean> {
    setPending(true);
    setOutcome(null);
    setWrongCurrent(null);
    try {
      const { response, error } = await api.POST('/api/auth/password', {
        // A first password leaves other sessions alone: they never used one.
        body: first
          ? { newPassword: next, endOtherSessions: false }
          : { currentPassword: current, newPassword: next, endOtherSessions: endOthers },
      });
      if (!response.ok) {
        const message = errorMessage(error) ?? t`The server did not change the password.`;
        // Too many wrong current passwords lock the check for a while; the wait shows at the field.
        if (error?.code === 'wrong_current_password' || error?.code === 'too_many_attempts') {
          setWrongCurrent(message);
        } else setOutcome({ kind: 'refused', message });
        return false;
      }
      setCurrent('');
      setNext('');
      setRepeat('');
      setOutcome(first ? { kind: 'set' } : { kind: 'changed', endedOthers: endOthers });
      if (first) await queryClient.invalidateQueries({ queryKey: IDENTITIES_KEY });
      return true;
    } catch {
      setOutcome({ kind: 'unreachable' });
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Form
        ref={formRef}
        aria-label={
          first ? t`Set a password` : t({ context: 'form name', message: 'Change password' })
        }
        className="flex max-w-[40rem] flex-col gap-6"
        validationErrors={wrongCurrent === null ? {} : { currentPassword: wrongCurrent }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-4">
          {first ? (
            <p className="m-0 max-w-prose text-muted">
              <Trans>
                Your account has no password yet, so you sign in with Google. With a password you
                can also sign in without it.
              </Trans>
            </p>
          ) : (
            <TextField
              label={t`Current password`}
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              isRequired
              value={current}
              onChange={(value) => {
                setCurrent(value);
                setWrongCurrent(null);
              }}
              validate={(value) => (value === '' ? t`Enter your current password.` : null)}
            />
          )}
          <TextField
            label={t`New password`}
            name="newPassword"
            type="password"
            autoComplete="new-password"
            isRequired
            description={t`At least 8 characters.`}
            value={next}
            onChange={setNext}
            validate={(value) =>
              value.length < MIN_PASSWORD ? t`Use at least 8 characters.` : null
            }
          />
          <TextField
            label={t`Repeat the new password`}
            name="repeatPassword"
            type="password"
            autoComplete="new-password"
            isRequired
            value={repeat}
            onChange={setRepeat}
            validate={(value) => (value !== next ? t`The new passwords do not match.` : null)}
          />
          {!first && (
            <div className="flex flex-col">
              <Checkbox isSelected={endOthers} onChange={setEndOthers} aria-describedby={hintId}>
                <Trans>Sign out everywhere else</Trans>
              </Checkbox>
              <p id={hintId} className="m-0 max-w-prose text-meta text-muted">
                <Trans>
                  Other browsers and devices where you are signed in will ask for the new password.
                  This one stays signed in, and API tokens keep working.
                </Trans>
              </p>
            </div>
          )}
        </div>
        <div className="flex flex-col items-start gap-3">
          <Button type="submit" variant="brass" isPending={pending}>
            {first ? <Trans>Set a password</Trans> : <Trans>Change password</Trans>}
          </Button>
          {outcome?.kind === 'changed' && (
            <Alert tone="info">
              {outcome.endedOthers ? (
                <Trans>Password changed. Other browsers and devices are signed out.</Trans>
              ) : (
                <Trans>Password changed.</Trans>
              )}
            </Alert>
          )}
          {outcome?.kind === 'set' && (
            <Alert tone="info">
              <Trans>Password set.</Trans>
            </Alert>
          )}
          {outcome?.kind === 'refused' && <Alert tone="error">{outcome.message}</Alert>}
          {outcome?.kind === 'unreachable' && (
            <Alert tone="error">{t`Could not reach the server. Try again in a moment.`}</Alert>
          )}
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}
