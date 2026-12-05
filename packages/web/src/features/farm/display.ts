import {
  Apps,
  type CarbonIconType,
  DataTable,
  Grid,
  Image,
  TableSplit,
  Thumbnail_2,
  Video,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import {
  DEFAULT_SETTINGS,
  type DisplayStyle,
  type PlacesOpen,
  type TableSort,
  type TableSortColumn,
} from '@plastic-barrel/core';
import { useQueryClient } from '@tanstack/react-query';
import type { SettingsBody } from '../../app/api.ts';
import { type Device, useDevice } from '../../app/device.ts';
import {
  type MySettingsChanges,
  SETTINGS_KEY,
  useSaveSettings,
  useSettings,
} from '../../app/settings.ts';

/** How the farm page shows printers on this device, from the person's settings (spec 4.1.10). */
export interface FarmDisplay {
  device: Device;
  style: DisplayStyle;
  places: PlacesOpen;
  sort: TableSort;
}

/**
 * The display that applies on this device. Until the settings arrive, or when they cannot be
 * loaded, the page is shown as a new farm shows it; the shell loads them before the page anyway.
 */
export function useFarmDisplay(): FarmDisplay {
  const device = useDevice();
  const effective = useSettings().data?.effective ?? DEFAULT_SETTINGS;
  return device === 'computer'
    ? {
        device,
        style: effective.displayStyleComputer,
        places: effective.displayPlacesComputer,
        sort: effective.displaySortComputer,
      }
    : {
        device,
        style: effective.displayStylePhone,
        places: effective.displayPlacesPhone,
        sort: effective.displaySortPhone,
      };
}

/**
 * Saves the person's own style or table sort for this device. The page follows at once; should the
 * server refuse, the stored settings come back.
 */
export function useSaveMyDisplay(): (
  device: Device,
  change: { style: DisplayStyle } | { sort: TableSort },
) => void {
  const save = useSaveSettings();
  const queryClient = useQueryClient();
  return (device, change) => {
    const changes: MySettingsChanges & SettingsBody['mine'] =
      'style' in change
        ? device === 'computer'
          ? { displayStyleComputer: change.style }
          : { displayStylePhone: change.style }
        : device === 'computer'
          ? { displaySortComputer: change.sort }
          : { displaySortPhone: change.sort };
    queryClient.setQueryData<SettingsBody>(SETTINGS_KEY, (stored) =>
      stored === undefined
        ? stored
        : {
            ...stored,
            mine: { ...stored.mine, ...changes },
            effective: { ...stored.effective, ...changes },
          },
    );
    void save
      .mine(changes)
      .catch(() => ({ ok: false }))
      .then((result) => {
        if (!result.ok) void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      });
  };
}

export interface StyleText {
  name: string;
  hint: string;
  icon: CarbonIconType;
}

export const STYLE_ICONS: Record<DisplayStyle, CarbonIconType> = {
  cards: Grid,
  large: Thumbnail_2,
  small: Apps,
  tablePlaces: TableSplit,
  table: DataTable,
  tallTable: Image,
  cameras: Video,
};

/** Each style's name, a one-line hint and its icon, for the menu and the settings. */
export function useStyleTexts(): Record<DisplayStyle, StyleText> {
  const { t } = useLingui();
  return {
    cards: {
      name: t`Cards`,
      hint: t`Places as furniture, a photo and two lines per printer`,
      icon: STYLE_ICONS.cards,
    },
    large: {
      name: t`Large cards`,
      hint: t`Places as furniture, a photo, the full state and the file`,
      icon: STYLE_ICONS.large,
    },
    small: {
      name: t`Small cards`,
      hint: t`Places as furniture, a name and an icon; for big farms`,
      icon: STYLE_ICONS.small,
    },
    tablePlaces: {
      name: t`Table by place`,
      hint: t`One table per place, a row per printer`,
      icon: STYLE_ICONS.tablePlaces,
    },
    table: {
      name: t`One table`,
      hint: t`All printers in one table, without places`,
      icon: STYLE_ICONS.table,
    },
    tallTable: {
      name: t`Tall table`,
      hint: t`One table, a large picture of the plate or the printer in each row`,
      icon: STYLE_ICONS.tallTable,
    },
    cameras: {
      name: t`Cameras`,
      hint: t`Places as headings, a large camera picture per printer`,
      icon: STYLE_ICONS.cameras,
    },
  };
}

/** Which places start open, in words. */
export function usePlacesTexts(): Record<PlacesOpen, string> {
  const { t } = useLingui();
  return { all: t`All open`, first: t`First one open`, none: t`All closed` };
}

/** The columns of the tables, by the column the one table sorts on. */
export function useColumnTexts(): Record<TableSortColumn | 'cell' | 'spool' | 'picture', string> {
  const { t } = useLingui();
  return {
    name: t`Printer`,
    cell: t`Cell`,
    place: t`Place`,
    state: t`State`,
    progress: t`Progress`,
    ends: t`Ends`,
    file: t`Plate`,
    spool: t`Spool`,
    picture: t`Picture`,
  };
}

/** Whether the first place, or any other place, starts open under this setting. */
export function startsOpen(places: PlacesOpen, index: number): boolean {
  return places === 'all' || (places === 'first' && index === 0);
}
