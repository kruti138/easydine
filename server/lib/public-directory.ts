import { z } from 'zod';

export const directoryQuery = z.object({
  q: z.string().trim().max(100).default(''),
  type: z.string().trim().max(40).default(''),
  cuisine: z.string().trim().max(60).default(''),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export const suggestionQuery = z.object({
  q: z.string().trim().min(2).max(100),
});

// Treat SQL LIKE metacharacters as literal characters in user searches.
export function containsPattern(value: string): string {
  return '%' + value.replace(/[\\%_]/g, '\\$&') + '%';
}
