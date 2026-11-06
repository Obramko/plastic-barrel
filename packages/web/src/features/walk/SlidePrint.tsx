import { Play } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { PrintFlow } from '../printing/PrintFlow.tsx';

/** "Print" on a slide: the same start by hand as on the printer page, for the printer on screen. */
export function SlidePrint({
  printer,
  onAsking,
}: {
  printer: PrinterView;
  /** Called when the start opens and closes, so a slideshow waits for it. */
  onAsking?: ((asking: boolean) => void) | undefined;
}) {
  const me = useMe().data;
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    onAsking?.(printing);
    return () => onAsking?.(false);
  }, [printing, onAsking]);

  if (me == null || !can(me, 'prints.start')) return null;
  return (
    <>
      <Button variant="brass" size="lg" onPress={() => setPrinting(true)}>
        <Play size={20} aria-hidden="true" />
        <Trans>Print</Trans>
      </Button>
      {printing && <PrintFlow printerId={printer.id} onClose={() => setPrinting(false)} />}
    </>
  );
}
