import type { BedMesh } from './bedMesh.ts';
import { MeshScale } from './MeshScale.tsx';
import { heightColour, inkIsDark, meshReach } from './meshColours.ts';

/**
 * The mesh as cells with their heights, Fluidd's colours behind them: the back of the bed at the top,
 * as a person stands in front of the printer. A table, so the numbers read out in order.
 */
export interface BedMesh2DWords {
  back: string;
  /** Under the cells: the front, with the probed X range when it is known. */
  front: string;
  caption: string;
}

/** Words and number formats come in from the caller, so this chunk carries no library of its own. */
export function BedMesh2D({
  mesh,
  height,
  words,
}: {
  mesh: BedMesh;
  height: (mm: number) => string;
  words: BedMesh2DWords;
}) {
  const reach = meshReach(mesh.points);
  const columns = mesh.points[0]?.length ?? 0;
  // Klipper gives the rows from the front; the picture puts the back at the top.
  const rows = [...mesh.points].reverse();
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5">
      <span className="text-meta text-muted">{words.back}</span>
      <div className="flex min-w-0 items-stretch gap-2">
        <div className="min-w-0 overflow-x-auto">
          <table className="border-separate border-spacing-0.5" data-columns={columns}>
            <caption className="sr-only">{words.caption}</caption>
            <tbody>
              {rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows of a mesh have no other identity
                <tr key={r}>
                  {row.map((z, c) => (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: the column is the identity
                      key={c}
                      className={`mono h-10 min-w-10 rounded-control px-0.5 text-center text-meta ${inkIsDark(z, reach) ? 'text-on-check' : 'text-text'}`}
                      style={{ backgroundColor: heightColour(z, reach) }}
                    >
                      {height(z)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <MeshScale reach={reach} height={height} />
      </div>
      <figcaption className="text-meta text-muted">{words.front}</figcaption>
    </figure>
  );
}
