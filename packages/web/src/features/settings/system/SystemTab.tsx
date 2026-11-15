import { useLingui } from '@lingui/react/macro';
import { type ReactNode, useEffect, useState } from 'react';
import { can, useMe } from '../../../app/session.ts';
import { loadSystemMessages, systemMessagesLoaded } from '../../../i18n/i18n.ts';
import { SectionList } from '../../../ui/SectionList.tsx';
import { DebugLogsSection } from './DebugLogsSection.tsx';
import { HealthSection } from './HealthSection.tsx';

type Part = 'health' | 'logs';

/**
 * The System tab of the farm settings: the manager's own health (`system.view`) and its debug logs
 * (`logs.manage`), with a list on the left when a person may use both. Its messages are a catalog
 * of their own, loaded when the tab first shows; `loading` stands in until then.
 */
export function SystemTab({ loading }: { loading: ReactNode }) {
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
  const health = me != null && can(me, 'system.view');
  const logs = me != null && can(me, 'logs.manage');
  const [part, setPart] = useState<Part>(health ? 'health' : 'logs');
  if (!ready) return loading;
  if (!(health && logs)) return health ? <HealthSection /> : <DebugLogsSection />;
  return (
    <SectionList
      label={t`Parts of the system tab`}
      current={part}
      onChange={setPart}
      sections={[
        { id: 'health', label: t`Health` },
        { id: 'logs', label: t`Debug logs` },
      ]}
    >
      {part === 'health' ? <HealthSection /> : <DebugLogsSection />}
    </SectionList>
  );
}
