import { Download } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useId } from 'react';
import { buttonClass } from '../../../ui/Button.tsx';
import { CopyButton } from '../../../ui/CopyButton.tsx';

/** Where the farm serves its plugin for OrcaSlicer (OrcaSlicer plugin design, "Setting up"). */
const ORCA_PLUGIN_URL = '/api/slicer-plugins/orcaslicer';

/**
 * The plugin for OrcaSlicer 2.5 under the address: the download, the steps in OrcaSlicer and the
 * plugin's settings, ready to paste. The settings carry the key only while the farm shows it.
 */
export function OrcaPlugin({
  profileName,
  address,
  apiKey,
}: {
  profileName: string;
  address: string;
  apiKey: string | null;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const settingsId = useId();
  const settings = JSON.stringify({ address, apiKey: apiKey ?? '' }, null, 2);
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 border-rule border-t pt-4">
      <h3 id={titleId} className="m-0 font-semibold text-body">
        {t`OrcaSlicer 2.5 and newer`}
      </h3>
      <p className="m-0 max-w-prose">
        {t`The Plastic Barrel plugin sends files compressed and in parts, so large ones get through, and says what became of each.`}
      </p>
      <a href={ORCA_PLUGIN_URL} download className={`${buttonClass('plain')} self-start`}>
        <Download size={16} aria-hidden="true" />
        {t`Download the plugin for OrcaSlicer 2.5`}
      </a>
      <ol className="m-0 flex max-w-prose list-decimal flex-col gap-1.5 pl-5">
        <li>{t`In OrcaSlicer, open Plugins, choose Install local plugin, pick the downloaded file and restart OrcaSlicer.`}</li>
        <li>{t`In Preferences, Developer, turn on Use printer agents instead of print hosts.`}</li>
        <li>
          {t`In the printer profile for ${profileName}, set Printer agent to Plastic Barrel. Open Configure next to Capabilities, paste the settings below into the address field, save them and save the profile.`}
        </li>
        <li>
          {t`In Send, pick ${profileName} on the farm. If OrcaSlicer asks for an access code, leave it empty and confirm.`}
        </li>
      </ol>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={settingsId} className="font-semibold text-label">
          {t`Settings for the plugin`}
        </label>
        <div className="flex items-start gap-2">
          <textarea
            id={settingsId}
            readOnly
            rows={4}
            value={settings}
            onFocus={(event) => event.currentTarget.select()}
            className="field mono min-w-0 flex-1 resize-none px-3 py-2 text-text"
          />
          <CopyButton text={settings} />
        </div>
        {apiKey === null && (
          <p className="m-0 max-w-prose text-meta text-muted">
            {t`The key is not in these settings: the farm showed it only once. Type it into the key field of the plugin's settings, or replace the key to get settings with it.`}
          </p>
        )}
      </div>
      <p className="m-0 max-w-prose text-meta text-muted">
        {t`That switch is for every printer that is not a Bambu Lab one: a printer that sends straight to its own Moonraker needs Printer agent set to Moonraker.`}
      </p>
    </section>
  );
}
