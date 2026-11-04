import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useSaveSettings } from '../../app/settings.ts';
import { Section } from '../../ui/Section.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

type FarmSettings = SettingsBody['farm'];

/** The settings the Features section owns; the rest of General leaves them alone. */
export const FEATURE_KEYS = ['stockFeature'] as const;

/**
 * Farm settings > General > Features (decision 20): optional parts of the app the farm may switch
 * off. A switched-off feature leaves the menu and the screens; what it stored is kept. Print blocks
 * get their switch here too once they can be turned off.
 */
export function FarmFeaturesForm({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [stock, setStock] = useState(farm.stockFeature === 'on');
  const [state, setState] = useState<SaveState>('idle');
  const dirty = stock !== (farm.stockFeature === 'on');

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm({ stockFeature: stock ? 'on' : 'off' }));
    setState(result);
    return result === 'saved';
  }

  return (
    <Section title={t`Features`}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Turn off what this farm does not use. A switched-off feature leaves the menu and the
          screens.
        </Trans>
      </p>
      <SettingsForm
        label={t`Features`}
        submitLabel={t`Save`}
        state={state}
        isDirty={dirty}
        onSave={submit}
      >
        <div className="flex flex-col gap-1">
          <Switch
            isSelected={stock}
            onChange={(on) => {
              setStock(on);
              setState('idle');
            }}
            aria-describedby="feature-stock-help"
          >
            <Trans>Stock</Trans>
          </Switch>
          <p id="feature-stock-help" className="m-0 max-w-prose text-meta text-muted">
            <Trans>
              Off: no Stock page and no stock columns. Orders print every part new, and the extras
              of a closed batch are not counted. The stock you already have is kept and counts again
              when you turn this on.
            </Trans>
          </p>
        </div>
      </SettingsForm>
    </Section>
  );
}
