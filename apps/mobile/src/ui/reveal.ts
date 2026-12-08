/**
 * Where to scroll so a block that just appeared is fully visible (QM-97), or null when it already
 * is. Positions are in the scroll content's coordinates. A block taller than the view is shown
 * from its top. `margin` keeps a little space between the block and the edge of the view.
 */
export function revealScrollY(
  target: { top: number; height: number },
  view: { scrollY: number; viewportHeight: number },
  margin: number,
): number | null {
  const visibleTop = view.scrollY;
  const visibleBottom = view.scrollY + view.viewportHeight;
  const bottom = target.top + target.height;
  if (target.top >= visibleTop && bottom <= visibleBottom) return null;
  if (target.top < visibleTop || target.height + 2 * margin > view.viewportHeight) {
    return Math.max(0, target.top - margin);
  }
  return bottom + margin - view.viewportHeight;
}
