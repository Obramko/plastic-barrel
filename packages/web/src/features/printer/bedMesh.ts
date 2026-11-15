import { useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';

/** The newest mesh of each kind (`GET /api/printers/{id}/bed-measurements/latest`). */
export type LatestMeshes =
  paths['/api/printers/{id}/bed-measurements/latest']['get']['responses'][200]['content']['application/json'];
export type BedMesh = NonNullable<LatestMeshes['controlled']>;

export interface MeshPoint {
  z: number;
  /** Where on the bed, in millimetres; null when the probed area is unknown. */
  x: number | null;
  y: number | null;
}

/**
 * The highest and the lowest probed point and where they are. Rows run from the front (lowest Y)
 * to the back, each from the lowest X, as Klipper probes them.
 */
export function meshExtremes(mesh: Pick<BedMesh, 'points' | 'areaMin' | 'areaMax'>): {
  highest: MeshPoint;
  lowest: MeshPoint;
  columns: number;
  rows: number;
} {
  const rows = mesh.points.length;
  const columns = mesh.points[0]?.length ?? 0;
  const at = (row: number, column: number): MeshPoint => {
    const z = mesh.points[row]?.[column] ?? 0;
    const [minX, minY] = mesh.areaMin ?? [];
    const [maxX, maxY] = mesh.areaMax ?? [];
    if (minX === undefined || minY === undefined || maxX === undefined || maxY === undefined) {
      return { z, x: null, y: null };
    }
    const step = (min: number, max: number, index: number, count: number) =>
      Math.round(count < 2 ? min : min + ((max - min) * index) / (count - 1));
    return { z, x: step(minX, maxX, column, columns), y: step(minY, maxY, row, rows) };
  };
  let high = [0, 0];
  let low = [0, 0];
  mesh.points.forEach((line, row) => {
    line.forEach((z, column) => {
      if (z > (mesh.points[high[0] ?? 0]?.[high[1] ?? 0] ?? z)) high = [row, column];
      if (z < (mesh.points[low[0] ?? 0]?.[low[1] ?? 0] ?? z)) low = [row, column];
    });
  });
  return {
    highest: at(high[0] ?? 0, high[1] ?? 0),
    lowest: at(low[0] ?? 0, low[1] ?? 0),
    columns,
    rows,
  };
}

/** Heights with a sign and two decimals, so the cells line up. */
export function useHeight(): (mm: number) => string {
  const { i18n } = useLingui();
  return (mm) =>
    i18n.number(mm, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      signDisplay: 'exceptZero',
    });
}
