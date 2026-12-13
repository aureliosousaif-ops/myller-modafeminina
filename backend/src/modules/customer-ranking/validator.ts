/// Zod validators for customer ranking filters.

import { z } from 'zod';
import { customerRankingFiltersSchema } from './types.js';

export type { CustomerRankingFiltersValidation } from './types.js';

export function validateCustomerRankingFilters(
  data: unknown
): CustomerRankingFiltersValidation {
  const result = customerRankingFiltersSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      JSON.stringify(Object.values(result.error.format()).flat())
    );
  }
  return result.data;
}
