import { Download } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Api, ApiError, errorMessage, useApi } from '../../../app/api.ts';
import { useBytes } from '../../../app/units.ts';
import { Alert } from '../../../ui/Alert.tsx';
import { buttonClass } from '../../../ui/Button.tsx';
import { Checkbox } from '../../../ui/Checkbox.tsx';
import { Section } from '../../../ui/Section.tsx';

type Logs = paths['/api/system/logs']['get']['responses'][200]['content']['application/json'];
type Category = Logs['available'][number];

const LOGS_KEY = ['system', 'logs'] as const;

function logsQuery(api: Api) {
  return queryOptions({
    queryKey: LOGS_KEY,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/system/logs');
      if (data === undefined) throw new ApiError('GET /api/system/logs', response.status);
      return data;
    },
    // How full the log is changes while the section is open.
    refetchInterval: 15_000,
  });
}

function useCategoryTexts(): Record<Category, { label: string; hint: string }> {
  const { t } = useLingui();
  return {
    'printer-link': {
      label: t`Printer connection`,
      hint: t`Connecting to Moonraker, dropped sockets and the wait before the next try, failed requests, Klipper not ready.`,
    },
    'printer-state': {
      label: t`Printer state`,
      hint: t`Each change of a printer's connection, Klipper state, job, technical state, check and mode, with the value before and after.`,
    },
    scheduler: {
      label: t`Scheduler`,
      hint: t`Each decision run (why it ran, how long it took, what each printer got) and scheduled starts.`,
    },
    notifications: {
      label: t`Notifications and bots`,
      hint: t`Notifications raised and closed; browsers, kiosks and bots connecting to the live stream.`,
    },
    uploads: {
      label: t`Uploads`,
      hint: t`Uploads in parts opened, finished, refused and cleaned up, and files waiting for a plate.`,
    },
    lights: {
      label: t`Lights`,
      hint: t`Light commands and failed camera lights.`,
    },
    requests: {
      label: t`API requests`,
      hint: t`Every request to the server with its time and answer. Fills the log fast.`,
    },
  };
}

/**
 * Debug logs by category (F74): each checkbox takes effect at once, and the export downloads the
 * recent log for a bug report.
 */
export function DebugLogsSection() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const logs = useQuery(logsQuery(api));
  const texts = useCategoryTexts();
  const bytes = useBytes();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showPeople, setShowPeople] = useState(false);

  if (logs.data === undefined) {
    return (
      <p role={logs.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {logs.isError ? (
          <Trans>Could not load the debug logs.</Trans>
        ) : (
          <Trans>Loading the debug logs…</Trans>
        )}
      </p>
    );
  }
  const data = logs.data;

  async function toggle(category: Category, on: boolean) {
    const wanted = data.available.filter((name) =>
      name === category ? on : data.categories.includes(name),
    );
    setSaving(true);
    setProblem(null);
    const { data: saved, error } = await api.PUT('/api/system/logs', {
      body: { categories: wanted },
    });
    setSaving(false);
    if (saved === undefined) {
      setProblem(errorMessage(error) ?? t`The change was not saved.`);
      return;
    }
    queryClient.setQueryData(LOGS_KEY, saved);
  }

  const people = showPeople ? 'shown' : 'hidden';
  return (
    <div className="flex max-w-[50rem] flex-col gap-6">
      <Section title={t`Categories`} divider={false}>
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            Detailed entries for the parts you tick, from now on and without a restart. Warnings and
            errors are always kept. Turn a category off once the bug is caught.
          </Trans>
        </p>
        <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
          <legend className="sr-only">{t`Debug log categories`}</legend>
          {data.available.map((category) => (
            <div key={category} className="flex flex-col">
              <Checkbox
                isSelected={data.categories.includes(category)}
                isDisabled={saving}
                onChange={(on) => void toggle(category, on)}
                aria-describedby={`debug-hint-${category}`}
              >
                <span className="font-medium">{texts[category].label}</span>
              </Checkbox>
              <p
                id={`debug-hint-${category}`}
                className="m-0 ml-7 max-w-prose text-meta text-muted"
              >
                {texts[category].hint}
              </p>
            </div>
          ))}
        </fieldset>
        {problem !== null && <Alert tone="error">{problem}</Alert>}
      </Section>
      <Section title={t`Export`}>
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            One JSON Lines file to attach to a bug report: a header with the version, time zones,
            categories and farm settings, then one entry per line. Passwords, keys and tokens never
            reach the log.
          </Trans>
        </p>
        <p className="m-0 text-muted">
          {plural(data.entries, { one: '# entry', other: '# entries' })}
          {', '}
          <Trans>
            {bytes(data.bytes)} of {bytes(data.limits.bytes)}; the oldest go first, and a restart
            empties the log.
          </Trans>
        </p>
        <Checkbox isSelected={showPeople} onChange={setShowPeople}>
          <Trans>Keep printer and user names and addresses in the file</Trans>
        </Checkbox>
        <p className="-mt-3 m-0 ml-7 max-w-prose text-meta text-muted">
          <Trans>
            Off, they become ids such as “printer 3f2a9c10” and “[address]”, so the file can go to
            someone outside the farm.
          </Trans>
        </p>
        <div>
          <a
            href={`/api/system/logs/export?people=${people}`}
            download
            className={buttonClass('brass')}
          >
            <Download size={16} aria-hidden="true" />
            <Trans>Export the log</Trans>
          </a>
        </div>
      </Section>
    </div>
  );
}
