/**
 * Holds an answer until `deadline` (epoch milliseconds), so a quick answer can't be told apart from
 * a slow one by its timing (QM-214: the phone check's 1.5 s floor, ADR-008 decision 3). Call it
 * only after every transaction has committed: nothing may be locked while it waits.
 */
export async function holdResponseUntil(deadline: number): Promise<void> {
  const wait = deadline - Date.now();
  if (wait <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, wait));
}
