import { strFromU8, strToU8 } from 'fflate';
import type { FilledBed, Placement, Project, ProjectPart, ProjectPlate } from 'platenest';
import { carriedSettings, type SamePart } from './part-settings.ts';
import { attribute, metadata, type Tag, tags } from './xml.ts';

const MODEL = '3D/3dmodel.model';
const OBJECTS = 'Metadata/model_settings.config';
const PAUSES = 'Metadata/custom_gcode_per_layer.xml';
/** What an object has outside the model, by its place in it: a line in some files, an element in others. */
const LINES = ['Metadata/layer_heights_profile.txt', 'Metadata/brim_ear_points.txt'];
const RANGES = 'Metadata/layer_config_ranges.xml';
const CUTS = 'Metadata/cut_information.xml';

/** What the parts of a bed are in the project: objects of their own, or instances of one. */
export type PlacedAs = 'copies' | 'instances';

/** An object of the project to write. */
interface Target {
  id: string;
  /** The object of the source it comes from. */
  from: string;
  part: ProjectPart;
  same: SamePart | null;
  /** What it is called; empty for the name it has. */
  name: string;
}

export interface Prepared {
  source: Project;
  parts: ProjectPart[];
  beds: FilledBed[];
}

const textOf = (files: Project['files'], name: string) => {
  const bytes = files[name];
  return bytes === undefined ? '' : strFromU8(bytes);
};
const idOf = (tag: Tag) => attribute(tag, 'id') ?? '';
const keyOf = (tag: Tag) => attribute(tag, 'key') ?? '';
const withId = (text: string, id: number | string) =>
  text.replace(/(\sid=)(?:"[^"]*"|'[^']*')/, `$1"${id}"`);
/** Objects as the slicer counts them: in the order the build first names them. */
const orderOf = (model: string) => [
  ...new Set([...tags(model, 'item')].map((tag) => attribute(tag, 'objectid') ?? '')),
];

/**
 * The source as `writeProject` of platenest needs it for what it does not do itself. A part takes
 * its settings from the chosen plate when that has the same part, and what a person changed along
 * when it has not; as copies, every part on a bed becomes an object of its own.
 */
export function prepare(
  source: Project,
  asked: {
    parts: readonly ProjectPart[];
    /** The new names of the parts, in their order. */
    names: ReadonlyArray<string | null>;
    beds: readonly FilledBed[];
    as: PlacedAs;
  },
  chosen: {
    project: Project;
    /** It has no settings, so only what is set on the parts themselves stays. */
    isBare: boolean;
    sameAs: (part: ProjectPart) => SamePart | null;
  } | null,
): Prepared {
  const { as } = asked;
  const parts = [...asked.parts];
  const names = parts.map((_, index) => oneLine(asked.names[index] ?? ''));
  if (chosen === null && as === 'instances') {
    const config = textOf(source.files, OBJECTS);
    const renamed = [...tags(config, 'object')].reduce((text, tag) => {
      const name = names[parts.findIndex(({ object }) => object === idOf(tag))] ?? '';
      return text.replace(tag.outer, () => withName(tag, name));
    }, config);
    const files = { ...source.files, [OBJECTS]: strToU8(renamed) };
    return { source: { ...source, files }, parts, beds: [...asked.beds] };
  }
  const model = textOf(source.files, MODEL);
  const order = orderOf(model);
  const known = new Map(parts.map((part) => [part, chosen?.sameAs(part) ?? null]));
  const targets: Target[] = [];
  const target = (part: ProjectPart, id: string): void => {
    const name = names[parts.indexOf(part)] ?? '';
    targets.push({ id, from: part.object, part, same: known.get(part) ?? null, name });
  };
  let beds = [...asked.beds];
  let own = parts;
  if (as === 'instances') {
    for (const id of order) {
      const part = parts.find((each) => each.object === id);
      if (part !== undefined) target(part, id);
    }
  } else {
    own = [];
    const taken = [...tags(model, 'object')].map((tag) => Number(idOf(tag)) || 0);
    let last = taken.reduce((most, id) => Math.max(most, id), 0);
    const laid = beds.map((): Placement[] => []);
    for (const id of order) {
      beds.forEach(({ placements }, bed) => {
        for (const placement of placements) {
          const part = parts[placement.item];
          if (part?.object !== id) continue;
          last += 1;
          target(part, String(last));
          own.push({ ...part, object: String(last) });
          laid[bed]?.push({ ...placement, item: own.length - 1 });
        }
      });
    }
    beds = beds.map((bed, index) => ({ ...bed, placements: laid[index] ?? [] }));
  }

  const files: Record<string, Uint8Array> = { ...source.files };
  const put = (name: string, text: string | null) => {
    if (text === null) delete files[name];
    else files[name] = strToU8(text);
  };
  if (as === 'copies') put(MODEL, withCopies(model, targets));
  put(OBJECTS, configOf(source, chosen, targets));
  const notes = (name: string, find: (text: string, index: number) => string | undefined) => {
    const [mine, theirs] = [source, chosen?.project ?? source].map(({ files: all }) => ({
      text: textOf(all, name),
      order: orderOf(textOf(all, MODEL)),
    })) as [{ text: string; order: string[] }, { text: string; order: string[] }];
    return targets.flatMap(({ from, same }, index) => {
      const other = same?.shape === true && name !== CUTS ? same.part.object : null;
      const { text, order: all } = other === null ? mine : theirs;
      const found = find(text, all.indexOf(other ?? from) + 1);
      return found === undefined ? [] : [{ note: found, index: index + 1 }];
    });
  };
  for (const name of LINES) {
    const found = notes(name, (text, index) =>
      text.split('\n').find((line) => line.startsWith(`object_id=${index}|`)),
    );
    const head = (textOf(source.files, name) || textOf(chosen?.project.files ?? {}, name))
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('object_id='));
    const lines = found.map(({ note, index }) => note.replace(/\d+/, String(index)));
    put(name, lines.length === 0 ? null : [...head, ...lines, ''].join('\n'));
  }
  for (const name of [RANGES, CUTS]) {
    const found = notes(
      name,
      (text, index) => [...tags(text, 'object')].find((tag) => idOf(tag) === String(index))?.outer,
    );
    const objects = found.map(({ note, index }) => withId(note, index)).join('\n');
    put(name, found.length === 0 ? null : `<objects>\n${objects}\n</objects>\n`);
  }
  // Without settings of its own nothing of the source is carried beyond what is set here.
  const settings = chosen === null ? source.settings : {};
  return { source: { ...source, settings, files }, parts: own, beds };
}

/** The pauses and colour changes of the plate that gives the settings, as those of the source's. */
export function withPausesOf(
  source: Project,
  plate: ProjectPlate,
  chosen: { project: Project; plate: ProjectPlate },
): Project {
  const { [PAUSES]: _, ...files } = source.files;
  const theirs = [...tags(textOf(chosen.project.files, PAUSES), 'plate')].find((tag) =>
    [...tags(tag.inner, 'plate_info')].some((info) => idOf(info) === String(chosen.plate.number)),
  );
  if (theirs === undefined) return { ...source, files };
  const own = theirs.outer.replace(/(<plate_info\s+id=")\d+/, `$1${plate.number}`);
  const pauses = strToU8(`<custom_gcodes_per_layer>\n${own}\n</custom_gcodes_per_layer>\n`);
  return { ...source, files: { ...files, [PAUSES]: pauses } };
}

const hex = (value: number, length: number) => value.toString(16).padStart(length, '0');

/** The model with an object for every copy. All of one part show the same mesh. */
function withCopies(model: string, targets: readonly Target[]): string {
  const at = model.search(/<build[\s/>]/);
  const head = model.slice(0, at);
  const build = [...tags(model.slice(at), 'build')][0]?.open;
  if (build === undefined) throw new RangeError('the model has no build');
  const objects = new Map([...tags(head, 'object')].map((tag) => [idOf(tag), tag]));
  const copies = targets.map(({ id, from }) => {
    const { open, inner } = objects.get(from) as Tag;
    const number = Number(id);
    const named = withId(open, id).replace(
      /(\sp:UUID=")[^"]*/,
      `$1${hex(number, 8)}-61cb-4c03-9d28-80fed5dfa1dc`,
    );
    const components = [...tags(inner, 'component')].map(({ outer }, index) =>
      outer.replace(
        /(\sp:UUID=")[^"]*/,
        `$1${hex(number, 4)}${hex(index, 4)}-b206-40ff-9872-83e8017abed1`,
      ),
    );
    // An object that is a mesh itself is not written again.
    if (components.length === 0) components.push(`<component objectid="${from}"/>`);
    return `${named}<components>\n${components.join('\n')}\n</components></object>`;
  });
  const items = targets.map(({ id }) => `<item objectid="${id}"/>`);
  const resources = head.replace('</resources>', () => `${copies.join('\n')}\n</resources>`);
  return `${resources}${build.replace(/\/>$/, '>')}\n${items.join('\n')}\n</build>\n</model>\n`;
}

/** The object printed with the only filament there is; a volume with 0 follows its object. */
const withFirstFilament = (object: string) =>
  object.replace(/(<metadata\s+key="extruder"\s+value=")[1-9]\d*/g, '$11');
const partsIn = (object: Tag) => [...tags(object.inner, 'part')];
const without = (text: string, all: readonly Tag[]) =>
  all.reduce((left, { outer }) => left.replace(outer, () => ''), text);

const oneLine = (name: string) => name.replace(/[\p{Cc}\s]+/gu, ' ').trim();

/** An object under another name. Its only volume gets that too, as when a person renames it in the slicer. */
function withName(object: Tag, name: string): string {
  if (name === '') return object.outer;
  const line = metadata({ name });
  const named = (inner: string) => {
    const old = [...tags(inner, 'metadata')].find((tag) => keyOf(tag) === 'name');
    return old === undefined ? `\n${line}${inner}` : inner.replace(old.outer, () => line);
  };
  const parts = partsIn(object);
  const [only] = parts;
  const volumes =
    parts.length === 1 && only !== undefined && only.outer !== only.open
      ? [`${only.open}${named(only.inner)}</part>`]
      : parts.map(({ outer }) => outer);
  const own = named(without(object.inner, parts)).trimEnd();
  return `${object.open}${[own, ...volumes].join('\n')}\n</object>`;
}

/** The objects with their settings, and the source's plates as they are. */
function configOf(
  source: Project,
  chosen: { project: Project; isBare: boolean } | null,
  targets: readonly Target[],
): string {
  const config = textOf(source.files, OBJECTS);
  const objectsOf = (text: string) =>
    new Map([...tags(text, 'object')].map((tag) => [idOf(tag), tag]));
  const mine = objectsOf(config);
  const theirs = objectsOf(chosen === null ? '' : textOf(chosen.project.files, OBJECTS));
  const carried =
    chosen === null || chosen.isBare
      ? {}
      : carriedSettings(source.settings, chosen.project.settings);
  const objects = targets.flatMap(({ id, from, same, name }) => {
    const object = mine.get(from);
    if (object === undefined) return [];
    const parts = partsIn(object);
    const outside = without(object.inner, parts);
    const own = [...tags(outside, 'metadata')];
    const rest = without(outside, own).trim();
    const other = same === null ? undefined : theirs.get(same.part.object);
    let set = own.map(({ outer }) => outer);
    let inner = parts.map(({ outer }) => outer);
    if (other !== undefined) {
      const given = partsIn(other);
      const settings = [...tags(without(other.inner, given), 'metadata')];
      set = [
        ...own.filter((tag) => keyOf(tag) === 'name'),
        ...settings.filter((tag) => keyOf(tag) !== 'name'),
      ].map(({ outer }) => outer);
      const kinds = (all: Tag[]) => all.map((part) => attribute(part, 'subtype')).join();
      if (same?.shape === true && kinds(parts) === kinds(given)) {
        inner = parts.map((part, index) => withSettingsOf(part, given[index] as Tag));
      }
    } else {
      const keys = new Set(own.map(keyOf));
      set.push(
        metadata(Object.fromEntries(Object.entries(carried).filter(([key]) => !keys.has(key)))),
      );
    }
    const all = [...set, ...inner, rest].join('\n');
    const open = withId(object.open, id);
    const written = chosen?.isBare ? withFirstFilament(all) : all;
    return withName(
      { open, inner: `\n${written}\n`, outer: `${open}\n${written}\n</object>` },
      name,
    );
  });
  const plates = [...tags(config, 'plate')].map(({ outer }) => outer);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${[...objects, ...plates].join('\n')}\n</config>\n`;
}

/** What tells where a volume is and came from, unlike its settings. */
const PLACE = /^(name|matrix|source_.*)$/;

/** A volume of the source with what is set on the same volume of the other object. */
function withSettingsOf(part: Tag, other: Tag): string {
  const own = [...tags(part.inner, 'metadata')];
  const set = [
    ...own.filter((tag) => PLACE.test(keyOf(tag))),
    ...[...tags(other.inner, 'metadata')].filter((tag) => !PLACE.test(keyOf(tag))),
  ];
  const lines = [...set.map(({ outer }) => outer), without(part.inner, own).trim()];
  return `${part.open}\n${lines.join('\n')}\n</part>`;
}
