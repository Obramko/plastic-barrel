import { CheckmarkOutline, CircleDash, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useQuirkTexts } from '../settings/quirkTexts.ts';
import { Panel } from './panels.tsx';

type FarmConfig = NonNullable<PrinterView['farmConfig']>;
type Item = NonNullable<FarmConfig['items']>[number];

/** "[a] or [b]" in the reader's language. */
function useSectionList() {
  const { i18n } = useLingui();
  return (names: readonly string[]) =>
    new Intl.ListFormat(i18n.locale, { type: 'disjunction' }).format(
      names.map((name) => `[${name}]`),
    );
}

function ItemRow({ item }: { item: Item }) {
  const { t } = useLingui();
  const sections = useSectionList();
  const { quirks } = useQuirkTexts();
  const name =
    item.kind === 'runout'
      ? t`Print on after a runout`
      : item.kind === 'text'
        ? t`Own Klipper config`
        : (quirks[item.id]?.name ?? item.id);
  const from =
    item.from === 'printer'
      ? t`Set for this printer`
      : item.from === 'profile'
        ? t`From the profile`
        : item.from === 'model'
          ? t`From the model`
          : t`From the farm`;
  const look = {
    applied: { label: t`Applied`, icon: CheckmarkOutline, tone: 'text-done' },
    pending: { label: t`Not running yet`, icon: CircleDash, tone: 'text-muted' },
    overridden: { label: t`Overridden`, icon: WarningAlt, tone: 'text-check' },
    held_back: { label: t`Not written`, icon: WarningAlt, tone: 'text-check' },
  }[item.state];
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="flex min-w-0 flex-col">
          <span>{name}</span>
          <span className="text-meta text-muted">{from}</span>
        </span>
        <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />
      </div>
      {item.state === 'overridden' &&
        item.overridden.map(({ section, option }) => (
          <p key={`${section}.${option}`} className="m-0 text-meta text-muted">
            {t`A section later in printer.cfg sets ${option} in [${section}] to another value.`}
          </p>
        ))}
      {item.state === 'held_back' && item.missing.length > 0 && (
        <p className="m-0 text-meta text-muted">
          {t`The printer’s config has no ${sections(item.missing)}, which the quirk changes.`}
        </p>
      )}
      {item.state === 'held_back' && (item.differs ?? []).length > 0 && (
        <p className="m-0 text-meta text-muted">
          {t`${sections(item.differs ?? [])} on the printer differs from the stock one the quirk expects, so the farm leaves it alone.`}
        </p>
      )}
    </li>
  );
}

/**
 * What the farm's `plastic-barrel.cfg` carries on this printer and whether Klipper runs it (F213
 * design 3.4, 7.7): the line `printer.cfg` lacks or the restart Klipper needs, said once, then each
 * part with where it comes from. The restart itself is the header's "Restart after the print"; the
 * farm never restarts a printer by itself. Hidden while the file carries nothing.
 */
export function FarmConfigPanel({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const config = printer.farmConfig ?? null;
  const items = config?.items ?? [];
  if (config === null || (items.length === 0 && config.state !== 'restart_needed')) return null;
  return (
    <Panel title={t`Klipper config from the farm`}>
      <div className="flex flex-col gap-4 text-body">
        {config.state === 'not_included' && config.needed && (
          <div className="flex flex-col gap-2">
            <StatusMark
              icon={WarningAlt}
              tone="text-check"
              label={t`printer.cfg does not include the farm’s file yet.`}
              truncate={false}
            />
            <p className="m-0 text-muted">
              {t`Add this line once, at the very end of printer.cfg, before the SAVE_CONFIG block, and restart Klipper:`}
            </p>
            <code className="mono [overflow-wrap:anywhere]">[include plastic-barrel.cfg]</code>
          </div>
        )}
        {config.state === 'restart_needed' && (
          <StatusMark
            icon={WarningAlt}
            tone="text-check"
            label={t`plastic-barrel.cfg changed. Restart Klipper to apply it: Restart after the print, in the menu at the top.`}
            truncate={false}
          />
        )}
        {items.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {items.map((item) => (
              <ItemRow key={`${item.kind}:${item.id}`} item={item} />
            ))}
          </ul>
        )}
        {/* Switch sensors with G-code of their own keep it (F213 design 4.3). */}
        {items.some((item) => item.kind === 'runout') &&
          config.leftAlone.map((name) => (
            <p key={name} className="m-0 text-muted">
              {t`${name} runs G-code of its own on a runout; the length does not apply to it.`}
            </p>
          ))}
      </div>
    </Panel>
  );
}
