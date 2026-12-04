/** Online and walk-in shares (0 to 1) for the Insights mix bar (QM-54); both 0 when empty. */
export function entryMix(onlineCount: number, walkInCount: number): { online: number; walkIn: number } {
  const total = onlineCount + walkInCount;
  if (total <= 0) return { online: 0, walkIn: 0 };
  return { online: onlineCount / total, walkIn: walkInCount / total };
}
