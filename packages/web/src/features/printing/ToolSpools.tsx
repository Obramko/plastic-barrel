import { Trans, useLingui } from '@lingui/react/macro';
import { Button } from '../../ui/Button.tsx';
import type { StartPreview } from './queries.ts';

type Tool = StartPreview['tools'][number];

function ToolLine({ tool, onPick }: { tool: Tool; onPick: (tool: Tool) => void }) {
  const { t } = useLingui();
  const { slot, spool, from, roles } = tool;
  const name = `T${slot}`;
  const colours = roles.join(', ');
  const material = spool?.material ?? '';
  const spoolId = spool?.id ?? '';
  const grams = Math.round(tool.grams);
  const left = spool?.remainingG == null ? null : Math.round(spool.remainingG);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-rule border-t py-2">
      <span className="flex min-w-0 flex-col">
        <span className="text-meta text-muted">
          {roles.length === 0 ? name : t`${name}, colour of the part: ${colours}`}
        </span>
        <span className="font-medium">
          {spool === null ? (
            <Trans>Spool not known</Trans>
          ) : spool.id === null ? (
            material
          ) : (
            t`${material}, Spoolman №${spoolId}`
          )}
        </span>
        <span className="text-meta text-muted">
          {left === null ? t`Needs ${grams} g` : t`≈ ${left} g left, needs ${grams} g`}
        </span>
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
      <Button variant={spool === null ? 'brass' : 'plain'} onPress={() => onPick(tool)}>
        {spool === null ? t`Pick the spool for ${name}` : t`Other spool for ${name}`}
      </Button>
    </li>
  );
}

/** A spool per tool in the start dialog (M2b spec 6.2): what the printer keeps, for a person to confirm. */
export function ToolSpools({ tools, onPick }: { tools: Tool[]; onPick: (tool: Tool) => void }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 text-base">
        <Trans>A spool for each tool</Trans>
      </h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {tools.map((tool) => (
          <ToolLine key={tool.slot} tool={tool} onPick={onPick} />
        ))}
      </ul>
    </section>
  );
}
