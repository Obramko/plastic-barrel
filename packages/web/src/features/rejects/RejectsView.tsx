import { Edit } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { Select } from '../../ui/Select.tsx';
import { Table, type TableColumn } from '../../ui/Table.tsx';
import { STATS_PERIODS, type StatsPeriod } from '../condition/queries.ts';
import { RunRows } from '../printing/RunHistory.tsx';
import { rejectReasonsQuery, useRejectReasonName } from '../printing/rejectReasons.tsx';
import { hexOf, Swatch } from '../production/bits.tsx';
import { spoolmanFilamentsQuery } from '../production/queries.ts';
import { EditReasonsDialog } from './EditReasonsDialog.tsx';
import {
  type ReasonCount,
  type RejectGroupView,
  rejectedRunsQuery,
  rejectStatsQuery,
} from './queries.ts';

const LINK = 'text-brass-hi outline-brass-hi [overflow-wrap:anywhere]';

/** The rejects of printers, plates or filaments, in the order the server gives. */
function Groups<Group extends RejectGroupView>({
  title,
  first,
  groups,
  reasonName,
  children,
}: {
  title: string;
  /** The header of the first column: what one row is. */
  first: string;
  groups: readonly Group[];
  reasonName: (id: string | null) => string;
  /** The first cell: the name of the group and the way to its page. */
  children: (group: Group) => ReactNode;
}) {
  const { t } = useLingui();
  const share = useShare();
  if (groups.length === 0) return null;
  const columns: TableColumn<Group>[] = [
    { id: 'name', header: first, cell: children },
    {
      id: 'rejected',
      header: t`Rejected parts`,
      numeric: true,
      cell: ({ rejected, parts }) => t`${rejected} of ${parts}`,
    },
    { id: 'share', header: t`Share`, numeric: true, cell: share },
    {
      id: 'prints',
      header: t`Prints with rejects`,
      numeric: true,
      hideOnPhone: true,
      cell: ({ rejectedPrints, prints }) => t`${rejectedPrints} of ${prints}`,
    },
    {
      id: 'why',
      header: t`Why, in prints`,
      cell: ({ reasons }) => (
        <span className="[overflow-wrap:anywhere]">
          {reasons.map(({ reasonId, prints }) => `${reasonName(reasonId)} ${prints}`).join(', ')}
        </span>
      ),
    },
  ];
  return (
    <Section title={title}>
      <Table label={title} columns={columns} rows={groups} rowKey={({ id }) => id} />
    </Section>
  );
}

/** "8.3 %": rejected parts out of the ones made. */
function useShare(): (counts: { rejected: number; parts: number }) => string {
  const { t, i18n } = useLingui();
  return ({ rejected, parts }) => {
    const share = i18n.number(parts === 0 ? 0 : (rejected / parts) * 100, {
      maximumFractionDigits: 1,
    });
    return t`${share} %`;
  };
}

/**
 * Production > Rejects (reject reasons spec 6): how many parts were rejected in a period and why, by
 * printer, plate and filament, and the latest prints with rejects, where a reason can still be given.
 */
export function RejectsView() {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const share = useShare();
  const nameOf = useRejectReasonName();
  const [period, setPeriod] = useState<StatsPeriod>(30);
  const [editing, setEditing] = useState(false);
  const stats = useQuery(rejectStatsQuery(api, period));
  const latest = useQuery(rejectedRunsQuery(api)).data ?? [];
  const reasons = useQuery(rejectReasonsQuery(api)).data;
  const filaments = useQuery({
    ...spoolmanFilamentsQuery(api),
    enabled: (stats.data?.filaments.length ?? 0) > 0,
  });
  const mayEdit = me != null && can(me, 'settings.manage');

  function reasonName(id: string | null): string {
    if (id === null) return t`No reason given`;
    const reason = reasons?.find((one) => one.id === id);
    return reason === undefined ? '…' : nameOf(reason);
  }

  const data = stats.data;
  const why: TableColumn<ReasonCount>[] = [
    {
      id: 'reason',
      header: t`Reason`,
      cell: ({ reasonId }) => (
        <span
          className={`[overflow-wrap:anywhere] ${reasonId === null ? 'text-muted' : 'font-medium'}`}
        >
          {reasonName(reasonId)}
        </span>
      ),
    },
    {
      id: 'prints',
      header: t`Prints`,
      numeric: true,
      cell: ({ prints }) => prints,
      phoneCell: ({ prints }) =>
        t({ message: plural(prints, { one: '# print', other: '# prints' }) }),
    },
    {
      id: 'parts',
      header: t`Rejected parts`,
      numeric: true,
      cell: ({ rejected }) => rejected,
      phoneCell: ({ rejected }) =>
        t({ message: plural(rejected, { one: '# part', other: '# parts' }) }),
    },
  ];

  let summary: string | undefined;
  if (data !== undefined && data.rejected > 0) {
    const { rejectedPrints, prints, rejected, parts } = data;
    const percent = share(data);
    summary = t`${rejectedPrints} of ${prints} prints had rejects: ${rejected} of ${parts} parts, ${percent}`;
  }

  return (
    <>
      <PageHeader
        title={t`Rejects`}
        summary={summary === undefined ? undefined : <span>{summary}</span>}
      />
      <div className="flex max-w-[80rem] flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Select
            label={t`Period`}
            labelSize="small"
            layout="inline"
            options={STATS_PERIODS.map((days) => ({
              id: String(days),
              label: t({ message: plural(days, { one: '# day', other: '# days' }) }),
            }))}
            value={String(period)}
            onChange={(value) => setPeriod(Number(value) as StatsPeriod)}
          />
          {mayEdit && reasons !== undefined && (
            <Button onPress={() => setEditing(true)}>
              <Edit size={16} aria-hidden="true" />
              <Trans>Edit reasons</Trans>
            </Button>
          )}
        </div>
        {data === undefined ? (
          <p role={stats.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {stats.isError ? (
              <Trans>Could not load the rejects.</Trans>
            ) : (
              <Trans>Loading the rejects…</Trans>
            )}
          </p>
        ) : data.rejected === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No part was rejected in this period.</Trans>
          </p>
        ) : (
          <>
            <Section title={t({ message: 'Why', context: 'reasons for rejects' })}>
              <Table
                label={t`Reasons for rejects`}
                columns={why}
                rows={data.reasons}
                rowKey={({ reasonId }) => reasonId ?? 'none'}
              />
            </Section>
            <Groups
              title={t`Printers`}
              first={t`Printer`}
              groups={data.printers}
              reasonName={reasonName}
            >
              {({ id, name }) => (
                <Link to="/printers/$printerId" params={{ printerId: id }} className={LINK}>
                  {name}
                </Link>
              )}
            </Groups>
            <Groups title={t`Plates`} first={t`Plate`} groups={data.plates} reasonName={reasonName}>
              {({ id, name }) => (
                <Link to="/plates/$plateId" params={{ plateId: id }} className={LINK}>
                  {name}
                </Link>
              )}
            </Groups>
            <Groups
              title={t`Filaments`}
              first={t`Filament`}
              groups={data.filaments}
              reasonName={reasonName}
            >
              {({ id }) => {
                const filament = filaments.data?.filaments.find((one) => one.id === id);
                const hex = hexOf(filament?.colourHex ?? null);
                return (
                  <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                    {hex !== null && <Swatch hexes={[hex]} />}
                    <span className="[overflow-wrap:anywhere]">
                      {filaments.isPending
                        ? '…'
                        : (filament?.name ?? t`Filament ${id} in Spoolman`)}
                    </span>
                  </span>
                );
              }}
            </Groups>
          </>
        )}
        {latest.length > 0 && (
          <Section title={t`Latest prints with rejects`}>
            <RunRows runs={latest} showPrinter />
          </Section>
        )}
      </div>
      {editing && reasons !== undefined && (
        <EditReasonsDialog reasons={reasons} onClose={() => setEditing(false)} />
      )}
    </>
  );
}
