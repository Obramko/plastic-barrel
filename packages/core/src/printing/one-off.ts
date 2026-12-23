import type { PlateVersion } from '../production/plates.ts';
import type { GcodeAnalysis } from './gcode-read.ts';
import type { StartRefusal } from './start-options.ts';
import type { UploadProposal } from './upload-match.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Why a one-off file starts on no printer, whichever the printer (plain printing 2.3, 2.4), or null.
 * `other_profile` when the farm could not match the profile the file was sliced for to the profile it
 * came for: it is unknown, or the file names another one. `one_off_pause_change` when the reading has
 * filament changes at a pause, which only a plate version plans. Per-printer reasons are
 * `uploadStartRefusals`'s.
 */
export function oneOffStartBlock(upload: {
  profileId: UploadProposal['profileId'];
  mismatch: UploadProposal['mismatch'];
  pauseChanges: GcodeAnalysis['pauseChanges'];
}): Extract<StartRefusal, 'other_profile' | 'one_off_pause_change'> | null {
  if (upload.profileId === null || upload.mismatch !== null) return 'other_profile';
  if (upload.pauseChanges.length > 0) return 'one_off_pause_change';
  return null;
}

/**
 * When the farm removes a one-off file (plain printing 7.1): `keepDays` days after its last run ended,
 * or after it arrived when it never printed. Null when it stays until a person deletes it (`keepDays`
 * 0) and while a run of it is open. Takes the dates, not the time of day, so the cleanup decides with
 * its own clock.
 */
export function oneOffRemoveAt(input: {
  keepDays: number;
  arrivedAt: Date;
  lastRunEndedAt: Date | null;
  openRun: boolean;
}): Date | null {
  if (input.keepDays <= 0 || input.openRun) return null;
  const from = input.lastRunEndedAt ?? input.arrivedAt;
  return new Date(from.getTime() + input.keepDays * DAY_MS);
}

/**
 * A one-off file's reading as a version with no parts (plain printing 5.2), so a start, its spool
 * warnings and its runout read the file as they read a version: the slicer's time, the first slot's
 * first-layer bed temperature, and each slot with its grams and the filament profile of the file's
 * printer profile that has its name. A slot whose name finds no profile there, or one in a file of
 * no known profile, gets an empty `filamentProfileId` and warns of no link. The id is the upload's.
 */
export function oneOffVersion(
  upload: {
    id: string;
    analysis: {
      printTimeS: GcodeAnalysis['printTimeS'];
      slots: Array<
        Pick<
          GcodeAnalysis['slots'][number],
          'slot' | 'profileName' | 'grams' | 'firstLayerBedC' | 'nozzleC' | 'density' | 'feed'
        >
      >;
    };
  },
  profileId: string | null,
  filaments: ReadonlyArray<{ id: string; name: string; printerProfileId: string }>,
): PlateVersion {
  const key = (name: string) => name.trim().toLowerCase();
  const { analysis } = upload;
  return {
    id: upload.id,
    number: 0,
    createdAt: new Date(0),
    durationS: analysis.printTimeS,
    historyS: null,
    bedTempC: analysis.slots[0]?.firstLayerBedC ?? null,
    yields: {},
    roles: [],
    hasFile: true,
    slots: analysis.slots.map((slot) => {
      const named = filaments.filter(
        (filament) =>
          profileId !== null &&
          filament.printerProfileId === profileId &&
          slot.profileName !== null &&
          key(filament.name) === key(slot.profileName),
      );
      return {
        slot: slot.slot,
        filamentProfileId: named.length === 1 ? (named[0]?.id ?? '') : '',
        grams: slot.grams ?? 0,
        feed: slot.feed,
        nozzleC: slot.nozzleC,
        ...(slot.density == null ? {} : { slicerDensity: slot.density }),
      };
    }),
  };
}
