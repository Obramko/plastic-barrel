import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiError, type SettingsBody, useApi } from '../../app/api.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { useSize } from '../files/VersionFiles.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds } from './texts.ts';

type Values = Pick<
  SettingsBody['farm'],
  'versionFilesCleanup' | 'versionFilesKeep' | 'versionFilesKeepDays'
>;

/** What the numbers on screen would delete now, saved or not. */
function Freed({ keep, days }: { keep: number; days: number }) {
  const { t } = useLingui();
  const api = useApi();
  const size = useSize();
  const { data, isError } = useQuery({
    queryKey: ['version-file-cleanup', keep, days],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/files/version-cleanup', {
        params: { query: { keep, days } },
      });
      if (data === undefined) throw new ApiError('GET /api/files/version-cleanup', response.status);
      return data;
    },
    placeholderData: keepPreviousData,
    // The answer changes with every print and new version, so a visit asks again.
    staleTime: 0,
  });
  const freed = size(data?.bytes ?? 0);
  const versions = data?.versions ?? 0;
  return (
    <section
      aria-label={t`What it would free now`}
      className="flex flex-col gap-1 rounded-surface border border-rule bg-surface p-4"
    >
      <h4 className="m-0 font-medium text-body">
        <Trans>What it would free now</Trans>
      </h4>
      <p className="m-0" aria-live="polite">
        {isError ? (
          <Trans>Could not count the files.</Trans>
        ) : data === undefined ? (
          <Trans>Counting the files…</Trans>
        ) : versions === 0 ? (
          <Trans>With these numbers there is nothing to delete.</Trans>
        ) : (
          t({
            message: plural(versions, {
              one: `${freed}: the file of # version.`,
              other: `${freed}: the files of # versions.`,
            }),
          })
        )}
      </p>
    </section>
  );
}

/** Farm settings, Files, Old versions: which plate version files the farm lets go (12.4ba). */
export function OldVersionsFields({
  values,
  onChange,
}: {
  values: Values;
  onChange: (changes: Partial<Values>) => void;
}) {
  const { t } = useLingui();
  return (
    <FieldGroup legend={t`Old versions`}>
      <Switch
        isSelected={values.versionFilesCleanup === 'on'}
        onChange={(on) => onChange({ versionFilesCleanup: on ? 'on' : 'off' })}
      >
        <Trans>Delete the files of old plate versions</Trans>
      </Switch>
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          The farm checks every hour. When a version is past both limits below, its sliced file and
          its slicer project are deleted. Its counts, picture and print history stay, but it cannot
          print again, and the farm cannot make the version again without the project. The current
          version always keeps its files. Deleted files cannot be brought back.
        </Trans>
      </p>
      <NumberField
        label={t`Newest versions of a plate to keep`}
        value={values.versionFilesKeep}
        onChange={(value) => value !== null && onChange({ versionFilesKeep: value })}
        {...bounds('versionFilesKeep')}
        labelAside={<SettingLevels setting="versionFilesKeep" editing="farm" />}
        incrementLabel={t`A version more`}
        decrementLabel={t`A version less`}
        description={t`3 keeps the files of versions 4, 5 and 6 of a plate that has six.`}
      />
      <NumberField
        label={t`Days since the last print`}
        value={values.versionFilesKeepDays}
        onChange={(value) => value !== null && onChange({ versionFilesKeepDays: value })}
        {...bounds('versionFilesKeepDays')}
        labelAside={<SettingLevels setting="versionFilesKeepDays" editing="farm" />}
        incrementLabel={t`A day more`}
        decrementLabel={t`A day less`}
        description={t`An older version printed within these days keeps its file. One that never printed counts from the day it was made.`}
      />
      <Freed keep={values.versionFilesKeep} days={values.versionFilesKeepDays} />
    </FieldGroup>
  );
}
