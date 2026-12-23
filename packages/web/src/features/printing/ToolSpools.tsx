import { Trans, useLingui } from '@lingui/react/macro';
import { Button } from '../../ui/Button.tsx';
import { SpoolLabel } from '../spools/SpoolLabel.tsx';
import type { StartPreview } from './queries.ts';
import { UntrackedLine } from './UntrackedLine.tsx';

type Tool = StartPreview['tools'][number];

function ToolLine({
  tool,
  printerId,
  onPick,
}: {
  tool: Tool;
  printerId: string;
  onPick: (tool: Tool) => void;
}) {
  const { t } = useLingui();
  const { slot, spool, from, roles, untracked, empty } = tool;
  const missing = spool === null && untracked == null;
  const name = `T${slot}`;
  const colours = roles.join(', ');
  const grams = Math.round(tool.grams);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-rule border-t py-2">
      <span className="flex min-w-0 flex-col">
        <span className="text-meta text-muted">
          {roles.length === 0 ? name : t`${name}, colour of the part: ${colours}`}
        </span>
        {untracked != null ? (
          <UntrackedLine entries={untracked} />
        ) : empty ? (
          <span className="font-medium">
            <Trans>Empty</Trans>
          </span>
        ) : spool === null ? (
          <span className="font-medium">
            <Trans>Spool not known</Trans>
          </span>
        ) : (
          <SpoolLabel spool={spool} left={spool} printerId={printerId} />
        )}
        <span className="text-meta text-muted">{t`Needs ${grams} g`}</span>
        {from === 'macro' && (
          <span className="text-meta text-muted">
            <Trans>From the printer: macro {name}.</Trans>
          </span>
        )}
        {from === 'active' && (
          <span className="text-meta text-muted">
            <Trans>The printer’s active spool.</Trans>
          </span>
        )}
      </span>
      <Button
        variant={missing ? 'brass' : 'plain'}
        className="w-full desk:w-auto"
        onPress={() => onPick(tool)}
      >
        {missing ? t`Pick the spool for ${name}` : t`Other spool for ${name}`}
      </Button>
    </li>
  );
}

/**
 * A spool per tool in the start dialog (M2b spec 6.2): what the printer keeps, for a person to
 * confirm. A plate of one tool on a printer that keeps a spool per tool shows that tool alone.
 */
export function ToolSpools({
  tools,
  printerId,
  onPick,
}: {
  tools: Tool[];
  printerId: string;
  onPick: (tool: Tool) => void;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 text-base">
        {tools.length === 1 ? <Trans>Filament</Trans> : <Trans>A spool for each tool</Trans>}
      </h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {tools.map((tool) => (
          <ToolLine key={tool.slot} tool={tool} printerId={printerId} onPick={onPick} />
        ))}
      </ul>
    </section>
  );
}
