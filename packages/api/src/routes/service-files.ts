import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  LANGUAGES,
  type Language,
  macroName,
  macrosText,
  macroText,
  SERVICE_ACTIONS,
  type ServiceAction,
  serviceThumbnailLabel,
} from '@plastic-barrel/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import { ErrorBody } from '../schemas.ts';
import { drawThumbnail } from '../service-thumbnails.ts';

/** The largest side an example may have, as for a thumbnail list in the settings. */
const MAX_SIDE = 1024;

/** An example changes only with a release of the drawing, so a day is long enough to keep it. */
const EXAMPLE_CACHE_CONTROL = 'private, max-age=86400';

const ActionSchema = Type.Unsafe<ServiceAction>({
  type: 'string',
  enum: [...SERVICE_ACTIONS],
  description:
    'The service action: a plate cleared with an outcome, a spool replaced, or the printer put out of service.',
});

const LanguageSchema = Type.Unsafe<Language>({
  type: 'string',
  enum: [...LANGUAGES],
  description: 'The language of the words under the glyph.',
});

const Side = (what: string) =>
  Type.Integer({ minimum: 1, maximum: MAX_SIDE, description: `The ${what} in pixels.` });

/**
 * Examples for the settings page of service files (M2c spec 5.2 and 5.4): the thumbnail a printer
 * would show for an action, and the text of the Klipper macros to copy.
 */
export function serviceFileRoutes(app: FastifyInstance): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    '/api/service-files/thumbnail',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['service files'],
        description:
          'The thumbnail of a service action, drawn at exactly `width` by `height` pixels (1 to 1024 ' +
          'each), as the settings page shows it: the same request gives the same picture. ' +
          '`coloured` has the colour of the action as the ground, `dark` a dark ground; the words ' +
          'come in `language`.',
        querystring: Type.Object({
          action: ActionSchema,
          width: Side('width'),
          height: Side('height'),
          style: Type.Union([Type.Literal('coloured'), Type.Literal('dark')], {
            description: 'The look of the picture.',
          }),
          language: LanguageSchema,
        }),
        response: {
          200: {
            description: 'The picture.',
            content: { 'image/png': { schema: { type: 'string', format: 'binary' } } },
          },
          400: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { action, width, height, style, language } = request.query;
      const png = await drawThumbnail({
        action,
        width,
        height,
        style,
        label: serviceThumbnailLabel(action, language),
      });
      // The binary answer is outside the typed response of the error bodies.
      const untyped: FastifyReply = reply;
      return untyped
        .header('Content-Type', 'image/png')
        .header('Cache-Control', EXAMPLE_CACHE_CONTROL)
        .send(Buffer.from(png));
    },
  );

  api.get(
    '/api/service-files/macros',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags: ['service files'],
        description:
          'The text of the Klipper macros of the service actions, for a person to copy into the ' +
          "printer's configuration. A macro only writes a line to the console, which the manager " +
          'reads; it holds no secret and changes nothing. `text` holds all of them, `macros` one each. ' +
          '`text` also holds `PB_START_CONFIRM`, which confirms the start the scheduler reserved on ' +
          'the printer and waits for a person, for this print only; it is no service action, so ' +
          '`macros` leaves it out. ' +
          'The text is the same in every language.',
        response: {
          200: Type.Object({
            text: Type.String({ description: 'All the macros, one after the other.' }),
            macros: Type.Array(
              Type.Object({
                action: ActionSchema,
                name: Type.String({ description: 'The macro name, such as `PB_CLEARED_REPEAT`.' }),
                text: Type.String({ description: 'The macro as it goes into the configuration.' }),
              }),
            ),
          }),
        },
      },
    },
    async () => ({
      text: macrosText(),
      macros: SERVICE_ACTIONS.map((action) => ({
        action,
        name: macroName(action),
        text: macroText(action),
      })),
    }),
  );
}
