import { Settings } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { PageHeader } from '../../app/PageHeader.tsx';
import { SignOutButton } from '../../app/SignOutButton.tsx';
import { can, useMe } from '../../app/session.ts';
import { buttonClass } from '../../ui/Button.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { AiClientsPanel } from '../aiClients/AiClientsPanel.tsx';
import { useAiClientsFeature } from '../aiClients/queries.ts';
import { MySchedulePanel } from '../schedule/MySchedulePanel.tsx';
import { MyGeneralSettings, MyLightSettings, MyVisitSettings } from '../settings/MySettings.tsx';
import { MyPersonalisation } from '../settings/Personalisation.tsx';
import { ACCOUNT_TABS, type AccountTab } from './accountTabs.ts';
import { GooglePanel } from './GooglePanel.tsx';
import { PasskeysPanel } from './PasskeysPanel.tsx';
import { PasswordPanel } from './PasswordPanel.tsx';
import { TokensPanel } from './TokensPanel.tsx';

export interface AccountViewProps {
  /** The tab shown; the page keeps it in its address. Without it the view keeps its own. */
  tab?: AccountTab;
  onTabChange?: (tab: AccountTab) => void;
}

/**
 * The signed-in user's own account in tabs: language and time zone, how visits are planned for
 * them, how the camera light follows them, where their notifications go, how the farm page looks to them, their password, their API tokens and the AI clients that read the
 * farm for them. Each tab saves on its own.
 */
export function AccountView({ tab, onTabChange }: AccountViewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const aiFeature = useAiClientsFeature() === true;
  const [ownTab, setOwnTab] = useState<AccountTab>('general');
  if (me == null) return null;
  const tokens = can(me, 'tokens.own');
  const lights = can(me, 'lights.use');
  const schedule = can(me, 'printers.operate');
  const aiClients = aiFeature && can(me, 'ai.connect');
  const wanted = tab ?? ownTab;
  // A link to a tab opens General for someone who may not use it.
  const current =
    (wanted === 'tokens' && !tokens) ||
    (wanted === 'lights' && !lights) ||
    (wanted === 'schedule' && !schedule) ||
    (wanted === 'ai-clients' && !aiClients)
      ? 'general'
      : wanted;
  const changeTab = onTabChange ?? setOwnTab;
  return (
    <>
      <PageHeader
        title={t`Your account`}
        summary={<span>{me.username}</span>}
        // On a phone the sidebar is gone, so signing out lives here.
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/notification-settings" className={buttonClass('plain')}>
              <Settings size={16} aria-hidden="true" />
              <Trans>Notification settings</Trans>
            </Link>
            <SignOutButton className="desk:hidden" />
          </div>
        }
      />
      <Tabs
        selectedKey={current}
        onSelectionChange={(key) => {
          const next = ACCOUNT_TABS.find((name) => name === key);
          if (next !== undefined) changeTab(next);
        }}
        className="flex min-w-0 max-w-[62.5rem] flex-col gap-6"
      >
        <TabList aria-label={t`Account`} className={PAGE_TAB_LIST_CLASS}>
          <Tab id="general" className={PAGE_TAB_CLASS}>
            <Trans>General</Trans>
          </Tab>
          <Tab id="visits" className={PAGE_TAB_CLASS}>
            <Trans>Visits</Trans>
          </Tab>
          {schedule && (
            <Tab id="schedule" className={PAGE_TAB_CLASS}>
              <Trans>Schedule</Trans>
            </Tab>
          )}
          {lights && (
            <Tab id="lights" className={PAGE_TAB_CLASS}>
              <Trans>Lights</Trans>
            </Tab>
          )}
          <Tab id="personalisation" className={PAGE_TAB_CLASS}>
            <Trans>Personalisation</Trans>
          </Tab>
          <Tab id="password" className={PAGE_TAB_CLASS}>
            <Trans>Password</Trans>
          </Tab>
          {tokens && (
            <Tab id="tokens" className={PAGE_TAB_CLASS}>
              <Trans>Tokens</Trans>
            </Tab>
          )}
          {aiClients && (
            <Tab id="ai-clients" className={PAGE_TAB_CLASS}>
              <Trans>AI clients</Trans>
            </Tab>
          )}
        </TabList>
        <TabPanel id="general" className={PAGE_TAB_PANEL_CLASS}>
          <MyGeneralSettings />
          <GooglePanel />
          <PasskeysPanel />
        </TabPanel>
        <TabPanel id="visits" className={PAGE_TAB_PANEL_CLASS}>
          <MyVisitSettings />
        </TabPanel>
        {schedule && (
          <TabPanel id="schedule" className={PAGE_TAB_PANEL_CLASS}>
            <MySchedulePanel />
          </TabPanel>
        )}
        {lights && (
          <TabPanel id="lights" className={PAGE_TAB_PANEL_CLASS}>
            <MyLightSettings />
          </TabPanel>
        )}
        <TabPanel id="personalisation" className={PAGE_TAB_PANEL_CLASS}>
          <MyPersonalisation />
        </TabPanel>
        <TabPanel id="password" className={PAGE_TAB_PANEL_CLASS}>
          <PasswordPanel />
        </TabPanel>
        {tokens && (
          <TabPanel id="tokens" className={PAGE_TAB_PANEL_CLASS}>
            <TokensPanel owned={me.permissions} />
          </TabPanel>
        )}
        {aiClients && (
          <TabPanel id="ai-clients" className={PAGE_TAB_PANEL_CLASS}>
            <AiClientsPanel />
          </TabPanel>
        )}
      </Tabs>
    </>
  );
}
