/// Zod validator for order history filters.

import { z } from 'zod';

// Define the schema inline to avoid export issues
const OrderHistoryFiltersSchema = z.object({
  status: z.enum(['Pedido criado', 'Aguardando pagamento', 'Pagamento confirmado', 'Em prepara├º├úo', 'Enviado', 'Em tr├ónsito', 'Entregue', 'Cancelado', 'Reembolsado', 'Pagamento em revis├úo']).optional(),
  customerId: z.string().optional(),
  dateFrom: z.date().optional(),
  dateTo: z.date().optional(),
  channel: z.enum(['WHATSAPP', 'WEB']).optional(),
});

export type { OrderHistoryFiltersSchema };

export function validateOrderHistoryFilters(
  data: unknown
): z.infer<typeof OrderHistoryFiltersSchema> {
  const result = OrderHistoryFiltersSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      JSON.stringify(Object.values(result.error.format()).flat())
    );
  }
  return result.data;
}
