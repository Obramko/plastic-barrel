export type CatalogRuleCode =
  | 'in_use'
  | 'name_taken'
  | 'unnamed_role'
  | 'role_mismatch'
  | 'last_role'
  | 'duplicate_part'
  | 'same_part'
  | 'archived_part'
  | 'unknown_part'
  | 'unknown_customer'
  | 'mixed_combination'
  | 'material_mismatch'
  | 'unknown_printer_profile'
  | 'unknown_filament'
  | 'role_unmapped'
  | 'unknown_slot'
  | 'no_yields'
  | 'service_yields'
  | 'foreign_profile'
  | 'not_found';

/** A catalog change the rules of M2a spec 2.1 to 2.3 and 3.7 refuse. */
export class CatalogRuleError extends Error {
  readonly code: CatalogRuleCode;

  constructor(code: CatalogRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Runs `work`, turning a clash on the unique index `constraint` into `name_taken`. */
export async function uniqueNameOrThrow<T>(
  constraint: string,
  name: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === '23505' &&
      'constraint' in error &&
      error.constraint === constraint
    ) {
      throw new CatalogRuleError('name_taken', `${name} is already taken`);
    }
    throw error;
  }
}
