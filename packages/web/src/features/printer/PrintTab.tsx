import type { PrinterView } from '../../app/api.ts';
import { PrintFlow } from '../printing/PrintFlow.tsx';

/**
 * The Print tab: the next row from the queues, then the plate choice by hand (scheduler rethink
 * spec 10.2). Kept in its own module so the printer page loads it only when the tab opens.
 */
export function PrintTab({ printer, canPrint }: { printer: PrinterView; canPrint: boolean }) {
  if (!canPrint) return null;
  return (
    <div className="flex flex-col gap-6">
      <PrintFlow printerId={printer.id} onClose={() => {}} inline />
    </div>
  );
}
