/// Zod validator for favorite toggle input.
// Reuses the schema defined in types.ts but exported independently for route guards.

import { z } from 'zod';
import { favoriteToggleSchema } from './types.js';

export type FavoriteToggleValidation = z.infer<typeof favoriteToggleSchema>;

export function validateFavoriteToggle(
  input: unknown
): FavoriteToggleValidation {
  const result = favoriteToggleSchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.format();
    throw new Error(
      JSON.stringify(Object.values(issues).flat())
    );
  }
  return result.data;
}
