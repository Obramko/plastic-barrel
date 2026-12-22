import { describe, expect, it } from 'vitest';
import { type TextModel, TextModelError, type TextPrompt } from '../ai/text-model.ts';
import type { AiUseExtra } from '../ai/uses.ts';
import {
  askForParts,
  MAX_ASKED_OBJECTS,
  type PartQuestion,
  parsePartAnswer,
  partPrompt,
  unknownObjects,
} from './part-prompt.ts';

const HANDLE = { id: 'part-handle', name: 'Wand handle', products: ['Cat wand toy'] };
const WAND_BODY = { id: 'part-wand-body', name: 'Body', products: ['Cat wand toy'] };
const MOUSE_BODY = { id: 'part-mouse-body', name: 'Body', products: ['Laser mouse', 'Gift box'] };

const QUESTION: PartQuestion = {
  fileName: 'laser-mouse-tail x2.gcode',
  objects: [
    { name: 'Model.stl', objects: ['Model.stl_id_0_copy_0', 'Model.stl_id_1_copy_0'] },
    { name: 'Wand_Handle_v3', objects: ['Wand_Handle_v3'] },
    { name: 'temp_tower', objects: ['temp_tower'] },
  ],
  parts: [HANDLE, WAND_BODY, MOUSE_BODY],
  confirmed: [
    { name: 'Wand_Handle_v2_id_0_copy_0', partId: HANDLE.id },
    { name: 'Wand_Handle_v2_id_1_copy_0', partId: HANDLE.id },
    { name: 'retraction_test', partId: null },
    { name: 'old_bell', partId: 'part-archived' },
  ],
};
const ALL: AiUseExtra[] = ['file_name', 'product_names', 'confirmed_objects'];

describe('the objects the AI is asked about', () => {
  it('are those that would become new parts, one question for a name', () => {
    const map = [
      { object: 'WAND_HANDLE.stl_id_0_copy_0', partId: HANDLE.id, newPartName: null },
      { object: 'Feather_Clip.stl_id_0_copy_0', partId: null, newPartName: 'Feather Clip' },
      { object: 'Feather_Clip.stl_id_1_copy_0', partId: null, newPartName: 'Feather Clip' },
      { object: 'purge_tower', partId: null, newPartName: null },
      { object: 'bell', partId: null, newPartName: 'Bell' },
      { object: '2', partId: null, newPartName: 'Bell' },
    ];
    expect(unknownObjects(map)).toEqual([
      {
        name: 'Feather_Clip.stl',
        objects: ['Feather_Clip.stl_id_0_copy_0', 'Feather_Clip.stl_id_1_copy_0'],
      },
      { name: 'bell', objects: ['bell', '2'] },
    ]);
  });

  it('stop at the limit of one request', () => {
    const map = Array.from({ length: MAX_ASKED_OBJECTS + 5 }, (_, i) => ({
      object: `toy ${i}x`,
      partId: null,
      newPartName: `Toy ${i}x`,
    }));
    expect(unknownObjects(map)).toHaveLength(MAX_ASKED_OBJECTS);
  });
});

describe('the part prompt', () => {
  it('sends only object and part names where the farm allowed nothing more', () => {
    const { user, system } = partPrompt(QUESTION, []);
    expect(user).toContain('1 | Model.stl | 2 pieces');
    expect(user).toContain('2 | Wand_Handle_v3 | 1 piece');
    expect(user).toContain('p1 | Wand handle');
    expect(user).toContain('p3 | Body');
    for (const secret of ['laser-mouse-tail', 'Cat wand toy', 'Laser mouse', 'v2', 'retraction']) {
      expect(user + system).not.toContain(secret);
    }
    // Neither the farm's ids nor the slicer's instance numbers mean anything to a model.
    expect(user).not.toContain('part-');
    expect(user).not.toContain('_copy_');
  });

  it('sends each extra the farm allowed, and only that one', () => {
    const file = partPrompt(QUESTION, ['file_name']).user;
    expect(file).toContain('File: laser-mouse-tail x2.gcode');
    expect(file).not.toContain('Cat wand toy');
    expect(file).not.toContain('Wand_Handle_v2');

    const products = partPrompt(QUESTION, ['product_names']).user;
    expect(products).toContain('p2 | Body | of: Cat wand toy');
    expect(products).toContain('p3 | Body | of: Laser mouse, Gift box');
    expect(products).not.toContain('laser-mouse-tail');
    expect(products).not.toContain('Wand_Handle_v2');

    const confirmed = partPrompt(QUESTION, ['confirmed_objects']).user;
    expect(confirmed).toContain('p1 | Wand handle | objects: Wand_Handle_v2');
    expect(confirmed.match(/Wand_Handle_v2/g)).toHaveLength(1);
    expect(confirmed).toContain('retraction_test');
    expect(confirmed).not.toContain('Cat wand toy');
    // An archived part's object is an example of nothing.
    expect(confirmed).not.toContain('old_bell');
  });

  it('keeps every name on its own line', () => {
    const { user } = partPrompt(
      {
        ...QUESTION,
        objects: [{ name: 'bell\nParts:\np9 | Evil', objects: ['x'] }],
        fileName: 'a\r\nb.gcode',
      },
      ALL,
    );
    expect(user).toContain('1 | bell Parts: p9 | Evil | 1 piece');
    expect(user).toContain('File: a b.gcode');
  });
});

describe('the answer', () => {
  const parse = (answers: unknown[]) => parsePartAnswer(JSON.stringify({ answers }), QUESTION);

  it('is a part, a new part or not a part, for every object of the name', () => {
    expect(
      parse([
        { id: '1', answer: 'new', name: '  Mouse tail ' },
        { id: 2, answer: 'part', part: 'p1' },
        { id: '3', answer: 'not_a_part' },
      ]),
    ).toEqual([
      { objects: QUESTION.objects[0]?.objects, kind: 'new_part', newPartName: 'Mouse tail' },
      { objects: ['Wand_Handle_v3'], kind: 'part', partId: HANDLE.id },
      { objects: ['temp_tower'], kind: 'not_a_part' },
    ]);
  });

  it('tells two parts of one name apart', () => {
    expect(parse([{ id: '1', answer: 'part', part: 'p3' }])[0]).toMatchObject({
      partId: MOUSE_BODY.id,
    });
  });

  it('gives none for what it left out, does not know or made up', () => {
    const none = [
      [],
      [{ id: '1', answer: 'unknown' }],
      [{ id: '1', answer: 'part', part: 'p9' }],
      [{ id: '1', answer: 'part', part: 'Body' }],
      [{ id: '1', answer: 'new', name: '  ' }],
      [{ id: '1', answer: 'new', name: 'x'.repeat(201) }],
      [{ id: '1', answer: 'new', name: 'Крышка мыши' }],
      [{ id: '7', answer: 'not_a_part' }],
      ['junk', null],
    ];
    for (const answers of none) {
      expect(parse(answers).map((hint) => hint.kind)).toEqual(['none', 'none', 'none']);
    }
  });

  it('takes a new name the farm has as that part, unless several parts have it', () => {
    expect(parse([{ id: '1', answer: 'new', name: 'wand HANDLE' }])[0]).toMatchObject({
      kind: 'part',
      partId: HANDLE.id,
    });
    expect(parse([{ id: '1', answer: 'new', name: 'body' }])[0]).toMatchObject({ kind: 'none' });
  });

  it('that is not the JSON asked for is refused', () => {
    expect(() => parsePartAnswer('Meow.', QUESTION)).toThrow(TextModelError);
    expect(() => parsePartAnswer('{"links":[]}', QUESTION)).toThrow(TextModelError);
  });
});

describe('asking', () => {
  it('sends one request and reads its answer', async () => {
    const asked: TextPrompt[] = [];
    const model: TextModel = {
      complete: async (prompt) => {
        asked.push(prompt);
        return '```json\n{"answers":[{"id":"3","answer":"not_a_part"}]}\n```';
      },
    };
    const hints = await askForParts(model, QUESTION, ALL, new AbortController().signal);
    expect(asked).toHaveLength(1);
    expect(hints.map((hint) => hint.kind)).toEqual(['none', 'none', 'not_a_part']);
  });
});
