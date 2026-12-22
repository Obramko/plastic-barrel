import type { FarmPicture } from '@plastic-barrel/core';
import type { ReadAs } from '../read-as.ts';
import type { FactsFor, QuestionSubject } from './facts.ts';

interface Plate {
  name: string;
  currentVersionId: string | null;
  versions: { id: string; number: number; thumbnailUrl: string | null }[];
}
interface Part {
  name: string;
  imageId: string | null;
}
interface Run {
  printerName: string;
  versionId: string | null;
}

/** What `GET /api/images/{id}` asks for: a part's picture is offered only to who can open it. */
const PART_PICTURES = 'printers.view';

/**
 * The pictures the farm keeps of its plates and parts, read as the person who asks. A plate shows its
 * current version; the print a question is about, and one that runs now, shows the version it prints.
 * Which of them an answer may show is for `picturesFor` to say.
 */
export async function farmPictures(
  readAs: ReadAs,
  { person, signal }: FactsFor,
  subject: QuestionSubject | null,
): Promise<FarmPicture[]> {
  const read = async <T>(url: string): Promise<T | null> => {
    signal.throwIfAborted();
    const { status, body } = await readAs(person, url);
    return status === 200 ? (body as T) : null;
  };
  const [plates, parts, open, asked] = await Promise.all([
    read<Plate[]>('/api/plates'),
    person.permissions.has(PART_PICTURES) ? read<Part[]>('/api/parts') : null,
    read<Run[]>('/api/print-runs?open=true'),
    subject?.type === 'print_run' ? read<Run>(`/api/print-runs/${subject.id}`) : null,
  ]);
  const versions = new Map(
    (plates ?? []).flatMap((plate) =>
      plate.versions.map((version) => [version.id, { plate, version }] as const),
    ),
  );
  /** The version of a run, when the plate itself would show another. */
  const older = ({ printerName, versionId }: Run, isAsked: boolean): FarmPicture[] => {
    const found = versions.get(versionId ?? '');
    if (found === undefined) return [];
    const { plate, version } = found;
    const { thumbnailUrl: path } = version;
    if (path === null || plate.currentVersionId === version.id) return [];
    const print = isAsked ? 'the print the question is about' : `what ${printerName} prints now`;
    return [
      {
        path,
        about: `${print}: the plate "${plate.name}", version ${version.number}`,
        alt: `${plate.name} v${version.number}`,
        names: isAsked ? [plate.name] : [printerName, plate.name],
      },
    ];
  };
  return [
    ...(asked === null ? [] : older(asked, true)),
    ...(open ?? []).flatMap((run) => older(run, false)),
    ...(plates ?? []).flatMap(({ name, currentVersionId, versions: all }) => {
      const path = all.find(({ id }) => id === currentVersionId)?.thumbnailUrl ?? null;
      return path === null
        ? []
        : [{ path, about: `the plate "${name}"`, alt: name, names: [name] }];
    }),
    ...(parts ?? []).flatMap(({ name, imageId }) =>
      imageId === null
        ? []
        : [
            {
              path: `/api/images/${imageId}`,
              about: `the part "${name}"`,
              alt: name,
              names: [name],
            },
          ],
    ),
  ];
}
