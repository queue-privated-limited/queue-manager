/** Validation issue shape shared by Zod (path + message). */
export interface Issue {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

/**
 * Maps validation issues to one message per field (the first), so each error renders next to
 * its field (QM-53). Issues without a field path go under `_form`.
 */
export function fieldErrors(issues: ReadonlyArray<Issue>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : "_form";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}
