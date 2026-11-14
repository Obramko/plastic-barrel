import { Trans } from '@lingui/react/macro';
import type { Me } from '../../app/api.ts';
import { Brand } from '../../app/Brand.tsx';
import { useKioskSize } from './kioskSize.ts';

export interface KioskShellProps {
  me: Me & { kiosk: NonNullable<Me['kiosk']> };
}

/**
 * The frame of a screen signed in as a kiosk. For now it only says which kiosk this screen is; the
 * overview, printers and notifications for kiosks come next (kiosk plan, Tasks 10 to 12). The app's
 * own frame is no place for a kiosk: it would open pages a kiosk is refused.
 */
export function KioskShell({ me }: KioskShellProps) {
  useKioskSize('150');
  const kiosk = me.kiosk.name;
  const screen = me.kiosk.screenName;
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <Brand height={24} />
      <h1 className="m-0 font-semibold text-heading">
        <Trans>
          Connected as “{kiosk}” · {screen}
        </Trans>
      </h1>
      <p className="m-0 max-w-prose text-muted">
        <Trans>The kiosk screens are not built yet. This screen stays signed in meanwhile.</Trans>
      </p>
    </main>
  );
}
