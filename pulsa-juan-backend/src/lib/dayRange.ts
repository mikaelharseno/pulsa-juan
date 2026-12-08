import { z } from 'zod';

/** Zod schema for a YYYY-MM-DD day sent as a from/to filter. */
export const dayParam = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus YYYY-MM-DD')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'Tanggal tidak valid')
  .optional();

/** Prisma createdAt bounds for YYYY-MM-DD days counted in Asia/Jakarta (UTC+7), with ``to`` inclusive. */
export function dayRange(from?: string, to?: string) {
  const wib = (d: string) => new Date(`${d}T00:00:00+07:00`);
  const gte = from ? wib(from) : undefined;
  const lt = to ? new Date(wib(to).getTime() + 24 * 3600 * 1000) : undefined;
  return { gte, lt };
}
