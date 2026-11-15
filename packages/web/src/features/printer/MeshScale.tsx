import { FLUIDD_SCALE } from './meshColours.ts';

/** The colour scale beside a mesh picture, top to bottom: the highest, zero, the lowest. */
export function MeshScale({ reach, height }: { reach: number; height: (mm: number) => string }) {
  return (
    <div aria-hidden="true" className="flex shrink-0 flex-col items-start gap-1">
      <span className="mono text-meta">{height(reach)}</span>
      <span
        className="w-3 flex-1 rounded-full"
        style={{
          background: `linear-gradient(to bottom, ${[...FLUIDD_SCALE].reverse().join(', ')})`,
        }}
      />
      <span className="mono text-meta">{height(-reach)}</span>
    </div>
  );
}
