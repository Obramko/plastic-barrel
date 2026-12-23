import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { ApiError, errorMessage, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { NotFoundPage } from '../../pages/NotFoundPage.tsx';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { leaveFor } from './leave.ts';
import { PartTicks } from './PartTicks.tsx';
import { type Part, useAiClientsFeature } from './queries.ts';

type Checked =
  paths['/api/ai-clients/request']['get']['responses'][200]['content']['application/json'];
type Client = NonNullable<Checked['client']>;

const PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'resource',
] as const;
type Request = Partial<Record<(typeof PARAMS)[number], string>>;

/** The parameters of the request, as the client wrote them. */
function requestOf(query: string): Request {
  const search = new URLSearchParams(query);
  const request: Request = {};
  for (const name of PARAMS) {
    const value = search.get(name);
    if (value !== null) request[name] = value;
  }
  return request;
}

/** The host a client's id points at, for the page that could not read who it is. */
function hostOf(request: Request): string | null {
  try {
    return new URL(request.client_id ?? '').host || null;
  } catch {
    return null;
  }
}

/** The one raised surface of the page: a heading and what follows from it. */
function Card({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="surface flex w-full max-w-[32rem] flex-col gap-4 self-center p-4 desk:p-6">
      <h1 className="wrap-anywhere m-0 font-semibold text-heading">{title}</h1>
      {children}
    </div>
  );
}

function Ask({ request, client, offered }: { request: Request; client: Client; offered: Part[] }) {
  const { t } = useLingui();
  const api = useApi();
  const username = useMe().data?.username ?? '';
  const [chosen, setChosen] = useState(offered);
  const [pending, setPending] = useState<'allow' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { name, host, returnHost } = client;

  async function answer(parts: Part[] | null) {
    setPending(parts === null ? 'cancel' : 'allow');
    setError(null);
    try {
      const { data, error: refused } = await api.POST('/api/ai-clients/request', {
        body: { request, parts },
      });
      if (data !== undefined) {
        // The buttons stay busy: the browser is on its way out.
        leaveFor(data.redirectTo);
        return;
      }
      setError(errorMessage(refused) ?? t`The server did not take the answer.`);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    }
    setPending(null);
  }

  return (
    <Card title={<Trans>Connect {name} to the farm?</Trans>}>
      <p className="wrap-anywhere m-0">
        {client.local ? (
          <Trans>
            Request from <strong>a program on this computer</strong> that calls itself {name}
          </Trans>
        ) : returnHost === host ? (
          <Trans>
            Request from <strong>{host}</strong>
          </Trans>
        ) : (
          <Trans>
            Request from <strong>{host}</strong>, the answer goes to <strong>{returnHost}</strong>
          </Trans>
        )}
      </p>
      <p className="wrap-anywhere m-0 text-muted">
        <Trans>
          You are signed in as <strong>{username}</strong>. {name} can only look and changes
          nothing. Allow only if you have just started connecting it yourself.
        </Trans>
      </p>
      <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 border-rule border-t p-0 pt-4">
        <legend className="wrap-anywhere float-left w-full p-0 font-semibold">
          <Trans>{name} will see</Trans>
        </legend>
        {offered.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>There is nothing you could let it see.</Trans>
          </p>
        ) : (
          <PartTicks offered={offered} chosen={chosen} onChange={setChosen} />
        )}
      </fieldset>
      <div className="flex flex-col gap-1 border-rule border-t pt-4">
        <h2 className="m-0 font-semibold text-body">
          <Trans>It will not see</Trans>
        </h2>
        <p className="m-0 text-muted">
          <Trans>Passwords, keys, printer addresses and camera pictures.</Trans>
        </p>
      </div>
      <p className="m-0 text-meta text-muted">
        <Trans>
          Names of printers, plates and parts show in every part. You can disconnect it at any time:
          Account › AI clients.
        </Trans>
      </p>
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          isPending={pending === 'cancel'}
          isDisabled={pending === 'allow'}
          onPress={() => void answer(null)}
        >
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending === 'allow'}
          isDisabled={pending === 'cancel' || chosen.length === 0}
          onPress={() => void answer(chosen)}
        >
          <Trans>Allow</Trans>
        </Button>
      </div>
    </Card>
  );
}

/**
 * A request the client got wrong. The client may hear of it, but only once the person presses: anyone
 * can publish a client, and a link to the farm must not lead to someone else's site by itself.
 */
function AskedWrongly({ to }: { to: string }) {
  const host = new URL(to).hostname;
  return (
    <Card title={<Trans>This request is not valid</Trans>}>
      <p className="wrap-anywhere m-0 text-muted">
        <Trans>
          {host} asked in a way the farm cannot answer, so nothing was connected. If someone sent
          you this link, close the page.
        </Trans>
      </p>
      <Button className="max-w-full self-end py-2" onPress={() => leaveFor(to)}>
        <span className="wrap-anywhere min-w-0 whitespace-normal">
          <Trans>Go to {host}</Trans>
        </span>
      </Button>
    </Card>
  );
}

function CheckedRequest({ query }: { query: string }) {
  const api = useApi();
  const request = requestOf(query);
  const host = hostOf(request);
  const checked = useQuery({
    queryKey: ['ai-client-request', query],
    // Who asks does not change while the person reads; a new check would reset their ticks.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/ai-clients/request', {
        params: { query: request },
      });
      if (data === undefined) throw new ApiError('GET /api/ai-clients/request', response.status);
      return data;
    },
  });
  if (checked.data === undefined) {
    return (
      <p role={checked.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {checked.isError ? (
          <Trans>Could not check who asks.</Trans>
        ) : (
          <Trans>Checking who asks…</Trans>
        )}
      </p>
    );
  }
  const { outcome, client, parts, redirectTo } = checked.data;
  if (client !== null) return <Ask request={request} client={client} offered={parts} />;
  if (redirectTo !== null) return <AskedWrongly to={redirectTo} />;
  if (outcome === 'client_unreadable') {
    return (
      <Card
        title={
          host === null ? (
            <Trans>The program that asks could not be checked</Trans>
          ) : (
            <Trans>{host} could not be checked</Trans>
          )
        }
      >
        <p className="m-0 text-muted">
          <Trans>
            The farm reads on the internet who asks to connect, and could not. Nothing was
            connected.
          </Trans>
        </p>
        <Button
          variant="brass"
          className="self-end"
          isPending={checked.isFetching}
          onPress={() => void checked.refetch()}
        >
          <Trans>Try again</Trans>
        </Button>
      </Card>
    );
  }
  return (
    <Card title={<Trans>This request is not valid</Trans>}>
      <p className="m-0 text-muted">
        <Trans>
          It does not come from the program it names, so nothing was connected. If someone sent you
          this link, close the page.
        </Trans>
      </p>
    </Card>
  );
}

/**
 * Asks the signed-in person whether an AI client may read the farm for them, and what of it (MCP
 * design, "Connecting with a button"; `docs/design/mcp/3-consent-final.png`).
 */
export function AuthorizeView({ query }: { query: string }) {
  const me = useMe().data;
  const feature = useAiClientsFeature();
  if (feature === undefined || me == null) {
    return (
      <p role="status" className="m-0 text-muted">
        <Trans>Checking who asks…</Trans>
      </p>
    );
  }
  if (!feature) return <NotFoundPage />;
  if (!can(me, 'ai.connect')) {
    return (
      <Card title={<Trans>Your account cannot connect AI clients</Trans>}>
        <p className="m-0 text-muted">
          <Trans>
            Ask an administrator of the farm for the permission Connect AI clients, then start again
            in the AI client.
          </Trans>
        </p>
      </Card>
    );
  }
  return <CheckedRequest query={query} />;
}
