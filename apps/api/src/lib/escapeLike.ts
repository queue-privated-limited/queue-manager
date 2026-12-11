/**
 * LIKE treats % and _ as wildcards, and Prisma's `contains`, `startsWith` and `endsWith` pass the
 * value into a LIKE pattern without escaping them. Escape a value first when its characters must
 * match themselves (PostgreSQL's default LIKE escape character is the backslash).
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
