import { useLingui } from '@lingui/react/macro';
import { type ReactNode, useEffect, useState } from 'react';
import { can, useMe } from '../../../app/session.ts';
import { loadSystemMessages, systemMessagesLoaded } from '../../../i18n/i18n.ts';
import { SectionList } from '../../../ui/SectionList.tsx';
import type { SystemSection } from '../settingsTabs.ts';
import { BackupSection } from './BackupSection.tsx';
import { DebugLogsSection } from './DebugLogsSection.tsx';
import { HealthSection } from './HealthSection.tsx';

export interface SystemTabProps {
  /** Stands in until the tab's messages have loaded. */
  loading: ReactNode;
  /** The section the address names; the first the person may use otherwise. */
  section?: SystemSection | undefined;
  /** Hears a change of section, so the page keeps it in its address. */
  onSectionChange?: (section: SystemSection) => void;
}

/**
 * The System tab of the farm settings: the manager's own health (`system.view`), its debug logs
 * (`logs.manage`) and the backup of the farm (`farm.backup`, `farm.restore`), with a list on the
 * left when a person may use more than one. Its messages are a catalog of their own, loaded when
 * the tab first shows.
 */
export function SystemTab({ loading, section, onSectionChange }: SystemTabProps) {
  const { t, i18n } = useLingui();
  const locale = i18n.locale;
  const [, setLoaded] = useState(0);
  const ready = systemMessagesLoaded(locale);
  // The tab's messages came with it; a language switched to later loads its own before it shows.
  useEffect(() => {
    if (ready) return;
    let current = true;
    void loadSystemMessages(locale).then(() => {
      if (current) setLoaded((count) => count + 1);
    });
    return () => {
      current = false;
    };
  }, [locale, ready]);
  const me = useMe().data;
  const usable: Record<SystemSection, boolean> = {
    health: me != null && can(me, 'system.view'),
    logs: me != null && can(me, 'logs.manage'),
    backup: me != null && (can(me, 'farm.backup') || can(me, 'farm.restore')),
  };
  const first: SystemSection = usable.health ? 'health' : usable.logs ? 'logs' : 'backup';
  const [own, setOwn] = useState<SystemSection>(section ?? first);
  const wanted = section ?? own;
  const part = usable[wanted] ? wanted : first;
  if (!ready) return loading;
  const shown =
    part === 'health' ? (
      <HealthSection />
    ) : part === 'logs' ? (
      <DebugLogsSection />
    ) : (
      <BackupSection onRestoreStart={() => onSectionChange?.('backup')} />
    );
  const sections = [
    { id: 'health' as const, label: t`Health` },
    { id: 'logs' as const, label: t`Debug logs` },
    { id: 'backup' as const, label: t`Backup` },
  ].filter((entry) => usable[entry.id]);
  if (sections.length < 2) return shown;
  return (
    <SectionList
      label={t`Parts of the system tab`}
      current={part}
      onChange={(next) => {
        setOwn(next);
        onSectionChange?.(next);
      }}
      sections={sections}
    >
      {shown}
    </SectionList>
  );
}
