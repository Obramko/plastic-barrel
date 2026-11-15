import { type KeyboardEvent, type PointerEvent, useId, useRef, useState } from 'react';
import type { BedMesh } from './bedMesh.ts';
import { MeshScale } from './MeshScale.tsx';
import { heightColour, meshReach } from './meshColours.ts';

const WIDTH = 420;
const HEIGHT = 360;
/** Sub-steps between two probed points, so the surface reads smooth without a 3D library. */
const STEPS = 4;
/** Where the view starts: from the front left, above the bed. */
const START = { azimuth: -35, elevation: 32 };
/** A turn per arrow key press, in degrees. */
const TURN = 10;

/** The height between probed points, bilinear, at (fx, fy) from 0 to 1 across the grid. */
function heightAt(points: number[][], fx: number, fy: number): number {
  const rows = points.length;
  const columns = points[0]?.length ?? 1;
  if (rows < 2 || columns < 2) return points[0]?.[0] ?? 0;
  const x = fx * (columns - 1);
  const y = fy * (rows - 1);
  const x0 = Math.min(Math.floor(x), columns - 2);
  const y0 = Math.min(Math.floor(y), rows - 2);
  const dx = x - x0;
  const dy = y - y0;
  const p = (row: number, column: number) => points[row]?.[column] ?? 0;
  return (
    (p(y0, x0) * (1 - dx) + p(y0, x0 + 1) * dx) * (1 - dy) +
    (p(y0 + 1, x0) * (1 - dx) + p(y0 + 1, x0 + 1) * dx) * dy
  );
}

/**
 * The mesh as a surface in Fluidd's colours, seen from above the front left and turned by dragging or
 * with the arrow keys. Heights are stretched so a tenth of a millimetre shows; the caption says so.
 */
export interface BedMesh3DWords {
  /** What the picture shows, for a screen reader: the range of the heights. */
  label: string;
  /** How to turn it, and that the thick edge is the front. */
  hint: string;
}

/** Words come in from the caller, so this chunk carries no library of its own. */
export function BedMesh3D({
  mesh,
  height,
  words,
}: {
  mesh: BedMesh;
  height: (mm: number) => string;
  words: BedMesh3DWords;
}) {
  const hintId = useId();
  const [view, setView] = useState(START);
  const drag = useRef<{ x: number; y: number; azimuth: number; elevation: number } | null>(null);
  const reach = meshReach(mesh.points);
  const rows = mesh.points.length;
  const columns = mesh.points[0]?.length ?? 0;
  const az = (view.azimuth * Math.PI) / 180;
  const el = (view.elevation * Math.PI) / 180;
  const stretch = 0.45 / reach;
  const project = (u: number, v: number, z: number) => {
    // u from left to right and v from front to back, both -1 to 1; z in millimetres.
    const x1 = u * Math.cos(az) - v * Math.sin(az);
    const y1 = u * Math.sin(az) + v * Math.cos(az);
    const up = z * stretch * Math.cos(el) + y1 * Math.sin(el);
    const depth = y1 * Math.cos(el) - z * stretch * Math.sin(el);
    return { x: WIDTH / 2 + x1 * 140, y: HEIGHT / 2 - up * 140, depth };
  };
  const nx = Math.max(1, (columns - 1) * STEPS);
  const ny = Math.max(1, (rows - 1) * STEPS);
  const z = (i: number, j: number) => heightAt(mesh.points, i / nx, j / ny);
  const quads: Array<{ key: string; d: string; fill: string; depth: number }> = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const corners = [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ].map(([a = 0, b = 0]) => project((a / nx) * 2 - 1, (b / ny) * 2 - 1, z(a, b)));
      quads.push({
        key: `${i}:${j}`,
        d: `M${corners.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join('L')}Z`,
        fill: heightColour((z(i, j) + z(i + 1, j) + z(i + 1, j + 1) + z(i, j + 1)) / 4, reach),
        depth: corners.reduce((sum, c) => sum + c.depth, 0) / 4,
      });
    }
  }
  // The far side first, so the near one covers it.
  quads.sort((a, b) => b.depth - a.depth);
  const floor = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u = 0, v = 0]) => project(u, v, -reach));

  function turn(azimuth: number, elevation: number) {
    setView({
      azimuth: ((azimuth % 360) + 360) % 360,
      elevation: Math.min(80, Math.max(5, elevation)),
    });
  }
  function onKeyDown(event: KeyboardEvent) {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-TURN, 0],
      ArrowRight: [TURN, 0],
      ArrowUp: [0, TURN],
      ArrowDown: [0, -TURN],
    };
    if (event.key === 'Home') {
      setView(START);
      event.preventDefault();
      return;
    }
    const move = moves[event.key];
    if (move === undefined) return;
    turn(view.azimuth + move[0], view.elevation + move[1]);
    event.preventDefault();
  }
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    drag.current = { x: event.clientX, y: event.clientY, ...view };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const from = drag.current;
    if (from === null) return;
    turn(
      from.azimuth - (event.clientX - from.x) / 2,
      from.elevation + (event.clientY - from.y) / 3,
    );
  }

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-stretch gap-2">
        <div
          role="application"
          aria-label={words.label}
          aria-describedby={hintId}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the view turns with the arrow keys, so it takes focus
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => {
            drag.current = null;
          }}
          className="min-w-0 flex-1 cursor-grab touch-none rounded-control outline-brass-hi focus-visible:outline-2 focus-visible:outline-offset-2 active:cursor-grabbing"
        >
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            className="block h-auto w-full"
          >
            <path
              d={`M${floor.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join('L')}Z`}
              className="fill-field stroke-furniture"
            />
            {quads.map((quad) => (
              <path
                key={quad.key}
                d={quad.d}
                fill={quad.fill}
                className="stroke-ground/20"
                strokeWidth={0.5}
              />
            ))}
            <path
              d={`M${floor[0]?.x.toFixed(1)},${floor[0]?.y.toFixed(1)}L${floor[1]?.x.toFixed(1)},${floor[1]?.y.toFixed(1)}`}
              strokeWidth={3}
              className="stroke-muted"
            />
          </svg>
        </div>
        <MeshScale reach={reach} height={height} />
      </div>
      <figcaption id={hintId} className="text-meta text-muted">
        {words.hint}
      </figcaption>
    </figure>
  );
}
