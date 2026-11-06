import { useCameraLight } from '../printer/useCameraLight.ts';

/** Holds a lease on the light of a neighbour's camera, so its picture is bright when it comes up. */
export function NeighbourLight({ printerId, camera }: { printerId: string; camera: string }) {
  useCameraLight(printerId, camera, null);
  return null;
}
