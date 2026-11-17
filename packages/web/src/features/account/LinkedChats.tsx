import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { chatName } from './chatName.ts';

export type Link =
  paths['/api/channel-links/mine']['get']['responses'][200]['content']['application/json'][number];

export const LINKS_KEY = ['channel-links', 'mine'] as const;

/** One link as it stands; relinking a chat gives it a new `createdAt` and so a new key. */
export function linkKey(link: Link): string {
  return `${link.channel}/${link.address}/${link.createdAt}`;
}

export function linksQuery(api: Api) {
  return queryOptions({
    queryKey: LINKS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/channel-links/mine');
      if (data === undefined) throw new ApiError('GET /api/channel-links/mine', response.status);
      return data;
    },
  });
}

export function LinkedChat({ link }: { link: Link }) {
  const { i18n, t } = useLingui();
  const dates = useDates();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const name = chatName(i18n, link);
  let language: string | null = null;
  try {
    language =
      link.locale === null
        ? null
        : (new Intl.DisplayNames([i18n.locale], { type: 'language' }).of(link.locale) ?? null);
  } catch {
    language = link.locale;
  }
  const date = dates.format(new Date(link.createdAt), { day: 'numeric', month: 'short' });

  async function unlink() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE(
        '/api/channel-links/mine/{channel}/{address}',
        { params: { path: { channel: link.channel, address: link.address } } },
      );
      if (!response.ok) {
        setError(errorMessage(failure) ?? t`The server did not unlink the chat.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: LINKS_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  // Off, the chat stays linked and its buttons work; only new messages stop (Google spec 6.1).
  async function setNotify(notify: boolean) {
    setSwitching(true);
    setError(null);
    try {
      const { data, error: failure } = await api.PATCH('/api/channel-links/{channel}/{address}', {
        params: { path: { channel: link.channel, address: link.address } },
        body: { notify },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The server did not change the chat.`);
        return;
      }
      queryClient.setQueryData<Link[]>(LINKS_KEY, (links) =>
        links?.map((each) =>
          each.channel === link.channel && each.address === link.address
            ? { ...each, notify: data.notify }
            : each,
        ),
      );
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setSwitching(false);
    }
  }

  return (
    <li className="flex flex-col gap-1 border-rule border-t py-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col leading-tight">
          <span id={nameId} className="wrap-anywhere">
            {name}
          </span>
          <span className="text-meta text-muted">
            {language === null ? (
              <Trans>Linked on {date}</Trans>
            ) : (
              <Trans>
                {language}, linked on {date}
              </Trans>
            )}
          </span>
        </span>
        <Button isPending={pending} onPress={() => void unlink()} aria-label={t`Unlink ${name}`}>
          <Trans>Unlink</Trans>
        </Button>
      </div>
      <Switch
        isSelected={link.notify}
        isDisabled={switching}
        onChange={(notify) => void setNotify(notify)}
        aria-describedby={nameId}
        className="self-start"
      >
        <Trans>Send notifications here</Trans>
      </Switch>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </li>
  );
}
