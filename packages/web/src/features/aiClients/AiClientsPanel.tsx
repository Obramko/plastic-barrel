import { Unlink } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { helpHref } from '../../app/HelpLink.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Section } from '../../ui/Section.tsx';
import { FreshToken } from '../account/FreshToken.tsx';
import { useLastUsed } from '../account/lastUsed.ts';
import { CreateTokenDialog, type NewClientToken } from './CreateTokenDialog.tsx';
import { usePartTexts } from './parts.ts';
import { AI_CLIENTS_KEY, type AiClient, type AiClients, aiClientsQuery } from './queries.ts';

const LOCAL_HOSTS = ['localhost', '127.0.0.1'];

/** One connected client: what it calls itself, where it is, what it sees and when it last asked. */
function ClientRow({ client, onDisconnect }: { client: AiClient; onDisconnect: () => void }) {
  const { t } = useLingui();
  const now = useNow(60_000);
  const dates = useDates();
  const lastUsed = useLastUsed();
  const texts = usePartTexts();
  const { name, returnHost } = client;
  const where =
    returnHost === null
      ? t`token`
      : LOCAL_HOSTS.includes(returnHost)
        ? t`a program on a computer`
        : returnHost;
  const sees = client.parts.map((part) => texts[part].inline).join(', ');
  const connected = dates.format(new Date(client.createdAt), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return (
    <li className="flex items-center justify-between gap-3 border-rule border-t py-2">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="wrap-anywhere">
          <span className="font-medium">{name}</span>
          <span className="text-muted"> · {where}</span>
        </span>
        <span>
          {sees === '' ? (
            <Trans>Sees nothing now: you may not see any part it was given.</Trans>
          ) : (
            <Trans>Sees {sees}</Trans>
          )}
        </span>
        <span className="text-meta text-muted">
          <Trans>Connected on {connected}</Trans> · {lastUsed(client.lastUsedAt, now)}
        </span>
      </span>
      <Button variant="quietDanger" aria-label={t`Disconnect ${name}`} onPress={onDisconnect}>
        <Trans>Disconnect</Trans>
      </Button>
    </li>
  );
}

function Loaded({ address, reachable, parts, connections }: AiClients) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  // Held only here: once this panel forgets it, nobody can see the token again.
  const [created, setCreated] = useState<NewClientToken | null>(null);
  const [leaving, setLeaving] = useState<AiClient | null>(null);
  const leavingName = leaving?.name ?? '';
  // A client with a token takes the address the person has open.
  const shown = address ?? `${window.location.origin}/mcp`;

  async function disconnect(client: AiClient): Promise<string | null> {
    const { response, error } = await api.DELETE('/api/ai-clients/{id}', {
      params: { path: { id: client.id } },
    });
    // Also after a refusal: a 404 means another tab disconnected it already.
    await queryClient.invalidateQueries({ queryKey: AI_CLIENTS_KEY });
    return response.ok ? null : (errorMessage(error) ?? t`The server did not disconnect it.`);
  }

  return (
    <>
      <Section title={t`Connect Claude or another AI`}>
        <p className="m-0 max-w-prose text-muted">
          {reachable ? (
            <Trans>
              Add this address in Claude as a custom connector and press Connect. The farm then
              shows what it will see and asks you.
            </Trans>
          ) : (
            <Trans>
              Claude on the web and on a phone cannot reach this farm: it has no public https
              address in Farm settings. A program on a computer that reaches the farm can use this
              address with a token.
            </Trans>
          )}{' '}
          <a
            href={helpHref(i18n.locale, 'getting-started/ai-clients')}
            target="_blank"
            rel="noopener"
            className="text-brass-hi underline underline-offset-4"
          >
            <Trans>Step by step</Trans>
          </a>
        </p>
        <div className="flex flex-col gap-2 desk:flex-row desk:items-center">
          <div className="field mono wrap-anywhere min-w-0 flex-1 px-3 py-2.5">{shown}</div>
          <CopyButton
            variant={created === null ? 'brass' : 'plain'}
            text={shown}
            aria-label={t`Copy the address`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button onPress={() => setCreating(true)} isDisabled={parts.length === 0}>
            <Trans>Create token</Trans>
          </Button>
          <span className="text-meta text-muted">
            <Trans>For programs that cannot open a sign-in page.</Trans>
          </span>
        </div>
        {created !== null && (
          <FreshToken name={created.name} token={created.token} onDone={() => setCreated(null)} />
        )}
      </Section>
      <Section title={t`Connected`}>
        {connections.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No AI client is connected.</Trans>
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {connections.map((client) => (
              <ClientRow key={client.id} client={client} onDisconnect={() => setLeaving(client)} />
            ))}
          </ul>
        )}
      </Section>
      <CreateTokenDialog
        isOpen={creating}
        offered={parts}
        onCancel={() => setCreating(false)}
        onCreated={(token) => {
          setCreated(token);
          setCreating(false);
        }}
      />
      <ConfirmDialog
        title={t`Disconnect ${leavingName}?`}
        isOpen={leaving !== null}
        onClose={() => setLeaving(null)}
        confirmLabel={t`Disconnect`}
        confirmIcon={Unlink}
        onConfirm={() => (leaving === null ? Promise.resolve(null) : disconnect(leaving))}
      >
        <Trans>It can no longer read the farm. What it has read so far stays with it.</Trans>
      </ConfirmDialog>
    </>
  );
}

/**
 * The AI clients that read the farm for the signed-in person (MCP design, "Looking after
 * connections"): the address to give one, a token for those that cannot sign in, and what each sees.
 */
export function AiClientsPanel() {
  const clients = useQuery(aiClientsQuery(useApi()));
  if (clients.data !== undefined) return <Loaded {...clients.data} />;
  return (
    <p role={clients.isError ? 'alert' : 'status'} className="m-0 text-muted">
      {clients.isError ? (
        <Trans>Could not load your AI clients.</Trans>
      ) : (
        <Trans>Loading your AI clients…</Trans>
      )}
    </p>
  );
}
