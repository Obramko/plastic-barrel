import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import type { SettingsBody } from '../../app/api.ts';
import { useSaveSettings } from '../../app/settings.ts';
import { Section } from '../../ui/Section.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';

type FarmSettings = SettingsBody['farm'];

/** The settings the Features section owns; the rest of General leaves them alone. */
export const FEATURE_KEYS = ['printBlocksFeature', 'aiClientsFeature'] as const;

/**
 * Farm settings > General > Features (decision 20): optional parts of the app the farm may switch
 * off. A switched-off feature leaves the menu and the screens; what it stored is kept.
 */
export function FarmFeaturesForm({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [blocks, setBlocks] = useState(farm.printBlocksFeature === 'on');
  const [clients, setClients] = useState(farm.aiClientsFeature === 'on');
  const [state, setState] = useState<SaveState>('idle');
  const onOff = (on: boolean) => (on ? ('on' as const) : ('off' as const));
  const changes = {
    ...(blocks !== (farm.printBlocksFeature === 'on') ? { printBlocksFeature: onOff(blocks) } : {}),
    ...(clients !== (farm.aiClientsFeature === 'on') ? { aiClientsFeature: onOff(clients) } : {}),
  };
  const dirty = Object.keys(changes).length > 0;

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes));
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
            isSelected={blocks}
            onChange={(on) => {
              setBlocks(on);
              setState('idle');
            }}
            aria-describedby="feature-blocks-help"
          >
            <Trans>Print blocks</Trans>
          </Switch>
          <p id="feature-blocks-help" className="m-0 max-w-prose text-meta text-muted">
            <Trans>
              Off: no Print blocks page, no strip and no warnings, and blocks hold nothing back. The
              blocks you set are kept and work again when you turn this on.
            </Trans>
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Switch
            isSelected={clients}
            onChange={(on) => {
              setClients(on);
              setState('idle');
            }}
            aria-describedby="feature-ai-clients-help"
          >
            <Trans>AI clients</Trans>
          </Switch>
          <p id="feature-ai-clients-help" className="m-0 max-w-prose text-meta text-muted">
            <Trans>
              On: whoever may connect AI clients can let Claude or another AI read printers, queues
              and prints, orders and customers, people, spools and catalog, as far as they see them
              themselves. It changes nothing at the farm, and what it reads goes to that AI’s
              company. Off: every connected client is cut off, and works again when you turn this
              on.
            </Trans>
          </p>
        </div>
      </SettingsForm>
    </Section>
  );
}
