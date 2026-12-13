/// Zod validators for restock alert input.

import { type z } from 'zod';
import {
  restockAlertCreateSchema,
  alertEligibilitySchema,
} from './types.js';

export type { AlertEligibility } from './types.js';

// Validate restock alert creation input
export function validateRestockAlertCreate(
  input: unknown
): z.infer<typeof restockAlertCreateSchema> {
  const result = restockAlertCreateSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      JSON.stringify(Object.values(result.error.format()).flat())
    );
  }
  return result.data;
}

// Validate alert eligibility result
export function validateAlertEligibility(
  data: unknown
): z.infer<typeof alertEligibilitySchema> {
  const result = alertEligibilitySchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      JSON.stringify(Object.values(result.error.format()).flat())
    );
  }
  return result.data;
}
