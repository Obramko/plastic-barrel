import {
  Add,
  CheckmarkFilled,
  Edit,
  ErrorFilled,
  Renew,
  TrashCan,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SectionList } from '../../ui/SectionList.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { AiConnections } from './AiConnections.tsx';
import { EXTERNAL_SERVICES_KEY, externalServicesQuery } from './externalServicesQuery.ts';
import { GitHubTokenForm } from './GitHubTokenForm.tsx';
import { GoogleSettings } from './GoogleSettings.tsx';
import { SpoolArchiveForm } from './SpoolArchiveForm.tsx';
import { SpoolDisplay } from './SpoolDisplay.tsx';
import type { ExternalServiceSection } from './settingsTabs.ts';
import { TelegramBot } from './TelegramBot.tsx';

type ServicesBody =
  paths['/api/external-services']['get']['responses'][200]['content']['application/json'];
type Service = ServicesBody['services'][number];
type SpoolmanState = ServicesBody['spoolman'];
type PrinterCheck = ServicesBody['printers'][number]['check'];

/** "14:02" today, "3 Nov, 14:02" before, in the user's zone. */
function useReadAt(): (at: string) => string {
  const dates = useDates();
  const now = useNow(60_000);
  return (at) => {
    const when = new Date(at);
    return dates.day(when) === dates.day(now)
      ? dates.time(when)
      : dates.format(when, {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });
  };
}

/**
 * The farm's one Spoolman, whether it answers and when the farm last read it, and which Spoolman each
 * printer reports. Filament and spool numbers of two Spoolman instances overlap, so a second one is
 * refused.
 */
function SpoolmanSection() {
  const api = useApi();
  const services = useQuery(externalServicesQuery(api));
  const settings = useSettings();
  const titleId = useId();

  if (services.data === undefined) {
    return (
      <p role={services.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {services.isError ? (
          <Trans>Could not load the external services.</Trans>
        ) : (
          <Trans>Loading the external services…</Trans>
        )}
      </p>
    );
  }
  const { spoolman, printers } = services.data;
  const service = services.data.services.find((entry) => entry.type === 'spoolman');

  return (
    <div className="flex max-w-[45rem] flex-col gap-6">
      <section aria-labelledby={titleId} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="m-0 font-semibold text-heading">
            Spoolman
          </h2>
          <p className="m-0 max-w-prose text-muted">
            {service === undefined ? (
              <Trans>
                The farm has no Spoolman. Without one, filament is entered by hand on each printer
                and colour rules cannot pick spools.
              </Trans>
            ) : (
              <Trans>The spool inventory the farm reads.</Trans>
            )}
          </p>
        </div>
        {service === undefined ? (
          <AddSpoolman />
        ) : (
          <>
            <SpoolmanCard service={service} state={spoolman} />
            <Button isDisabled className="self-start">
              <Add size={16} aria-hidden="true" />
              <Trans>Add a Spoolman</Trans>
            </Button>
            <Alert tone="info">
              <Trans>
                The farm already has a Spoolman. Filament and spool numbers of two Spoolman
                instances overlap, so the farm works with one.
              </Trans>
            </Alert>
          </>
        )}
      </section>
      {service !== undefined && settings.data !== undefined && <SpoolDisplay />}
      {service !== undefined && settings.data !== undefined && (
        <SpoolArchiveForm farm={settings.data.farm} />
      )}
      {service !== undefined && printers.length > 0 && <PrinterChecks printers={printers} />}
    </div>
  );
}

function StatusBadge({ status }: { status: SpoolmanState['status'] }) {
  const looks = {
    available: {
      icon: CheckmarkFilled,
      tone: 'text-done border-done/40',
      label: <Trans>Reachable</Trans>,
    },
    unavailable: {
      icon: ErrorFilled,
      tone: 'text-err border-err/40',
      label: <Trans>Cannot be reached</Trans>,
    },
    rejected: {
      icon: ErrorFilled,
      tone: 'text-err border-err/40',
      label: <Trans>Login refused</Trans>,
    },
    unconfigured: {
      icon: WarningAlt,
      tone: 'text-muted border-rule',
      label: <Trans>Not set up</Trans>,
    },
  }[status];
  const Icon = looks.icon;
  return (
    <span
      className={`inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-meta ${looks.tone}`}
    >
      <Icon size={14} aria-hidden="true" />
      {looks.label}
    </span>
  );
}

function SpoolmanCard({ service, state }: { service: Service; state: SpoolmanState }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const readAt = useReadAt();
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: EXTERNAL_SERVICES_KEY });

  const filaments = state.filaments ?? 0;
  const spools = state.spools ?? 0;
  const filamentCount = t({
    message: plural(filaments, { one: '# filament', other: '# filaments' }),
  });
  const spoolCount = t({ message: plural(spools, { one: '# spool', other: '# spools' }) });
  const at = state.readAt === null ? null : readAt(state.readAt);
  const username = service.username;

  async function runTest() {
    setTesting(true);
    try {
      const { data, error } = await api.POST('/api/external-services/{id}/test', {
        params: { path: { id: service.id } },
      });
      if (data === undefined)
        setTest({ ok: false, text: errorMessage(error) ?? t`The test failed.` });
      else if (data.ok) {
        const version = data.version ?? '?';
        setTest({ ok: true, text: t`Spoolman answered. Version ${version}.` });
      } else {
        const reason = data.error ?? t`no reason given`;
        setTest({ ok: false, text: t`Spoolman did not answer: ${reason}` });
      }
      refresh();
    } catch {
      setTest({ ok: false, text: t`Could not reach the server. Try again in a moment.` });
    } finally {
      setTesting(false);
    }
  }

  return (
    <article aria-label={service.name} className="surface flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <h3 className="m-0 font-semibold text-label">{service.name}</h3>
          <span className="mono break-all text-meta text-muted">{service.url}</span>
          {service.username !== null && (
            <span className="text-meta text-muted">
              <Trans>Signs in as {username}</Trans>
            </span>
          )}
        </div>
        <StatusBadge status={state.status} />
      </div>
      <p className="m-0 max-w-prose">
        {state.status === 'available' ? (
          at === null ? (
            <Trans>The farm has not read it yet. The farm reads it directly.</Trans>
          ) : (
            <Trans>
              Read at {at}: {filamentCount} and {spoolCount}. The farm reads it directly.
            </Trans>
          )
        ) : state.status === 'rejected' ? (
          at === null ? (
            <Trans>
              Spoolman refused the login or password, so the farm has read nothing from it yet.
            </Trans>
          ) : (
            <Trans>
              Spoolman refused the login or password. The farm keeps working with the last list it
              got at {at}: {filamentCount} and {spoolCount}.
            </Trans>
          )
        ) : at === null ? (
          <Trans>The farm has never reached it. Nothing is read until Spoolman answers.</Trans>
        ) : (
          <Trans>
            The farm keeps working with the last list it got at {at}: {filamentCount} and{' '}
            {spoolCount}. Nothing new is read until Spoolman answers.
          </Trans>
        )}
      </p>
      {service.insecure && (
        <Alert tone="warning">
          <Trans>
            The password travels as plain text: the address starts with http:// and is outside your
            own network. Use https:// if Spoolman offers it.
          </Trans>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button isPending={testing} onPress={() => void runTest()}>
          {!testing && <Renew size={16} aria-hidden="true" />}
          <Trans>Test connection</Trans>
        </Button>
        <Button onPress={() => setChanging(true)}>
          <Edit size={16} aria-hidden="true" />
          <Trans>Change address</Trans>
        </Button>
        <Button variant="quietDanger" onPress={() => setRemoving(true)}>
          <TrashCan size={16} aria-hidden="true" />
          <Trans>Remove</Trans>
        </Button>
      </div>
      {test !== null && (
        <Alert tone={test.ok ? 'info' : 'error'}>
          <span aria-live="polite">{test.text}</span>
        </Alert>
      )}
      <ServiceDialog
        service={service}
        isOpen={changing}
        onClose={() => setChanging(false)}
        onSaved={refresh}
      />
      <ConfirmDialog
        title={t`Remove Spoolman`}
        isOpen={removing}
        onClose={() => setRemoving(false)}
        confirmLabel={t`Remove`}
        confirmIcon={TrashCan}
        onConfirm={async () => {
          const { response, error } = await api.DELETE('/api/external-services/{id}', {
            params: { path: { id: service.id } },
          });
          if (!response.ok) return errorMessage(error);
          refresh();
          return null;
        }}
      >
        <Trans>
          The farm stops reading spools and filaments. Filament is then entered by hand on each
          printer, and colour rules cannot pick spools.
        </Trans>
      </ConfirmDialog>
    </article>
  );
}

/**
 * The login and password inside an address, decoded, and the address without them; null when it has
 * neither. The server refuses an address with a login, so the form moves it to its own fields.
 */
function credentialsIn(
  address: string,
): { url: string; username: string; password: string } | null {
  const trimmed = address.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username === '' && parsed.password === '') return null;
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  return {
    url: trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1'),
    username: decode(parsed.username),
    password: decode(parsed.password),
  };
}

interface ServiceDraft {
  name: string;
  url: string;
  username: string;
  password: string;
}

function ServiceFields({
  draft,
  onChange,
  passwordSet,
}: {
  draft: ServiceDraft;
  onChange: (draft: ServiceDraft) => void;
  passwordSet: boolean;
}) {
  const { t } = useLingui();
  const [taken, setTaken] = useState<'login' | 'both' | null>(null);
  const pasted = useRef(false);
  /** Moves a login and password out of the address into their fields, over what they held. */
  function takeCredentials(url: string): boolean {
    const found = credentialsIn(url);
    if (found === null) return false;
    onChange({
      ...draft,
      url: found.url,
      username: found.username,
      password: found.password === '' ? draft.password : found.password,
    });
    setTaken(found.password === '' ? 'login' : 'both');
    return true;
  }
  return (
    <>
      <TextField
        label={t`Name`}
        value={draft.name}
        onChange={(name) => onChange({ ...draft, name })}
        isRequired
      />
      <TextField
        label={t`Address`}
        value={draft.url}
        onChange={(url) => {
          const fromPaste = pasted.current;
          pasted.current = false;
          if (!fromPaste || !takeCredentials(url)) onChange({ ...draft, url });
        }}
        onPaste={() => {
          pasted.current = true;
        }}
        onBlur={() => takeCredentials(draft.url)}
        isRequired
        placeholder="http://192.168.1.30:7912"
        description={t`Spoolman's http or https address.`}
      />
      {taken !== null && (
        <p role="status" className="m-0 -mt-2 text-meta text-muted">
          {taken === 'both'
            ? t`Login and password taken from the address.`
            : t`Login taken from the address.`}
        </p>
      )}
      <TextField
        label={t`Login`}
        value={draft.username}
        onChange={(username) => {
          setTaken(null);
          onChange({ ...draft, username });
        }}
        autoComplete="off"
        description={t`Only when Spoolman sits behind a login. Leave empty otherwise.`}
      />
      {draft.username.trim() !== '' && (
        <TextField
          label={t`Password`}
          type="password"
          value={draft.password}
          onChange={(password) => onChange({ ...draft, password })}
          autoComplete="new-password"
          {...(passwordSet
            ? {
                description: t`Leave empty to keep the saved password. A new address or login needs the password again.`,
              }
            : {})}
        />
      )}
    </>
  );
}

/** The body of a save: a login only when one is given, a password only when one is typed. */
function serviceBody(typed: ServiceDraft) {
  // An address sent with Enter before the field was left may still carry its login.
  const found = credentialsIn(typed.url);
  const draft =
    found === null
      ? typed
      : {
          ...typed,
          url: found.url,
          username: found.username,
          password: found.password === '' ? typed.password : found.password,
        };
  const username = draft.username.trim();
  return {
    name: draft.name.trim(),
    url: draft.url.trim(),
    username: username === '' ? null : username,
    ...(username !== '' && draft.password !== '' ? { password: draft.password } : {}),
  };
}

/** The form for a farm without a Spoolman. */
function AddSpoolman() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const titleId = useId();
  const [draft, setDraft] = useState<ServiceDraft>({
    name: 'Spoolman',
    url: '',
    username: '',
    password: '',
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = draft.name.trim() !== '' && draft.url.trim() !== '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.POST('/api/external-services', {
        body: { type: 'spoolman', ...serviceBody(draft) },
      });
      if (data === undefined) setError(errorMessage(refused));
      else void queryClient.invalidateQueries({ queryKey: EXTERNAL_SERVICES_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      aria-labelledby={titleId}
      onSubmit={(event) => void submit(event)}
      className="surface flex flex-col gap-4 p-4"
    >
      <h3 id={titleId} className="m-0 font-semibold text-label">
        <Trans>Add Spoolman</Trans>
      </h3>
      <ServiceFields draft={draft} onChange={setDraft} passwordSet={false} />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <Button
        type="submit"
        variant="brass"
        className="self-start"
        isPending={pending}
        isDisabled={!ready}
      >
        <Trans>Add</Trans>
      </Button>
    </form>
  );
}

/** Changes the address, name or login of the farm's Spoolman. */
function ServiceDialog({
  service,
  isOpen,
  onClose,
  onSaved,
}: {
  service: Service;
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const initial = (): ServiceDraft => ({
    name: service.name,
    url: service.url,
    username: service.username ?? '',
    password: '',
  });
  const [draft, setDraft] = useState<ServiceDraft>(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the form starts again on each opening
  useEffect(() => {
    if (isOpen) {
      setDraft(initial());
      setError(null);
    }
  }, [isOpen]);
  const ready = draft.name.trim() !== '' && draft.url.trim() !== '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.PATCH('/api/external-services/{id}', {
        params: { path: { id: service.id } },
        body: serviceBody(draft),
      });
      if (data === undefined) setError(errorMessage(refused));
      else {
        onSaved();
        onClose();
      }
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  async function forgetPassword() {
    const { data, error: refused } = await api.DELETE('/api/external-services/{id}/password', {
      params: { path: { id: service.id } },
    });
    if (data === undefined) setError(errorMessage(refused));
    else onSaved();
  }

  return (
    <Modal
      title={t`Change Spoolman`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <ServiceFields draft={draft} onChange={setDraft} passwordSet={service.passwordSet} />
        {service.passwordSet && (
          <Button variant="quiet" className="self-start" onPress={() => void forgetPassword()}>
            <Trans>Forget the saved password</Trans>
          </Button>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={!ready}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Which Spoolman each printer reports, against the farm's one. */
function PrinterChecks({ printers }: { printers: ServicesBody['printers'] }) {
  const { t } = useLingui();
  const titleId = useId();
  const looks: Record<
    PrinterCheck,
    { label: string; tone: string; meaning: string; warn: boolean }
  > = {
    same: {
      label: t`Same`,
      tone: 'text-done border-done/40',
      meaning: t`Its spools are known by filament.`,
      warn: false,
    },
    other: {
      label: t`Uses another Spoolman`,
      tone: 'text-check border-check/40',
      meaning: t`Its spool counts as an unknown filament until this is fixed.`,
      warn: true,
    },
    unknown: {
      label: t`No Spoolman`,
      tone: 'text-muted border-rule',
      meaning: t`Uses a filament entered by hand.`,
      warn: false,
    },
  };
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="m-0 font-semibold text-heading">
          <Trans>Printers and this Spoolman</Trans>
        </h2>
        <p className="m-0 text-muted">
          <Trans>Each printer that reports a Spoolman is checked against the farm’s.</Trans>
        </p>
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left font-medium text-meta text-muted">
            <th className="border-rule border-b px-3 py-2.5 font-medium">
              <Trans>Printer</Trans>
            </th>
            <th className="border-rule border-b px-3 py-2.5 font-medium">
              <Trans>Spoolman</Trans>
            </th>
            <th className="hidden border-rule border-b px-3 py-2.5 font-medium sm:table-cell">
              <Trans>Meaning</Trans>
            </th>
          </tr>
        </thead>
        <tbody>
          {printers.map((printer) => {
            const look = looks[printer.check];
            return (
              <tr
                key={printer.id}
                className="[&:not(:last-child)>td]:border-rule [&:not(:last-child)>td]:border-b"
              >
                <td className="px-3 py-2 font-medium">{printer.name}</td>
                <td className="px-3 py-2">
                  <span
                    className={`inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 text-meta ${look.tone}`}
                  >
                    {look.warn && <WarningAlt size={14} aria-hidden="true" />}
                    {look.label}
                  </span>
                  <span className="mt-1 block text-meta text-muted sm:hidden">{look.meaning}</span>
                </td>
                <td className="hidden px-3 py-2 text-muted sm:table-cell">{look.meaning}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Farm settings > External services (decision 19): the programs the farm talks to. */
export function ExternalServices({
  initialSection = 'spoolman',
}: {
  initialSection?: ExternalServiceSection | undefined;
}) {
  const { t } = useLingui();
  const [section, setSection] = useState<ExternalServiceSection>(initialSection);
  return (
    <SectionList
      label={t`External services`}
      current={section}
      onChange={setSection}
      sections={[
        { id: 'spoolman', label: 'Spoolman' },
        { id: 'github', label: 'GitHub' },
        { id: 'telegram', label: 'Telegram' },
        { id: 'google', label: 'Google' },
        { id: 'ai', label: t`AI` },
      ]}
    >
      {section === 'spoolman' && <SpoolmanSection />}
      {/* Stays mounted: a token typed here must survive a look at another section. */}
      <div hidden={section !== 'github'}>
        <GitHubTokenForm />
      </div>
      {section === 'telegram' && <TelegramBot />}
      {/* Stays mounted for the same reason: a typed client secret. */}
      <div hidden={section !== 'google'} className="flex min-w-0 flex-col gap-6">
        <GoogleSettings />
      </div>
      {section === 'ai' && <AiConnections />}
    </SectionList>
  );
}
