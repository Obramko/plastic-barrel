import AjvCompiler from '@fastify/ajv-compiler';
import SerializerSelector from '@fastify/fast-json-stringify-compiler';
import type { FastifyServerOptions } from 'fastify';

type CompilersFactory = NonNullable<
  NonNullable<FastifyServerOptions['schemaController']>['compilersFactory']
>;
type Validate = ((...args: unknown[]) => unknown) & { errors?: unknown };
type Serialize = (doc: unknown) => string;

/**
 * Fastify's own validators and serializers (Ajv and fast-json-stringify, with Fastify's options),
 * each compiled the first time its route needs it rather than while the server starts. Compiling
 * every route's schemas takes most of a server's start, and a server that answers a few routes,
 * such as one a test builds, then skips the rest. A schema that does not compile fails its route
 * when the route is first used, not the start.
 */
export function compileOnFirstUse(): CompilersFactory {
  const buildValidator = AjvCompiler();
  const buildSerializer = SerializerSelector();
  return {
    buildValidator: ((externalSchemas: never, options: never) => {
      const compile = buildValidator(externalSchemas, options) as unknown as (
        route: unknown,
      ) => Validate;
      return (route: unknown) => {
        let compiled: Validate | null = null;
        const validate: Validate = (...args) => {
          compiled ??= compile(route);
          return compiled(...args);
        };
        // Fastify reads the errors of a failed validation from the function it was given.
        Object.defineProperty(validate, 'errors', { get: () => compiled?.errors });
        return validate;
      };
    }) as NonNullable<CompilersFactory['buildValidator']>,
    buildSerializer: ((externalSchemas: unknown, options: never) => {
      const compile = buildSerializer(externalSchemas, options) as unknown as (
        route: unknown,
      ) => Serialize;
      return (route: unknown) => {
        let compiled: Serialize | null = null;
        return (doc: unknown) => {
          compiled ??= compile(route);
          return compiled(doc);
        };
      };
    }) as NonNullable<CompilersFactory['buildSerializer']>,
  };
}
