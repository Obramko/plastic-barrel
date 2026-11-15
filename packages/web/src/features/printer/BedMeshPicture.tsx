import { useLingui } from '@lingui/react/macro';
import type { BedMeshView } from '@plastic-barrel/core';
import { lazy, Suspense, useState } from 'react';
import { useSaveSettings, useSettings } from '../../app/settings.ts';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { type BedMesh, useHeight } from './bedMesh.ts';

// Seldom opened, so each picture is a chunk of its own: the printer page carries neither, and the
// surface's drawing loads only for someone who chose 3D.
const BedMesh2D = lazy(() =>
  import('./BedMesh2D.tsx').then((module) => ({ default: module.BedMesh2D })),
);
const BedMesh3D = lazy(() =>
  import('./BedMesh3D.tsx').then((module) => ({ default: module.BedMesh3D })),
);

/**
 * A mesh as cells with their heights or as a surface, with a switch between the two. The choice is the
 * person's own and stays for the next printer.
 */
export function BedMeshPicture({ mesh }: { mesh: BedMesh }) {
  const { t } = useLingui();
  const settings = useSettings();
  const save = useSaveSettings();
  // The switch follows at once; the setting is saved behind it, and a failed save still shows the
  // chosen view until the page reloads.
  const [chosen, setChosen] = useState<BedMeshView | null>(null);
  const view: BedMeshView = chosen ?? settings.data?.effective.bedMeshView ?? '2d';
  const height = useHeight();
  const flat = mesh.points.flat();
  const [minX, maxX] = [mesh.areaMin?.[0], mesh.areaMax?.[0]];
  const front = t({ context: 'bed mesh', message: 'Front' });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SegmentedControl
        label={t`Mesh view`}
        labelHidden
        options={[
          { id: '2d', label: '2D' },
          { id: '3d', label: '3D' },
        ]}
        value={view}
        onChange={(next) => {
          setChosen(next);
          void save.mine({ bedMeshView: next });
        }}
      />
      <Suspense
        fallback={
          <p role="status" className="m-0 text-muted">
            {t`Loading…`}
          </p>
        }
      >
        {view === '3d' ? (
          <BedMesh3D
            mesh={mesh}
            height={height}
            words={{
              label: t`Bed mesh as a surface, from ${height(Math.min(...flat))} to ${height(Math.max(...flat))} mm`,
              hint: t`The thick edge is the front. Heights are stretched to show the shape. Drag or use the arrow keys to turn it.`,
            }}
          />
        ) : (
          <BedMesh2D
            mesh={mesh}
            height={height}
            words={{
              back: t({ context: 'bed mesh', message: 'Back' }),
              front:
                minX === undefined || maxX === undefined
                  ? front
                  : t({ context: 'bed mesh', message: `Front · X ${minX}–${maxX} mm` }),
              caption: t`Bed mesh in millimetres, back row first, each row from the left`,
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
