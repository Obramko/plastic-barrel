import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { isKnownState, type KnownState, STATE_ORDER, useStateLook } from './states.tsx';

/** "4 printing", "1 offline": how many printers are in each state, for states that occur. */
export function StateSummary({ printers }: { printers: PrinterView[] }) {
  const { t } = useLingui();
  const look = useStateLook();
  const counts = new Map<KnownState, number>();
  for (const printer of printers) {
    if (isKnownState(printer.state)) {
      counts.set(printer.state, (counts.get(printer.state) ?? 0) + 1);
    }
  }
  const text = (state: KnownState, count: number): string => {
    switch (state) {
      case 'printing':
        return t({ message: plural(count, { one: '# printing', other: '# printing' }) });
      case 'heating':
        return t({ message: plural(count, { one: '# heating', other: '# heating' }) });
      case 'paused':
        return t({ message: plural(count, { one: '# paused', other: '# paused' }) });
      case 'awaiting_clear':
        return t({ message: plural(count, { one: '# finished', other: '# finished' }) });
      case 'idle':
        return t({ message: plural(count, { one: '# idle', other: '# idle' }) });
      case 'error':
        return t({ message: plural(count, { one: '# with an error', other: '# with an error' }) });
      case 'offline':
        return t({ message: plural(count, { one: '# offline', other: '# offline' }) });
    }
  };

  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1 p-0 text-cap">
      {STATE_ORDER.filter((state) => counts.has(state)).map((state) => {
        const { icon: Icon, tone } = look(state);
        return (
          <li key={state} className={`inline-flex items-center gap-1.5 ${tone}`}>
            <Icon size={14} aria-hidden="true" />
            <span className="text-muted">{text(state, counts.get(state) ?? 0)}</span>
          </li>
        );
      })}
    </ul>
  );
}
