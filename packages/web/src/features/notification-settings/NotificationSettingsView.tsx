import { useLingui } from '@lingui/react/macro';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { SectionList } from '../../ui/SectionList.tsx';
import { GoogleChatPanel } from '../account/GoogleChatPanel.tsx';
import { QuietHoursPanel } from '../account/QuietHoursPanel.tsx';
import { TelegramPanel } from '../account/TelegramPanel.tsx';
import { PushPanel } from '../push/PushPanel.tsx';
import { MyNotificationSettings, WithSettings } from '../settings/MySettings.tsx';
import { FarmDefaults, FarmGeneral, FarmGroups } from './FarmSections.tsx';
import { FARM_SECTIONS, type NotificationSection } from './sections.ts';

/**
 * Notification settings (release spec 5.1): the person's channels and what reaches them, and for an
 * administrator the farm's group chats, its defaults for people and its timings, one section at a
 * time from a list on the left.
 */
export function NotificationSettingsView({
  section,
  onSectionChange,
}: {
  section: NotificationSection;
  onSectionChange: (section: NotificationSection) => void;
}) {
  const { t } = useLingui();
  const me = useMe().data;
  const admin = me != null && can(me, 'settings.manage');
  const mine = t`Mine`;
  const farm = t`Farm`;
  const sections = [
    { id: 'channels' as const, label: t`My channels`, group: mine },
    { id: 'what-and-when' as const, label: t`What and when`, group: mine },
    ...(admin
      ? [
          { id: 'groups' as const, label: t`Groups`, group: farm },
          { id: 'defaults' as const, label: t`Defaults for people`, group: farm },
          { id: 'general' as const, label: t`General`, group: farm },
        ]
      : []),
  ];
  const current = !admin && FARM_SECTIONS.includes(section) ? 'what-and-when' : section;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t`Notification settings`} />
      <SectionList
        label={t`Notification settings`}
        sections={sections}
        current={current}
        onChange={onSectionChange}
      >
        {current === 'channels' && (
          <>
            <p className="m-0 max-w-prose text-muted">
              {t`The app shows every notification. Turn on push or link a chat to get them while it is closed.`}
            </p>
            <PushPanel />
            <TelegramPanel />
            <GoogleChatPanel />
          </>
        )}
        {current === 'what-and-when' && (
          <>
            <MyNotificationSettings />
            <QuietHoursPanel />
          </>
        )}
        {current === 'groups' && <FarmGroups />}
        {current === 'defaults' && (
          <WithSettings>{(settings) => <FarmDefaults farm={settings.farm} />}</WithSettings>
        )}
        {current === 'general' && (
          <WithSettings>{(settings) => <FarmGeneral farm={settings.farm} />}</WithSettings>
        )}
      </SectionList>
    </div>
  );
}
