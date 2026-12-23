import { Download, Restart } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import {
  type Api,
  ApiError,
  type BackupErrorCode,
  errorMessage,
  useApi,
} from '../../../app/api.ts';
import { useClock } from '../../../app/clock.ts';
import { useDates } from '../../../app/dates.ts';
import { helpHref } from '../../../app/HelpLink.tsx';
import { can, signedOut, useMe } from '../../../app/session.ts';
import { useBytes } from '../../../app/units.ts';
import { Alert } from '../../../ui/Alert.tsx';
import { Button, buttonClass } from '../../../ui/Button.tsx';
import { Checkbox } from '../../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../../ui/ChoiceCards.tsx';
import { ProgressBar } from '../../../ui/ProgressBar.tsx';
import { Section } from '../../../ui/Section.tsx';
import { TextField } from '../../../ui/TextField.tsx';
import { sendInParts } from '../../files/sendInParts.ts';
import { DocsLink } from '../../help/DocsLink.tsx';
import type { ExternalServiceSection } from '../settingsTabs.ts';
import { type ArchiveManifest, readArchiveManifest } from './backupArchive.ts';

type RestoreState =
  paths['/api/backup/restore']['get']['responses'][200]['content']['application/json'];
type Outcome = NonNullable<RestoreState['outcome']>;
type MissingSecret = RestoreState['missingSecrets'][number];

/** What the finish of a restore answers (`POST /api/backup/restore/sessions`). */
interface Accepted {
  createdAt: string;
  appVersion: string;
  acceptedAt: string;
  restartInMs: number;
}

const RESTORE_KEY = ['backup', 'restore'] as const;
const POLL_MS = 2000;
/** After this long without the server, the page says what may be wrong. */
const SLOW_RESTART_MS = 3 * 60_000;

function restoreQuery(api: Api) {
  return queryOptions({
    queryKey: RESTORE_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/backup/restore');
      if (data === undefined) throw new ApiError('GET /api/backup/restore', response.status);
      return data;
    },
  });
}

/** The texts of the backup codes, which the app's shared error texts leave to this tab. */
function useBackupErrors(): (body: unknown) => string | null {
  const { t } = useLingui();
  const texts: Record<BackupErrorCode, string> = {
    backup_running: t`Another download of the farm is still running. Wait for it to end.`,
    restore_running: t`An archive already waits for the server to restart and restore it.`,
    not_a_backup: t`This file is not a farm archive.`,
    backup_format_unknown: t`This archive is in a format this version does not know. Update the manager.`,
    backup_from_newer_build: t`This archive comes from a newer version of the manager. Update this one first.`,
    backup_damaged: t`The archive is damaged or incomplete. Download it again.`,
    backup_changed: t`The file sent is not the archive that was chosen. Choose it again.`,
    secret_key_needed: t`The archive’s secrets need the encryption key of the farm it came from.`,
    secret_key_mismatch: t`This is not the encryption key of the archive’s farm.`,
    farm_not_empty: t`This farm holds data, and this page restores an empty farm only.`,
    farm_in_use: t`Something else was connected to the database, so the restore did not run.`,
  };
  return (body) => {
    const code = (body as { code?: unknown } | null | undefined)?.code;
    return typeof code === 'string' && Object.hasOwn(texts, code)
      ? texts[code as BackupErrorCode]
      : errorMessage(body);
  };
}

type Phase =
  | { kind: 'idle' }
  | {
      kind: 'chosen';
      file: File;
      manifest: ArchiveManifest;
      askKey: boolean;
      keyError: string | null;
      problem: string | null;
    }
  | { kind: 'sending'; file: File; sent: number }
  | { kind: 'checking'; file: File }
  | { kind: 'restarting'; acceptedAt: string; startedAt: number; slow: boolean };

/**
 * The backup of the farm (backup and restore design, section 6): download it with or without the
 * encryption key (`farm.backup`), and restore an archive into this farm while it is empty
 * (`farm.restore`).
 */
export function BackupSection({ onRestoreStart }: { onRestoreStart?: () => void }) {
  const me = useMe().data;
  const mayDownload = me != null && can(me, 'farm.backup');
  const mayRestore = me != null && can(me, 'farm.restore');
  const api = useApi();
  const restore = useQuery({ ...restoreQuery(api), enabled: mayRestore });
  // The main action is the restore on an empty farm, the download on any other.
  const restoreFirst = mayRestore && restore.data !== undefined && restore.data.refusal === null;
  return (
    <div className="flex max-w-[50rem] flex-col gap-6">
      {mayDownload && <DownloadPart main={!restoreFirst} divider={false} />}
      {mayRestore && (
        <RestorePart
          state={restore.data}
          failed={restore.isError}
          divider={mayDownload}
          {...(onRestoreStart === undefined ? {} : { onStart: onRestoreStart })}
        />
      )}
    </div>
  );
}

function DownloadPart({ main, divider }: { main: boolean; divider: boolean }) {
  const { t } = useLingui();
  const [key, setKey] = useState<'without' | 'with'>('without');
  return (
    <Section title={t`Download the farm`} divider={divider}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          One archive of the whole farm: the database and every stored file, G-code included, so it
          can take gigabytes. The browser saves it as it arrives. Keep it somewhere other than this
          server.
        </Trans>
      </p>
      <ChoiceCards
        label={t`Encryption key`}
        value={key}
        onChange={setKey}
        columns={2}
        options={[
          {
            id: 'without',
            label: t`Without the key`,
            description: t`A copy that gets out shows no printer keys or passwords. Keep PB_SECRET_KEY from the server’s .env apart: a restore asks for it.`,
          },
          {
            id: 'with',
            label: t`With the key`,
            description: t`The archive alone restores the farm. Whoever has it can read the printer keys and the passwords of outside services, so keep it like a password.`,
          },
        ]}
      />
      <div>
        <a
          href={`/api/backup?withKey=${key === 'with'}`}
          download
          className={buttonClass(main ? 'brass' : 'plain')}
        >
          <Download size={16} aria-hidden="true" />
          <Trans>Download the farm</Trans>
        </a>
      </div>
    </Section>
  );
}

function RestorePart({
  state,
  failed,
  divider,
  onStart,
}: {
  state: RestoreState | undefined;
  failed: boolean;
  divider: boolean;
  onStart?: () => void;
}) {
  const { t } = useLingui();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const title = t`Restore from an archive`;

  if (phase.kind === 'restarting') {
    return (
      <Section title={title} divider={divider}>
        <Restarting phase={phase} onPhase={setPhase} />
      </Section>
    );
  }
  if (state === undefined) {
    return (
      <Section title={title} divider={divider}>
        <p role={failed ? 'alert' : 'status'} className="m-0 text-muted">
          {failed ? (
            <Trans>Could not load whether the farm can take an archive.</Trans>
          ) : (
            <Trans>Loading whether the farm can take an archive…</Trans>
          )}
        </p>
      </Section>
    );
  }
  return (
    <Section title={title} divider={divider}>
      {state.outcome !== null && <LastOutcome outcome={state.outcome} />}
      {state.missingSecrets.length > 0 && <MissingSecrets secrets={state.missingSecrets} />}
      {state.waiting ? (
        <p className="m-0 max-w-prose text-muted">
          <Trans>An archive is checked and waits for the server to restart and restore it.</Trans>
        </p>
      ) : state.refusal !== null ? (
        <HoldsData />
      ) : (
        <RestoreForm
          phase={phase}
          onPhase={setPhase}
          {...(onStart === undefined ? {} : { onStart })}
        />
      )}
    </Section>
  );
}

/** What a restore without the key cleared, each with the page where it is entered (6). */
function MissingSecrets({ secrets }: { secrets: MissingSecret[] }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const hide = useMutation({
    mutationFn: async () => {
      const { response, error } = await api.DELETE('/api/backup/restore/missing-secrets');
      if (!response.ok) {
        throw new Error(errorMessage(error) ?? t`The server did not hide the list.`);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RESTORE_KEY }),
  });
  return (
    <div className="flex flex-col gap-2">
      <h3 className="m-0 font-semibold text-label">
        <Trans>Secrets to enter again</Trans>
      </h3>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          This farm was restored without the encryption key of the old server, so these were
          cleared. Each goes from the list once it is entered.
        </Trans>
      </p>
      <ul aria-label={t`Secrets to enter again`} className="m-0 flex list-none flex-col p-0">
        {secrets.map((secret) => (
          <li key={`${secret.kind} ${secret.id}`}>
            <SecretLink secret={secret} />
          </li>
        ))}
      </ul>
      {hide.error !== null && <Alert tone="error">{hide.error.message}</Alert>}
      <div>
        <Button isDisabled={hide.isPending} onPress={() => hide.mutate()}>
          <Trans>Hide this list</Trans>
        </Button>
      </div>
    </div>
  );
}

const SECRET_LINK =
  'inline-flex min-h-11 items-center text-text underline decoration-control-edge underline-offset-4 [overflow-wrap:anywhere] hover:decoration-text';

function SecretLink({ secret }: { secret: MissingSecret }) {
  const { t } = useLingui();
  const { id, name } = secret;
  if (secret.kind === 'printer') {
    return (
      <Link to="/printers/$printerId/settings" params={{ printerId: id }} className={SECRET_LINK}>
        {t`API key of ${name}`}
      </Link>
    );
  }
  const farmSecrets: Record<string, { label: string; section: ExternalServiceSection }> = {
    github_token: { label: t`GitHub token`, section: 'github' },
    spoolman_password: { label: t`Spoolman password`, section: 'spoolman' },
    google_client_secret: { label: t`Google client secret`, section: 'google' },
    google_service_account_key: { label: t`Key of the Google service account`, section: 'google' },
  };
  const { label, section } =
    secret.kind === 'ai_connection'
      ? { label: t`Key of the AI connection ${name}`, section: 'ai' as const }
      : (farmSecrets[id] ?? { label: id, section: undefined });
  return (
    <Link to="/settings" search={{ tab: 'external-services', section }} className={SECRET_LINK}>
      {label}
    </Link>
  );
}

/** The section on replacing a farm, by its heading in each language. */
export const REPLACING = {
  en: 'replacing-a-farm-that-holds-data',
  uk: 'заміна-ферми-на-якій-є-дані',
};

/** Why there is no restore here, and the way that there is: the command (restore over a farm, 7). */
function HoldsData() {
  const { i18n } = useLingui();
  const section = i18n.locale === 'uk' ? REPLACING.uk : REPLACING.en;
  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          This farm holds data, and this page restores an empty farm only. The restore command can
          replace this farm with an archive while the server is stopped. That deletes everything
          added since the archive was made.
        </Trans>
      </p>
      <DocsLink href={helpHref(i18n.locale, `running-the-server/docker-compose#${section}`)}>
        <Trans>How to replace a farm that holds data</Trans>
      </DocsLink>
    </>
  );
}

function LastOutcome({ outcome }: { outcome: Outcome }) {
  const dates = useDates();
  const backupError = useBackupErrors();
  const made =
    outcome.archiveCreatedAt === null
      ? ''
      : dates.format(new Date(outcome.archiveCreatedAt), { dateStyle: 'long', timeStyle: 'short' });
  if (outcome.state === 'restored') {
    return (
      <Alert tone="info">
        <Trans>
          At the last start the farm was restored from the archive of {made}. You are signed in with
          an account of the restored farm. Every printer needs a check before it prints.
        </Trans>
      </Alert>
    );
  }
  const reason =
    backupError({ code: outcome.code ?? undefined, error: outcome.message ?? undefined }) ?? '';
  return (
    <Alert tone="error">
      <Trans>
        The restore at the last start failed, and the farm is as it was before. {reason}
      </Trans>
    </Alert>
  );
}

function RestoreForm({
  phase,
  onPhase,
  onStart,
}: {
  phase: Exclude<Phase, { kind: 'restarting' }>;
  onPhase: (phase: Phase) => void;
  onStart?: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const clock = useClock();
  const dates = useDates();
  const bytes = useBytes();
  const backupError = useBackupErrors();
  const [key, setKey] = useState('');
  const [keyLost, setKeyLost] = useState(false);
  const [notArchive, setNotArchive] = useState<string | null>(null);

  async function choose(file: File) {
    const manifest = await readArchiveManifest(file);
    if (manifest === null) {
      setNotArchive(file.name);
      onPhase({ kind: 'idle' });
      return;
    }
    setNotArchive(null);
    setKey('');
    setKeyLost(false);
    onPhase({ kind: 'chosen', file, manifest, askKey: false, keyError: null, problem: null });
  }

  async function start(chosen: Extract<Phase, { kind: 'chosen' }>) {
    const { file, manifest } = chosen;
    const { hasKey: _hasKey, ...sent } = manifest;
    const secretKey = keyLost ? '' : key.trim();
    onStart?.();
    onPhase({ kind: 'sending', file, sent: 0 });
    const answer = await sendInParts<Accepted>(api, file, {
      open: (client, archive) =>
        client.POST('/api/backup/restore/sessions', {
          body: {
            name: archive.name,
            sizeBytes: archive.size,
            manifest: sent,
            ...(secretKey === '' ? {} : { secretKey }),
            ...(keyLost ? { withoutSecrets: true } : {}),
          },
        }),
      onProgress: (sentBytes) =>
        onPhase(
          sentBytes >= file.size
            ? { kind: 'checking', file }
            : { kind: 'sending', file, sent: sentBytes },
        ),
    });
    if ('result' in answer) {
      onPhase({
        kind: 'restarting',
        acceptedAt: answer.result.acceptedAt,
        startedAt: clock.now().getTime(),
        slow: false,
      });
      return;
    }
    const code = (answer.error as { code?: unknown } | undefined)?.code;
    // The server restarted before the page read the end of the check: it was accepted.
    if (code === 'upload_session_not_found') {
      onPhase({
        kind: 'restarting',
        acceptedAt: '',
        startedAt: clock.now().getTime(),
        slow: false,
      });
      return;
    }
    const message = backupError(answer.error) ?? t`The server could not be reached.`;
    const keyRefused = code === 'secret_key_needed' || code === 'secret_key_mismatch';
    onPhase({
      ...chosen,
      askKey: chosen.askKey || keyRefused,
      // Asking for the key is no error yet: the field's description says why it is needed.
      keyError: code === 'secret_key_mismatch' ? message : null,
      problem: keyRefused ? null : message,
    });
  }

  if (phase.kind === 'sending' || phase.kind === 'checking') {
    const sent = phase.kind === 'sending' ? phase.sent : phase.file.size;
    const percent = Math.floor((sent / Math.max(1, phase.file.size)) * 100);
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="m-0 text-muted">
          {phase.kind === 'sending' ? (
            <Trans>
              Sending the archive: {percent}% · {bytes(sent)} of {bytes(phase.file.size)}
            </Trans>
          ) : (
            <Trans>Checking the archive…</Trans>
          )}
        </p>
        <ProgressBar label={t`Sending the archive`} value={sent / Math.max(1, phase.file.size)} />
      </div>
    );
  }

  const chosen = phase.kind === 'chosen' ? phase : null;
  return (
    <>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Load an archive downloaded from a farm into this empty one. The server restarts to restore
          it; then you sign in with an account of the restored farm.
        </Trans>
      </p>
      {chosen !== null && (
        <dl className="m-0 flex flex-col gap-1">
          <dt className="sr-only">{t`File`}</dt>
          <dd className="m-0 mono break-all">{chosen.file.name}</dd>
          <dt className="sr-only">{t`About the archive`}</dt>
          <dd className="m-0 text-muted">
            <Trans>
              Made{' '}
              {dates.format(new Date(chosen.manifest.createdAt), {
                dateStyle: 'long',
                timeStyle: 'short',
              })}{' '}
              by version {chosen.manifest.appVersion} · {bytes(chosen.file.size)}
            </Trans>
          </dd>
          <dd className="m-0 text-muted">
            {chosen.manifest.hasKey ? (
              <Trans>Carries the encryption key of its farm</Trans>
            ) : (
              <Trans>Without the encryption key of its farm</Trans>
            )}
          </dd>
        </dl>
      )}
      {chosen?.askKey === true && (
        <div className="flex flex-col gap-2">
          {!keyLost && (
            <TextField
              label={t`Encryption key of the archive’s farm`}
              description={t`PB_SECRET_KEY from the .env of the server the archive came from. Without it the printer keys and passwords in the archive cannot be read.`}
              secret
              value={key}
              onChange={setKey}
              errorMessage={chosen.keyError}
            />
          )}
          <Checkbox isSelected={keyLost} onChange={setKeyLost}>
            <Trans>I no longer have this key</Trans>
          </Checkbox>
          {keyLost && (
            <p className="m-0 max-w-prose text-muted">
              <Trans>
                Everything else is restored. The API keys of printers and the passwords and keys of
                outside services will have to be entered again; this page lists them after the
                restore.
              </Trans>
            </p>
          )}
        </div>
      )}
      {notArchive !== null && (
        <Alert tone="error">
          <Trans>{notArchive} is not a farm archive. Choose a .tar file downloaded here.</Trans>
        </Alert>
      )}
      {chosen?.problem != null && <Alert tone="error">{chosen.problem}</Alert>}
      <div className="flex flex-wrap gap-2">
        <FileTrigger
          acceptedFileTypes={['.tar', 'application/x-tar']}
          onSelect={(files) => {
            const file = files?.[0];
            if (file !== undefined) void choose(file);
          }}
        >
          <Button variant={chosen === null ? 'brass' : 'plain'}>
            {chosen === null ? t`Choose an archive` : t`Choose another archive`}
          </Button>
        </FileTrigger>
        {chosen !== null && (
          <Button
            variant="brass"
            isDisabled={chosen.askKey && !keyLost && key.trim() === ''}
            onPress={() => void start(chosen)}
          >
            <Restart size={16} aria-hidden="true" />
            <Trans>Restore from the archive</Trans>
          </Button>
        )}
      </div>
    </>
  );
}

/**
 * Waits for the server to come back from its restart and reads how the restore went. Only an
 * outcome that finished after the archive was accepted counts, both by the server's clock; with no
 * time known (the check's answer was missed), any outcome does. After a restore the sign-in is gone
 * with the old farm, so the page goes to the sign-in; the address keeps this section, which then
 * says how the restore went. A failure goes back to the form, whose state names the reason.
 */
function Restarting({
  phase,
  onPhase,
}: {
  phase: Extract<Phase, { kind: 'restarting' }>;
  onPhase: (phase: Phase) => void;
}) {
  const api = useApi();
  const clock = useClock();
  const queryClient = useQueryClient();
  const { acceptedAt, startedAt, slow } = phase;

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const after = acceptedAt === '' ? Number.NEGATIVE_INFINITY : Date.parse(acceptedAt);
    async function poll() {
      try {
        const { data } = await api.GET('/api/backup/restore/outcome');
        if (
          current &&
          data?.state != null &&
          data.finishedAt !== null &&
          Date.parse(data.finishedAt) > after
        ) {
          if (data.state === 'restored') {
            signedOut(queryClient);
            return;
          }
          onPhase({ kind: 'idle' });
          // The farm after the restart has its own state: everything the page knew is stale.
          await queryClient.invalidateQueries();
          return;
        }
      } catch {
        // The server is down while it restarts.
      }
      if (!current) return;
      if (!slow && clock.now().getTime() - startedAt > SLOW_RESTART_MS) {
        onPhase({ kind: 'restarting', acceptedAt, startedAt, slow: true });
        return;
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    }
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, clock, queryClient, acceptedAt, startedAt, slow, onPhase]);

  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="m-0 max-w-prose text-muted">
        <Trans>The server restarts to restore the farm. This page waits for it.</Trans>
      </p>
      {slow && (
        <Alert tone="warning">
          <Trans>
            The server has not come back for 3 minutes. If it runs without an automatic restart,
            such as from source, start it again: the restore runs at that start.
          </Trans>
        </Alert>
      )}
    </div>
  );
}
