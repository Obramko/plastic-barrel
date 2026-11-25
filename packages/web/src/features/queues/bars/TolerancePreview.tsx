import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { useSaveSettings } from '../../../app/settings.ts';
import { Alert } from '../../../ui/Alert.tsx';
import { Button } from '../../../ui/Button.tsx';
import { NumberField } from '../../../ui/NumberField.tsx';
import { bounds, useSettingTexts } from '../../settings/texts.ts';

/**
 * The visit tolerance the time bars play their visits with. A changed number only plays the bars
 * again; the farm keeps its own until a person who manages settings saves it.
 */
export function ToleranceField({
  value,
  onChange,
}: {
  /** The tolerance the bars play, in minutes. */
  value: number;
  onChange: (minutes: number) => void;
}) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  return (
    <NumberField
      label={texts.toleranceLabel}
      labelSize="small"
      value={value}
      onChange={onChange}
      {...bounds('visitToleranceMin')}
      incrementLabel={t`A minute more`}
      decrementLabel={t`A minute less`}
      description={t`Change it to see the visits and plates with another tolerance. The farm keeps its own until you save.`}
    />
  );
}

/** What the bars show while they play another tolerance than the farm's, with Save and Back. */
export function TolerancePreview({
  preview,
  farm,
  mayManage,
  onSaved,
  onBack,
}: {
  preview: number;
  farm: number;
  /** Whether the person may change the farm's settings. */
  mayManage: boolean;
  onSaved: () => void;
  onBack: () => void;
}) {
  const save = useSaveSettings();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div role="status" className="flex flex-col gap-2">
      <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
        <span>
          <Trans>
            The bars show visits with a {preview} min tolerance. The farm plans with {farm} min.
          </Trans>
        </span>
        {mayManage ? (
          <Button
            isPending={pending}
            onPress={async () => {
              setPending(true);
              setError(null);
              const result = await save.farm({ visitToleranceMin: preview });
              setPending(false);
              if (result.ok) onSaved();
              else setError(result.error ?? '');
            }}
          >
            <Trans>Save {preview} min for the farm</Trans>
          </Button>
        ) : (
          <span>
            <Trans>A person who manages the settings can save it.</Trans>
          </span>
        )}
        <Button variant="quiet" isDisabled={pending} onPress={onBack}>
          <Trans>Back to {farm} min</Trans>
        </Button>
      </p>
      {error !== null && (
        <Alert tone="error">
          {error === '' ? (
            <Trans>Could not save the tolerance.</Trans>
          ) : (
            <Trans>Could not save the tolerance: {error}</Trans>
          )}
        </Alert>
      )}
    </div>
  );
}
