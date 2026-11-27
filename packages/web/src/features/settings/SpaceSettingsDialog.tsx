import { Trans, useLingui } from '@lingui/react/macro';
import { readClockTime } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { locationsQuery } from '../../app/locations.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ClockTimeField } from '../../ui/ClockTimeField.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { Switch } from '../../ui/Switch.tsx';

/** The settings of a linked space, with every default filled, as the link list carries them. */
export type SpaceSettings =
  paths['/api/channel-links/{channel}/{address}/settings']['get']['responses'][200]['content']['application/json'];

type Reply = SpaceSettings['replies'][number];
type HeadPart = SpaceSettings['headParts'][number];
type Mention = SpaceSettings['mentionOnDanger'];

/** The channels whose group chats keep a day thread. */
export type GroupChannel = 'google-chat' | 'telegram';
const WHOLE_FARM = 'farm';
const FIRST_ON_SHIFT = 'first_on_shift';

/** A choice in a list of several, kept in the order the form shows them. */
function toggled<T>(list: readonly T[], item: T, on: boolean, order: readonly T[]): T[] {
  const next = on ? [...list, item] : list.filter((one) => one !== item);
  return order.filter((one) => next.includes(one));
}

const HEAD_ORDER: readonly HeadPart[] = [
  'when_to_go',
  'visits_today',
  'who_will_be_there',
  'farm_now',
];
const REPLY_ORDER: readonly Reply[] = [
  'time_to_go',
  'danger',
  'presence_trace',
  'printer_notifications',
];

/**
 * The settings of one linked group chat (Google spec 8.7): a Google Chat space or a Telegram group.
 * Whether it keeps a day thread, when the thread opens, what its head message shows, what the bot
 * replies in it, whom a danger reply mentions and, on a farm of several locations, which location
 * the group follows. In Telegram the thread is a pinned message the bot's replies quote.
 */
export function SpaceSettingsDialog({
  channel,
  name,
  address,
  settings,
  isOpen,
  onClose,
}: {
  channel: GroupChannel;
  name: string;
  address: string;
  settings: SpaceSettings;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <Modal
      title={t`Settings of ${name}`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {isOpen && (
        <SpaceSettingsForm
          channel={channel}
          address={address}
          settings={settings}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function SpaceSettingsForm({
  channel,
  address,
  settings,
  onClose,
}: {
  channel: GroupChannel;
  address: string;
  settings: SpaceSettings;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const locations = useQuery(locationsQuery(api));
  const [draft, setDraft] = useState<SpaceSettings>(settings);
  const [time, setTime] = useState(settings.openAt === FIRST_ON_SHIFT ? '07:00' : settings.openAt);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof SpaceSettings>(key: K, value: SpaceSettings[K]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const on = draft.dayThread === 'on';
  const opensAtTime = draft.openAt !== FIRST_ON_SHIFT;

  async function save() {
    const openAt = opensAtTime ? readClockTime(time) : FIRST_ON_SHIFT;
    if (openAt === null) {
      setError(t`Give the time as hours and minutes, such as 18 or 18.30.`);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.PUT(
        '/api/channel-links/{channel}/{address}/settings',
        {
          params: { path: { channel, address } },
          body: { ...draft, openAt },
        },
      );
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The settings were not saved.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['channel-links', channel] });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  const headParts: Record<HeadPart, string> = {
    when_to_go: t`When to go`,
    visits_today: t`Today’s visits`,
    who_will_be_there: t`Who will be there, with buttons to say it`,
    farm_now: t`The farm now`,
  };
  const replies: Record<Reply, string> = {
    time_to_go: t`Time to go, mentioning the people on shift`,
    danger: t`Danger to the hardware`,
    presence_trace: t`Who said they come or leave, without mentions`,
    printer_notifications: t`Printer notifications with their buttons`,
  };
  const mentions: Array<{ id: Mention; label: string }> = [
    { id: 'on_shift', label: t`The people on shift` },
    { id: 'coming_today', label: t`Everyone who comes today` },
    { id: 'nobody', label: t`Nobody` },
  ];
  const several = (locations.data?.length ?? 0) > 1;
  const telegram = channel === 'telegram';

  return (
    <Form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-1">
        <Switch isSelected={on} onChange={(value) => set('dayThread', value ? 'on' : 'off')}>
          <Trans>Day thread</Trans>
        </Switch>
        <p className="m-0 text-meta text-muted">
          {on ? (
            telegram ? (
              <Trans>
                Each day the bot posts a message here, pins it and keeps it up to date: when to go,
                today’s visits and who will be there. Its replies quote that message.
              </Trans>
            ) : (
              <Trans>
                Each day the bot starts a thread here and keeps its first message up to date: when
                to go, today’s visits and who will be there.
              </Trans>
            )
          ) : telegram ? (
            <Trans>The group gets every notification as it comes.</Trans>
          ) : (
            <Trans>The space gets notifications as they come, as a Telegram group does.</Trans>
          )}
        </p>
      </div>

      {on && (
        <>
          <div className="flex flex-col gap-3">
            <SegmentedControl
              label={t`Open the thread`}
              layout="stacked"
              options={[
                { id: 'time', label: t`At a time` },
                { id: FIRST_ON_SHIFT, label: t`With the first person on shift` },
              ]}
              value={opensAtTime ? 'time' : FIRST_ON_SHIFT}
              onChange={(value) => set('openAt', value === 'time' ? time : FIRST_ON_SHIFT)}
            />
            {opensAtTime && (
              <div className="max-w-40">
                <ClockTimeField
                  label={t`Time`}
                  labelSize="small"
                  value={time}
                  onChange={setTime}
                  isRequired
                />
              </div>
            )}
          </div>

          <FieldGroup legend={telegram ? t`The pinned message shows` : t`The first message shows`}>
            <div className="flex flex-col">
              {HEAD_ORDER.map((part) => (
                <Checkbox
                  key={part}
                  isSelected={draft.headParts.includes(part)}
                  onChange={(value) =>
                    set('headParts', toggled(draft.headParts, part, value, HEAD_ORDER))
                  }
                >
                  {headParts[part]}
                </Checkbox>
              ))}
            </div>
          </FieldGroup>

          <FieldGroup
            legend={
              telegram ? t`The bot replies to it with` : t`The bot replies in the thread with`
            }
          >
            <div className="flex flex-col">
              {REPLY_ORDER.map((reply) => (
                <Checkbox
                  key={reply}
                  isSelected={draft.replies.includes(reply)}
                  onChange={(value) =>
                    set('replies', toggled(draft.replies, reply, value, REPLY_ORDER))
                  }
                >
                  {replies[reply]}
                </Checkbox>
              ))}
            </div>
          </FieldGroup>

          <Select
            label={t`A danger reply mentions`}
            layout="stacked"
            options={mentions}
            value={draft.mentionOnDanger}
            onChange={(value) => set('mentionOnDanger', value as Mention)}
            description={t`Mentioned people get a notification on their phone.`}
          />
        </>
      )}

      {several && (
        <Select
          label={t`Location`}
          layout="stacked"
          options={[
            { id: WHOLE_FARM, label: t`Every location` },
            ...(locations.data ?? []).map((place) => ({ id: place.id, label: place.name })),
          ]}
          value={draft.locationId ?? WHOLE_FARM}
          onChange={(value) => set('locationId', value === WHOLE_FARM ? null : value)}
          description={
            telegram
              ? t`The visits, people and printers the group hears about.`
              : t`The visits, people and printers the space hears about.`
          }
        />
      )}

      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </Form>
  );
}
