import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { SETTINGS_KEY } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { TokenHelpLink } from '../models/CatalogStopMessage.tsx';

const TOKEN_KEY = [...SETTINGS_KEY, 'github-token'] as const;

/**
 * The optional GitHub token for printer database imports (spec 4.12.5): what it is for, when it is
 * needed and how to create one. The server never sends the token back, only whether one is set.
 */
export function GitHubTokenForm() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const state = useQuery({
    queryKey: TOKEN_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/settings/github-token');
      if (data === undefined) throw new ApiError('GET github-token', response.status);
      return data;
    },
  });
  const [token, setToken] = useState('');
  const [pending, setPending] = useState<'save' | 'remove' | null>(null);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: token !== '',
    onSave: () => put(token.trim()),
    formRef,
  });

  /** Saves a token, or removes it with null; resolves to whether the server took it. */
  async function put(value: string | null): Promise<boolean> {
    setPending(value === null ? 'remove' : 'save');
    setMessage(null);
    try {
      const { data, error } = await api.PUT('/api/settings/github-token', {
        body: { token: value },
      });
      if (data === undefined) {
        setMessage({
          tone: 'error',
          text: errorMessage(error) ?? t`The server did not save the token.`,
        });
        return false;
      }
      queryClient.setQueryData(TOKEN_KEY, data);
      setToken('');
      setMessage({ tone: 'info', text: value === null ? t`Token removed.` : t`Token saved.` });
      return true;
    } catch {
      setMessage({ tone: 'error', text: t`Could not reach the server. Try again in a moment.` });
      return false;
    } finally {
      setPending(null);
    }
  }

  const since =
    state.data?.updatedAt == null
      ? null
      : dates.format(new Date(state.data.updatedAt), { dateStyle: 'medium' });
  return (
    <Section title={t`GitHub token`}>
      <div className="flex max-w-prose flex-col gap-2 text-muted">
        <p className="m-0">
          <Trans>
            Updating printer models from Orca Slicer reads its printer database on GitHub. Without a
            token GitHub answers this server 60 times an hour, which an import of many models can
            use up; then the import stops until the limit resets. A token raises the limit to 5,000
            an hour.
          </Trans>
        </p>
        <p className="m-0">
          <Trans>
            You need one only when imports stop on the limit. A classic token with no scopes is
            enough: it lets the server read public data and nothing else. Leave every scope unticked
            when you create it.
          </Trans>{' '}
          <TokenHelpLink />
        </p>
      </div>
      <p className="m-0" role="status">
        {state.data === undefined ? (
          state.isError ? (
            <Trans>Could not load whether a token is set.</Trans>
          ) : null
        ) : state.data.configured ? (
          since === null ? (
            <Trans>A token is set.</Trans>
          ) : (
            <Trans>A token is set since {since}.</Trans>
          )
        ) : (
          <Trans>No token is set.</Trans>
        )}
      </p>
      <Form
        ref={formRef}
        aria-label={t`GitHub token`}
        className="flex max-w-[40rem] flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void put(token.trim());
        }}
      >
        <TextField
          label={state.data?.configured === true ? t`New token` : t`Token`}
          type="password"
          autoComplete="off"
          isRequired
          maxLength={255}
          value={token}
          onChange={setToken}
          validate={(value) =>
            /\s/.test(value.trim()) ? t`A token has no spaces. Paste it again.` : null
          }
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="brass" isPending={pending === 'save'}>
            <Trans>Save the token</Trans>
          </Button>
          {state.data?.configured === true && (
            <Button
              variant="danger"
              isPending={pending === 'remove'}
              onPress={() => void put(null)}
            >
              <Trans>Remove the token</Trans>
            </Button>
          )}
        </div>
        {message !== null && <Alert tone={message.tone}>{message.text}</Alert>}
      </Form>
      {unsaved.dialog}
    </Section>
  );
}
