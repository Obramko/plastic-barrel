import type { PrinterView } from '../../app/api.ts';
import { BedLevelPanel } from './BedLevelPanel.tsx';
import { ConfigFilesPanel } from './ConfigFiles.tsx';
import { HealthPanel } from './HealthPanel.tsx';
import { HostPanel } from './HostPanel.tsx';

/**
 * What the printer's software and host say about themselves, seldom needed. A chunk of its own: the
 * printer page loads it when the tab opens.
 */
export function SystemTab({ printer, canManage }: { printer: PrinterView; canManage: boolean }) {
  return (
    <>
      <HealthPanel printer={printer} />
      <div className="grid items-start gap-6 desk:grid-cols-2">
        <HostPanel printerId={printer.id} />
        <ConfigFilesPanel printerId={printer.id} canManage={canManage} />
      </div>
      <BedLevelPanel printer={printer} />
    </>
  );
}
