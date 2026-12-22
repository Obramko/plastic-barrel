import { Trans, useLingui } from '@lingui/react/macro';
import {
  CHAT_KINDS,
  type ChatShelf,
  type Delivery,
  type NotifyChannel,
  parseKindOverrides,
  type ShelfSettingKey,
  shelfSettingKey,
} from '@plastic-barrel/core';
import { Link } from '@tanstack/react-router';
import { CHANNEL_NAMES, useRoutingChannels } from './channels.ts';
import { type Cell, type Choice, KindsFold, ShelfTable, useRoutingWords } from './RoutingTable.tsx';
import { kindCell, withKindCell } from './routing.ts';

/** The routing settings of one level: a delivery per shelf and channel, and the single kinds. */
export type RoutingKey = ShelfSettingKey | 'notifyKinds';
type Values = { [K in ShelfSettingKey]: Delivery } & { notifyKinds: string };
/** A level's own values: null where it follows the level above. */
export type OwnValues = { [K in ShelfSettingKey]: Delivery | null } & {
  notifyKinds: string | null;
};

interface RoutingProps {
  /** The farm's values. */
  farm: Values;
  /** The values being edited: the person's own (null follows the farm) or the farm's. */
  draft: OwnValues;
  set: (key: RoutingKey, value: string | null) => void;
  /** Whether the draft is a person's, so a cell says where it comes from and can go back. */
  personal: boolean;
}

/**
 * The shelf table and the single kinds over the running chat channels and push, for a person (their own
 * values over the farm's, release spec 5.3) or for the farm's defaults.
 */
export function Routing({ farm, draft, set, personal }: RoutingProps) {
  const { t } = useLingui();
  const { deliveries } = useRoutingWords();
  const channels = useRoutingChannels(personal);
  if (channels.data === undefined) {
    return channels.isError ? (
      <p role="alert" className="m-0 text-err">
        {t`Could not load the channels.`}
      </p>
    ) : (
      <p role="status" className="m-0 text-muted">
        {t`Loading the channels…`}
      </p>
    );
  }
  if (channels.data.length === 0) {
    return (
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Only the app shows you notifications. To get them while it is closed, turn on push under{' '}
          <Link
            to="/notification-settings"
            search={{ section: 'channels' }}
            className="text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
          >
            My channels
          </Link>
          .
        </Trans>
      </p>
    );
  }
  const ids = channels.data;
  const columns = ids.map((id) => ({ id, label: CHANNEL_NAMES[id] }));
  const word = (choice: Choice) => deliveries[choice].toLocaleLowerCase();

  const shelfCell = (row: string, column: string): Cell => {
    const key = shelfSettingKey(row as ChatShelf, column as NotifyChannel);
    const own = draft[key];
    if (!personal) return { value: own ?? farm[key] };
    const farmWord = word(farm[key]);
    return own === null
      ? { value: farm[key], source: t`From the farm` }
      : {
          value: own,
          source: t`Changed · the farm’s: ${farmWord}`,
          onReset: () => set(key, null),
        };
  };

  const kinds = draft.notifyKinds ?? '';
  const kindsCell = (row: string, column: string): Cell => {
    const channel = column as NotifyChannel;
    const own = kindCell(kinds, row, channel);
    if (!personal) return { value: own ?? 'shelf' };
    const fromFarm = kindCell(farm.notifyKinds, row, channel);
    if (own !== null) return { value: own };
    if (fromFarm === null) return { value: 'shelf' };
    const farmWord = word(fromFarm);
    return { value: 'shelf', source: t`The farm’s: ${farmWord}` };
  };
  const setKind = (row: string, column: string, choice: Choice) => {
    const next = withKindCell(
      kinds,
      row,
      column as NotifyChannel,
      choice === 'shelf' ? null : choice,
    );
    set('notifyKinds', next === '' && personal ? null : next);
  };
  const changed = (parseKindOverrides(kinds) ?? []).filter(
    (entry) => CHAT_KINDS.some((known) => known.kind === entry.kind) && ids.includes(entry.channel),
  ).length;

  return (
    <>
      <ShelfTable
        columns={columns}
        cell={shelfCell}
        onChange={(row, column, choice) =>
          set(shelfSettingKey(row as ChatShelf, column as NotifyChannel), choice)
        }
      />
      <KindsFold columns={columns} cell={kindsCell} onChange={setKind} changed={changed} />
    </>
  );
}
