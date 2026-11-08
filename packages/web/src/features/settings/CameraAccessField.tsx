import { useLingui } from '@lingui/react/macro';
import type { CameraAccess, SettingScope } from '@plastic-barrel/core';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { SettingLevels } from './SettingLevels.tsx';

export interface CameraAccessFieldProps {
  /** The level whose value this is. */
  editing: 'farm' | 'location' | 'model' | 'profile' | 'printer';
  /** The level's own value; null follows the level above. */
  value: CameraAccess | null;
  /** What applies while the value is empty, and the level it comes from; null on the farm. */
  inherited: { value: CameraAccess; from: SettingScope } | null;
  onChange: (value: CameraAccess | null) => void;
}

/**
 * How a browser loads a printer's camera pictures (spec 4.9.6): through the server, which works
 * from anywhere, or straight from the printer, which needs a browser that can reach it. Below the
 * farm a level may follow the one above.
 */
export function CameraAccessField({ editing, value, inherited, onChange }: CameraAccessFieldProps) {
  const { t } = useLingui();
  const names: Record<CameraAccess, string> = {
    server: t`Through the server`,
    direct: t`Straight from the printer`,
  };
  const follows = (from: SettingScope, value: string) => {
    switch (from) {
      case 'location':
        return t`Follows the location: ${value}`;
      case 'model':
        return t`Follows the model: ${value}`;
      case 'profile':
        return t`Follows the profile: ${value}`;
      default:
        return t`Follows the farm: ${value}`;
    }
  };
  return (
    <SegmentedControl
      label={t`Camera pictures`}
      layout="stacked"
      value={value ?? 'inherit'}
      onChange={(next) => onChange(next === 'inherit' ? null : next)}
      options={[
        ...(inherited === null ? [] : [{ id: 'inherit' as const, label: t`Inherit` }]),
        { id: 'server' as const, label: names.server },
        { id: 'direct' as const, label: names.direct },
      ]}
      description={
        inherited === null || value !== null
          ? t`Through the server, cameras show wherever the manager opens. Straight from the printer, only on a device that can reach the printer itself.`
          : follows(inherited.from, names[inherited.value])
      }
      labelAside={<SettingLevels setting="cameraAccess" editing={editing} />}
    />
  );
}
