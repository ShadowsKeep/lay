import { Role } from '@/models/types';
import type { User } from '@/models/types';

export const TAX_RATE = 0.15;

export function invoiceTotal(amounts: number[], user: User): number {
  const subtotal = amounts.reduce((sum, n) => sum + n, 0);
  const discount = user.role === Role.Admin ? 0.1 : 0;
  return subtotal * (1 + TAX_RATE) * (1 - discount);
}
