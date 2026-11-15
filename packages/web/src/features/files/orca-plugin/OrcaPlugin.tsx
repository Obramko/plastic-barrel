import { Download } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useEffect, useId, useState } from 'react';
import { loadOrcaPluginMessages, orcaPluginMessagesLoaded } from '../../../i18n/i18n.ts';
import { buttonClass } from '../../../ui/Button.tsx';

/** Where the farm serves its plugin for OrcaSlicer (OrcaSlicer plugin design, "Setting up"). */
const ORCA_PLUGIN_URL = '/api/slicer-plugins/orcaslicer';

/**
 * The plugin for OrcaSlicer 2.5 under the address: the download and the three switches in OrcaSlicer.
 * The plugin reads the address and key from the printer profile, so it needs nothing else.
 */
export function OrcaPlugin({ profileName }: { profileName: string }) {
  const { t, i18n } = useLingui();
  const titleId = useId();
  const locale = i18n.locale;
  const [, setLoaded] = useState(0);
  const ready = orcaPluginMessagesLoaded(locale);
  useEffect(() => {
    if (ready) return;
    let current = true;
    void loadOrcaPluginMessages(locale).then(() => {
      if (current) setLoaded((count) => count + 1);
    });
    return () => {
      current = false;
    };
  }, [locale, ready]);
  if (!ready) return null;
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 border-rule border-t pt-4">
      <h3 id={titleId} className="m-0 font-semibold text-body">
        {t`OrcaSlicer 2.5 and newer`}
      </h3>
      <p className="m-0 max-w-prose">
        {t`The plastic-barrel plugin sends files compressed and in parts, so large ones get through, and says what became of each.`}
      </p>
      <a href={ORCA_PLUGIN_URL} download className={`${buttonClass('plain')} self-start`}>
        <Download size={16} aria-hidden="true" />
        {t`Download the plugin for OrcaSlicer 2.5`}
      </a>
      <ol className="m-0 flex max-w-prose list-decimal flex-col gap-1.5 pl-5">
        <li>{t`In OrcaSlicer, open Plugins, choose Install local plugin and pick the downloaded file.`}</li>
        <li>{t`In Preferences, Developer, turn on Use printer agents instead of print hosts.`}</li>
        <li>
          {t`In the printer profile for ${profileName}, set Printer agent to plastic-barrel. The address and key above stay where they are.`}
        </li>
      </ol>
      <p className="m-0 max-w-prose text-meta text-muted">
        {t`That switch is for every printer that is not a Bambu Lab one: a printer that sends straight to its own Moonraker needs Printer agent set to Moonraker.`}
      </p>
    </section>
  );
}
