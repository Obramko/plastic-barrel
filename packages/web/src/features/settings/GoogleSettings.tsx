import { CheckmarkOutline, CircleDash } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { isDomainList } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { SETTINGS_KEY, useSaveSettings, useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { GoogleChatSettings } from './GoogleChatSettings.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

const GOOGLE_KEY = [...SETTINGS_KEY, 'google'] as const;

type GoogleState =
  paths['/api/settings/google']['get']['responses'][200]['content']['application/json'];

/** The domains as the server keeps them: lower case, separated by commas without spaces. */
function normalDomains(typed: string): string {
  return typed
    .split(',')
    .map((domain) => domain.trim().toLowerCase())
    .filter((domain) => domain !== '')
    .join(',');
}

/** An address to paste into Google Cloud, read-only, with a button that copies it. */
function CopyField({
  label,
  copyLabel,
  value,
}: {
  label: string;
  copyLabel: string;
  value: string;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="font-medium text-meta text-muted">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <output
          aria-labelledby={labelId}
          className="field mono min-h-11 min-w-0 flex-1 basis-80 break-all px-3 py-2.5"
        >
          {value}
        </output>
        <CopyButton text={value} aria-label={copyLabel} />
      </div>
    </div>
  );
}

/**
 * Farm settings > External services > Google (Google spec 4.3): the addresses to register in Google
 * Cloud, sign-in with Google and Google Chat. The client secret and the service account key are
 * write-only: the page shows when each was saved, never the value.
 */
export function GoogleSettings() {
  const { t } = useLingui();
  const api = useApi();
  const google = useQuery({
    queryKey: GOOGLE_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/settings/google');
      if (data === undefined) throw new ApiError('GET /api/settings/google', response.status);
      return data;
    },
  });
  if (google.data === undefined) {
    return (
      <Section title={t`Addresses for Google Cloud`} divider={false}>
        <p role={google.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {google.isError ? (
            <Trans>Could not load the Google settings.</Trans>
          ) : (
            <Trans>Loading the Google settings…</Trans>
          )}
        </p>
      </Section>
    );
  }
  return <GoogleSettingsParts google={google.data} />;
}

function GoogleSettingsParts({ google }: { google: GoogleState }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const save = useSaveSettings();
  const publicUrl = useSettings().data?.farm.publicUrl ?? '';
  const [clientId, setClientId] = useState(google.clientId);
  const [newUsers, setNewUsers] = useState(google.newUsers === 'on');
  const [domains, setDomains] = useState(google.domains);
  const [secret, setSecret] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [state, setState] = useState<SaveState>('idle');

  const changes: Record<string, string> = {};
  if (clientId.trim() !== google.clientId) changes.googleClientId = clientId.trim();
  if ((newUsers ? 'on' : 'off') !== google.newUsers) {
    changes.googleNewUsers = newUsers ? 'on' : 'off';
  }
  if (normalDomains(domains) !== google.domains) changes.googleDomains = normalDomains(domains);
  const isDirty = Object.keys(changes).length > 0 || secret.trim() !== '';

  const stored = google.clientSecret;
  const configured = stored.configured;
  const typingSecret = !configured || replacing;

  /** Saves the farm settings that changed, then a typed secret; resolves to whether both went. */
  async function submit(): Promise<boolean> {
    setState('pending');
    if (Object.keys(changes).length > 0) {
      const result = await runSave(() => save.farm(changes));
      if (result !== 'saved') {
        setState(result);
        return false;
      }
    }
    if (secret.trim() !== '') {
      try {
        const { data, error } = await api.PUT('/api/settings/google/client-secret', {
          body: { value: secret.trim() },
        });
        if (data === undefined) {
          setState({ error: errorMessage(error) });
          return false;
        }
      } catch {
        setState('unreachable');
        return false;
      }
      setSecret('');
      setReplacing(false);
    }
    await queryClient.invalidateQueries({ queryKey: GOOGLE_KEY });
    setState('saved');
    return true;
  }

  async function removeSecret(): Promise<string | null> {
    const { data, error } = await api.DELETE('/api/settings/google/client-secret');
    if (data === undefined) return errorMessage(error) ?? t`The server did not remove the secret.`;
    await queryClient.invalidateQueries({ queryKey: GOOGLE_KEY });
    setReplacing(false);
    return null;
  }

  const missing = [
    ...(google.redirectUrl === null ? [t`the farm’s public address`] : []),
    ...(google.clientId === '' ? [t`the client ID`] : []),
    ...(configured ? [] : [t`the client secret`]),
  ].join(', ');
  const savedOn =
    stored.updatedAt === null
      ? null
      : dates.format(new Date(stored.updatedAt), { dateStyle: 'medium' });

  return (
    <>
      <Section title={t`Addresses for Google Cloud`} divider={false}>
        {google.redirectUrl === null || google.eventUrl === null ? (
          <p className="m-0 max-w-prose text-muted">
            <Trans>
              Set the farm’s public address first: these addresses are made from it. It is on the{' '}
              <Link to="/settings" className="text-brass-hi underline">
                General tab, under Public address
              </Link>
              .
            </Trans>
          </p>
        ) : (
          <>
            <p className="m-0 max-w-prose text-muted">
              <Trans>
                Paste these into the Google Cloud console. They are made from the farm’s public
                address, <span className="mono">{publicUrl}</span>.
              </Trans>
            </p>
            <CopyField
              label={t`Redirect address of the OAuth client`}
              copyLabel={t`Copy the redirect address`}
              value={google.redirectUrl}
            />
            <CopyField
              label={t`HTTP endpoint address of the Google Chat app`}
              copyLabel={t`Copy the Google Chat address`}
              value={google.eventUrl}
            />
          </>
        )}
      </Section>
      <Section title={t({ context: 'settings section', message: 'Sign in with Google' })}>
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
          {missing === '' ? (
            <StatusMark icon={CheckmarkOutline} tone="text-done" label={t`On`} truncate={false} />
          ) : (
            <>
              <StatusMark icon={CircleDash} tone="text-muted" label={t`Off`} truncate={false} />
              <span className="text-muted">· {t`Not set: ${missing}`}</span>
            </>
          )}
        </p>
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            People sign in with their Google account instead of a password. Each person links their
            account on their account page first.
          </Trans>
        </p>
        <SettingsForm
          label={t({ context: 'settings section', message: 'Sign in with Google' })}
          submitLabel={t`Save Google settings`}
          state={state}
          isDirty={isDirty}
          onSave={submit}
        >
          <TextField
            label={t`Client ID`}
            value={clientId}
            onChange={(value) => {
              setClientId(value);
              setState('idle');
            }}
            maxLength={200}
            description={t`From the OAuth client in Google Cloud, such as 1234-abc.apps.googleusercontent.com.`}
            validate={(value) =>
              /^[A-Za-z0-9._-]*$/.test(value.trim())
                ? null
                : t`A client ID has only letters, digits, dots, dashes and underscores.`
            }
          />
          {typingSecret ? (
            <div className="flex flex-col gap-2">
              <TextField
                label={configured ? t`New client secret` : t`Client secret`}
                secret
                value={secret}
                onChange={(value) => {
                  setSecret(value);
                  setState('idle');
                }}
                maxLength={200}
                description={t`Saved on the server and never shown again.`}
              />
              {replacing && (
                <Button
                  className="self-start"
                  onPress={() => {
                    setReplacing(false);
                    setSecret('');
                  }}
                >
                  <Trans>Keep the saved secret</Trans>
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold text-heading">
                <Trans>Client secret</Trans>
              </span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="text-muted">
                  {savedOn === null ? <Trans>Saved</Trans> : <Trans>Saved on {savedOn}</Trans>}
                </span>
                <div className="flex flex-wrap gap-2">
                  <Button onPress={() => setReplacing(true)}>
                    <Trans>Replace</Trans>
                  </Button>
                  <Button variant="danger" onPress={() => setRemoving(true)}>
                    <Trans>Remove</Trans>
                  </Button>
                </div>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-3">
            <div className="flex flex-col">
              <Checkbox
                isSelected={newUsers}
                onChange={(on) => {
                  setNewUsers(on);
                  setState('idle');
                }}
              >
                <Trans>Allow new users to sign in</Trans>
              </Checkbox>
              <p className="m-0 max-w-prose text-meta text-muted">
                <Trans>
                  Someone from a listed Google Workspace domain who signs in for the first time gets
                  an account without roles. An admin gives roles on the Access tab.
                </Trans>
              </p>
            </div>
            <div className="pl-7">
              <TextField
                label={t`Workspace domains`}
                labelSize="small"
                value={domains}
                isDisabled={!newUsers}
                onChange={(value) => {
                  setDomains(value);
                  setState('idle');
                }}
                maxLength={500}
                description={t`Separated by commas, such as catfarm.example, kittens.example.`}
                validate={(value) =>
                  isDomainList(normalDomains(value))
                    ? null
                    : t`Write domain names separated by commas, each once, such as catfarm.example.`
                }
              />
            </div>
          </div>
        </SettingsForm>
      </Section>
      <GoogleChatSettings keyState={google.serviceAccountKey} eventUrl={google.eventUrl} />
      <ConfirmDialog
        title={t`Remove the client secret?`}
        isOpen={removing}
        onClose={() => setRemoving(false)}
        confirmLabel={t`Remove the secret`}
        onConfirm={removeSecret}
      >
        <Trans>
          Sign in with Google stops until a new secret is saved. Passwords keep working.
        </Trans>
      </ConfirmDialog>
    </>
  );
}
