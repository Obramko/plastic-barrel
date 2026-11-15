import { Document } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { isBinaryConfigFile } from '@plastic-barrel/core';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { useBytes } from '../../app/units.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { BackUpNow, ConfigHistory } from './ConfigHistory.tsx';
import { Panel } from './panels.tsx';

function filesQuery(api: Api, id: string) {
  return queryOptions({
    queryKey: [...PRINTERS_KEY, id, 'config-files'] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/config-files', {
        params: { path: { id } },
      });
      if (data === undefined) throw new ApiError('GET config files', response.status);
      return data;
    },
  });
}

function contentQuery(api: Api, id: string, path: string) {
  return queryOptions({
    queryKey: [...PRINTERS_KEY, id, 'config-files', path] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/config-files/content', {
        params: { path: { id }, query: { path } },
      });
      if (data === undefined) throw new ApiError('GET config file', response.status);
      return data.content;
    },
    // A file someone opens is read from the printer each time, never from an old copy.
    staleTime: 0,
    gcTime: 0,
  });
}

/** Why a file cannot be shown, from the status the API answered. */
function Problem({ error }: { error: unknown }) {
  const status = error instanceof ApiError ? error.status : 0;
  return (
    <p role="alert" className="m-0 text-err">
      {status === 413 ? (
        <Trans>The file is too large to show here.</Trans>
      ) : status === 404 ? (
        <Trans>The printer no longer has this file.</Trans>
      ) : status === 503 ? (
        <Trans>The printer cannot be asked right now.</Trans>
      ) : (
        <Trans>Could not load the file.</Trans>
      )}
    </p>
  );
}

function FileView({ printerId, path }: { printerId: string; path: string }) {
  const file = useQuery(contentQuery(useApi(), printerId, path));
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-meta text-muted">
        <Trans>
          Read from the printer just now and shown as it is. Config files may hold secrets such as
          API keys.
        </Trans>
      </p>
      {file.data !== undefined ? (
        <pre className="mono m-0 max-h-[65dvh] overflow-auto whitespace-pre rounded-control bg-ground p-3 text-meta">
          {file.data}
        </pre>
      ) : file.isError ? (
        <Problem error={file.error} />
      ) : (
        <p className="m-0 text-muted">
          <Trans>Loading the file…</Trans>
        </p>
      )}
    </div>
  );
}

/**
 * The printer's configuration files (spec 4.14). Anyone who sees the printer sees their names; only
 * someone who manages printers opens one, since config files may hold secrets.
 */
export function ConfigFilesPanel({
  printerId,
  canManage,
}: {
  printerId: string;
  canManage: boolean;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const bytes = useBytes();
  const files = useQuery(filesQuery(useApi(), printerId));
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const historyOf = (path: string) => t`History of ${path}`;

  return (
    <Panel
      title={t`Configuration files`}
      aside={canManage ? <BackUpNow printerId={printerId} /> : undefined}
    >
      {files.data === undefined ? (
        files.isError ? (
          files.error instanceof ApiError && files.error.status === 503 ? (
            <p className="m-0 text-muted">
              <Trans>The printer cannot be asked right now.</Trans>
            </p>
          ) : (
            <p className="m-0 text-muted">
              <Trans>Could not load the configuration files.</Trans>
            </p>
          )
        ) : (
          <p className="m-0 text-muted">
            <Trans>Loading the configuration files…</Trans>
          </p>
        )
      ) : files.data.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>The printer lists no configuration files.</Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {files.data.map((file) => {
            const modified = dates.format(new Date(file.modifiedAt), {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
              hourCycle: 'h23',
            });
            return (
              <li
                key={file.path}
                className="flex items-center gap-3 border-rule border-t py-1.5 first:border-t-0"
              >
                <Document size={16} aria-hidden="true" className="shrink-0 text-muted" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="mono break-all">{file.path}</span>
                  <span className="text-meta text-muted">
                    {bytes(file.sizeBytes)} · {modified}
                  </span>
                </div>
                {canManage && !isBinaryConfigFile(file.path) && (
                  <div className="flex shrink-0 gap-2">
                    <Button
                      variant="plain"
                      aria-label={historyOf(file.path)}
                      onPress={() => setHistory(file.path)}
                    >
                      <Trans>History</Trans>
                    </Button>
                    <Button
                      variant="plain"
                      aria-label={t`Show ${file.path}`}
                      onPress={() => setOpen(file.path)}
                    >
                      <Trans>Show</Trans>
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {open !== null && (
        <Modal title={open} isOpen wide onOpenChange={(isOpen) => !isOpen && setOpen(null)}>
          <FileView printerId={printerId} path={open} />
        </Modal>
      )}
      {history !== null && (
        <Modal
          title={historyOf(history)}
          isOpen
          wide
          onOpenChange={(isOpen) => !isOpen && setHistory(null)}
        >
          <ConfigHistory printerId={printerId} path={history} />
        </Modal>
      )}
    </Panel>
  );
}
