import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import type { SettingsBody } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LanguageSwitch } from '../../app/LanguageSwitch.tsx';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { type FarmSettingsChanges, useSaveSettings, useSettings } from '../../app/settings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { GitHubTokenForm } from './GitHubTokenForm.tsx';
import { FarmPersonalisation, PERSONALISATION_KEYS } from './Personalisation.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { FARM_SETTINGS_TABS, type FarmSettingsTab } from './settingsTabs.ts';
import { bounds, useSettingTexts } from './texts.ts';

type FarmSettings = SettingsBody['farm'];

/** The settings on the Personalisation tab; this form leaves them alone. */
const ELSEWHERE: ReadonlySet<string> = new Set(PERSONALISATION_KEYS);

/** The farm's own values that differ from what is stored, as a partial update. */
function changed(draft: FarmSettings, stored: FarmSettings): FarmSettingsChanges {
  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(draft) as (keyof FarmSettings)[]) {
    if (!ELSEWHERE.has(key) && draft[key] !== stored[key]) changes[key] = draft[key];
  }
  return changes as FarmSettingsChanges;
}

function FarmSettingsForm({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const now = useNow(60 * 60 * 1000);
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  function set<K extends keyof FarmSettings>(key: K, value: FarmSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }

  const changes = changed(draft, farm);

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes));
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={t`Farm settings`}
      submitLabel={t`Save farm settings`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={submit}
    >
      <LanguageSwitch
        value={draft.language}
        onChange={(language) => set('language', language)}
        description={t`For everyone who has not chosen their own, and for group chats.`}
        labelAside={<SettingLevels setting="language" editing="farm" />}
      />
      <TimeZoneField
        label={texts.timeZoneLabel}
        value={draft.timeZone}
        onChange={(zone) => set('timeZone', zone)}
        now={now}
        description={t`Times are shown in this zone to everyone who has not chosen their own.`}
        labelAside={<SettingLevels setting="timeZone" editing="farm" />}
      />
      <NumberField
        label={texts.toleranceLabel}
        value={draft.visitToleranceMin}
        onChange={(value) => set('visitToleranceMin', value)}
        {...bounds('visitToleranceMin')}
        labelAside={<SettingLevels setting="visitToleranceMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.toleranceHelp}
      />
      <NumberField
        label={texts.intervalLabel}
        value={draft.visitIntervalMin}
        onChange={(value) => set('visitIntervalMin', value)}
        {...bounds('visitIntervalMin')}
        labelAside={<SettingLevels setting="visitIntervalMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.intervalHelp}
      />
      <NumberField
        label={texts.idleLabel}
        value={draft.visitIdleAllowance}
        onChange={(value) => set('visitIdleAllowance', value)}
        {...bounds('visitIdleAllowance')}
        labelAside={<SettingLevels setting="visitIdleAllowance" editing="farm" />}
        incrementLabel={t`A printer more`}
        decrementLabel={t`A printer less`}
        description={texts.idleHelp}
      />
      <FieldGroup
        legend={texts.clearingLabel}
        description={texts.clearingHelp}
        legendAside={<SettingLevels setting="clearMinS" editing="farm" />}
      >
        <NumberField
          label={texts.clearMinLabel}
          value={draft.clearMinS}
          onChange={(value) => set('clearMinS', value)}
          {...bounds('clearMinS')}
          incrementLabel={t`A second more`}
          decrementLabel={t`A second less`}
          description={texts.clearMinHelp}
        />
        <NumberField
          label={texts.clearMaxLabel}
          value={draft.clearMaxS}
          onChange={(value) => set('clearMaxS', value)}
          {...bounds('clearMaxS')}
          incrementLabel={t`A second more`}
          decrementLabel={t`A second less`}
          description={texts.clearMaxHelp}
        />
      </FieldGroup>
      <NumberField
        label={texts.coolingLabel}
        value={draft.coolingMin}
        onChange={(value) => set('coolingMin', value)}
        {...bounds('coolingMin')}
        labelAside={<SettingLevels setting="coolingMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.coolingHelp}
      />
      <NumberField
        label={texts.offlineLabel}
        value={draft.offlineNotifyMin}
        onChange={(value) => set('offlineNotifyMin', value)}
        {...bounds('offlineNotifyMin')}
        labelAside={<SettingLevels setting="offlineNotifyMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.offlineHelp}
      />
      <NumberField
        label={texts.groupLabel}
        value={draft.telegramGroupS}
        onChange={(value) => set('telegramGroupS', value)}
        {...bounds('telegramGroupS')}
        labelAside={<SettingLevels setting="telegramGroupS" editing="farm" />}
        incrementLabel={t`A second more`}
        decrementLabel={t`A second less`}
        description={texts.groupHelp}
      />
      <NumberField
        label={texts.onMyWayLabel}
        value={draft.onMyWayTimeoutMin}
        onChange={(value) => set('onMyWayTimeoutMin', value)}
        {...bounds('onMyWayTimeoutMin')}
        labelAside={<SettingLevels setting="onMyWayTimeoutMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.onMyWayHelp}
      />
      <NumberField
        label={texts.hostLimitLabel}
        value={draft.hostTemperatureLimitC}
        onChange={(value) => set('hostTemperatureLimitC', value)}
        {...bounds('hostTemperatureLimitC')}
        labelAside={<SettingLevels setting="hostTemperatureLimitC" editing="farm" />}
        incrementLabel={t`A degree more`}
        decrementLabel={t`A degree less`}
        description={texts.hostLimitHelp}
      />
      <NumberField
        label={texts.mcuLimitLabel}
        value={draft.mcuTemperatureLimitC}
        onChange={(value) => set('mcuTemperatureLimitC', value)}
        {...bounds('mcuTemperatureLimitC')}
        labelAside={<SettingLevels setting="mcuTemperatureLimitC" editing="farm" />}
        incrementLabel={t`A degree more`}
        decrementLabel={t`A degree less`}
        description={texts.mcuLimitHelp}
      />
      <NumberField
        label={texts.backupIntervalLabel}
        value={draft.configBackupIntervalH}
        onChange={(value) => set('configBackupIntervalH', value)}
        {...bounds('configBackupIntervalH')}
        labelAside={<SettingLevels setting="configBackupIntervalH" editing="farm" />}
        incrementLabel={t`An hour more`}
        decrementLabel={t`An hour less`}
        description={texts.backupIntervalHelp}
      />
      <NumberField
        label={texts.backupKeepLabel}
        value={draft.configBackupKeepVersions}
        onChange={(value) => set('configBackupKeepVersions', value)}
        {...bounds('configBackupKeepVersions')}
        labelAside={<SettingLevels setting="configBackupKeepVersions" editing="farm" />}
        incrementLabel={t`One version more`}
        decrementLabel={t`One version less`}
        description={texts.backupKeepHelp}
      />
    </SettingsForm>
  );
}

export interface FarmSettingsViewProps {
  /** The tab shown; the page keeps it in its address. Without it the view keeps its own. */
  tab?: FarmSettingsTab;
  onTabChange?: (tab: FarmSettingsTab) => void;
}

/**
 * The farm-wide defaults (`settings.manage`) in two tabs: General, and Personalisation for how the
 * app looks (spec 9.4a). Each person may override some on their account page.
 */
export function FarmSettingsView({ tab, onTabChange }: FarmSettingsViewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const allowed = me != null && can(me, 'settings.manage');
  const settings = useSettings();
  const [ownTab, setOwnTab] = useState<FarmSettingsTab>('general');
  const current = tab ?? ownTab;
  const changeTab = onTabChange ?? setOwnTab;

  return (
    <>
      <PageHeader title={t`Farm settings`} />
      {!allowed ? (
        <p className="m-0 text-muted">
          <Trans>Farm settings need the settings.manage permission.</Trans>
        </p>
      ) : settings.data === undefined ? (
        <p role={settings.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {settings.isError ? (
            <Trans>Could not load the settings.</Trans>
          ) : (
            <Trans>Loading the settings…</Trans>
          )}
        </p>
      ) : (
        <Tabs
          selectedKey={current}
          onSelectionChange={(key) => {
            const next = FARM_SETTINGS_TABS.find((name) => name === key);
            if (next !== undefined) changeTab(next);
          }}
          className="flex min-w-0 max-w-[62.5rem] flex-col gap-6"
        >
          <TabList aria-label={t`Farm settings`} className={PAGE_TAB_LIST_CLASS}>
            <Tab id="general" className={PAGE_TAB_CLASS}>
              <Trans>General</Trans>
            </Tab>
            <Tab id="personalisation" className={PAGE_TAB_CLASS}>
              <Trans>Personalisation</Trans>
            </Tab>
          </TabList>
          <TabPanel id="general" className={PAGE_TAB_PANEL_CLASS}>
            <FarmSettingsForm farm={settings.data.farm} />
            <GitHubTokenForm />
          </TabPanel>
          <TabPanel id="personalisation" className={PAGE_TAB_PANEL_CLASS}>
            <FarmPersonalisation settings={settings.data} />
          </TabPanel>
        </Tabs>
      )}
    </>
  );
}
