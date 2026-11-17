import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { PageHeader } from '../../app/PageHeader.tsx';
import { SignOutButton } from '../../app/SignOutButton.tsx';
import { can, useMe } from '../../app/session.ts';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { MySchedulePanel } from '../schedule/MySchedulePanel.tsx';
import {
  MyGeneralSettings,
  MyLightSettings,
  MyNotificationSettings,
  MyVisitSettings,
} from '../settings/MySettings.tsx';
import { MyPersonalisation } from '../settings/Personalisation.tsx';
import { ACCOUNT_TABS, type AccountTab } from './accountTabs.ts';
import { GoogleChatPanel } from './GoogleChatPanel.tsx';
import { GooglePanel } from './GooglePanel.tsx';
import { PasswordPanel } from './PasswordPanel.tsx';
import { QuietHoursPanel } from './QuietHoursPanel.tsx';
import { TelegramPanel } from './TelegramPanel.tsx';
import { TokensPanel } from './TokensPanel.tsx';

export interface AccountViewProps {
  /** The tab shown; the page keeps it in its address. Without it the view keeps its own. */
  tab?: AccountTab;
  onTabChange?: (tab: AccountTab) => void;
}

/**
 * The signed-in user's own account in tabs: language and time zone, how visits are planned for
 * them, how the camera light follows them, where their notifications go, how the farm page looks to them, their password and their API tokens. Each tab saves on its own.
 */
export function AccountView({ tab, onTabChange }: AccountViewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const [ownTab, setOwnTab] = useState<AccountTab>('general');
  if (me == null) return null;
  const tokens = can(me, 'tokens.own');
  const lights = can(me, 'lights.use');
  const schedule = can(me, 'printers.operate');
  const wanted = tab ?? ownTab;
  // A link to a tab opens General for someone who may not use it.
  const current =
    (wanted === 'tokens' && !tokens) ||
    (wanted === 'lights' && !lights) ||
    (wanted === 'schedule' && !schedule)
      ? 'general'
      : wanted;
  const changeTab = onTabChange ?? setOwnTab;
  return (
    <>
      <PageHeader
        title={t`Your account`}
        summary={<span>{me.username}</span>}
        // On a phone the sidebar is gone, so signing out lives here.
        actions={<SignOutButton className="desk:hidden" />}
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
          <Tab id="notifications" className={PAGE_TAB_CLASS}>
            <Trans>Notifications</Trans>
          </Tab>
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
        </TabList>
        <TabPanel id="general" className={PAGE_TAB_PANEL_CLASS}>
          <MyGeneralSettings />
          <GooglePanel />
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
        {/* The person's notification settings and their chats in each channel; the in-app centre
            needs no setup. */}
        <TabPanel id="notifications" className={PAGE_TAB_PANEL_CLASS}>
          <MyNotificationSettings />
          <QuietHoursPanel />
          <TelegramPanel />
          <GoogleChatPanel />
        </TabPanel>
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
      </Tabs>
    </>
  );
}
