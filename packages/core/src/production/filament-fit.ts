import type { PlateSlot } from '../scheduler/model.ts';
import { materialKey } from './filament-maps.ts';

/**
 * How a loaded filament suits the filament profile a plate was sliced for (scheduler rethink spec
 * 6.5a): `fits`, a person `confirm`s it, or it is of `other_material` and the plate is passed over.
 */
export type FilamentFit = 'fits' | 'confirm' | 'other_material';

/** A slot of a plate as its filament profile describes it. */
export type SlotProfile = Pick<
  PlateSlot,
  'filamentProfileId' | 'compatibleFilamentIds' | 'material'
>;

/** What may be loaded: a spool's filament, or one entry of a list without tracking. */
export interface HeldFilament {
  /** The filament profile of a list's entry; null for a spool. */
  profileId: string | null;
  /** The Spoolman filaments it may be. */
  filamentIds: string[];
  materials: string[];
}

const wordsOf = (material: string): string[] =>
  materialKey(material).match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether two names mean one material: their first words are the same, or every word of one is in the
 * other. "PLA+", "PLA-CF" and "Silk PLA" are PLA; PET is not PETG.
 */
export function sameMaterial(a: string, b: string): boolean {
  const [one, other] = [wordsOf(a), wordsOf(b)];
  if (one.length === 0 || other.length === 0) return false;
  return (
    one[0] === other[0] ||
    one.every((word) => other.includes(word)) ||
    other.every((word) => one.includes(word))
  );
}

/**
 * Judges a filament for a slot. The slot's own profile and a linked filament fit whatever their
 * material is called; a side that names no material is in doubt, so a person confirms it.
 */
export function filamentFit(
  slot: SlotProfile,
  held: HeldFilament,
  materialOf: (filamentId: string) => string | null,
): FilamentFit {
  const linked = slot.compatibleFilamentIds ?? [];
  if (held.profileId === slot.filamentProfileId) return 'fits';
  if (held.filamentIds.some((id) => linked.includes(id))) return 'fits';
  const named = (materials: Array<string | null>) =>
    materials.filter((one) => one !== null).filter((one) => wordsOf(one).length > 0);
  const loaded = named(held.materials);
  if (loaded.length === 0 || named([slot.material]).length === 0) return 'confirm';
  const wanted = named([slot.material, ...linked.map(materialOf)]);
  return loaded.some((one) => wanted.some((other) => sameMaterial(one, other)))
    ? 'confirm'
    : 'other_material';
}
