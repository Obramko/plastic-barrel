import { useRef } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { PrintFlow } from '../printing/PrintFlow.tsx';
import { DecisionPanel, type DecisionPanelProps } from '../scheduler/DecisionPanel.tsx';

/**
 * The Print tab: what the scheduler would print next and why, then the plate choice by hand. Kept
 * in its own module so the printer page loads it only when the tab opens.
 */
export function PrintTab({
  printer,
  canPrint,
  onStartByHand,
}: {
  printer: PrinterView;
  canPrint: boolean;
  onStartByHand: DecisionPanelProps['onStartByHand'];
}) {
  const picker = useRef<HTMLDivElement>(null);
  return (
    <>
      <DecisionPanel
        printer={printer}
        onAnother={() => picker.current?.scrollIntoView?.()}
        onStartByHand={onStartByHand}
      />
      {canPrint && (
        <div ref={picker} className="flex flex-col gap-6">
          <PrintFlow printerId={printer.id} onClose={() => {}} inline />
        </div>
      )}
    </>
  );
}
