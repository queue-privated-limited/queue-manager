/**
 * Which location a desk result belongs to (QM-153). A desk action (Call next, a walk-in, a status
 * change, Close day, Reopen) or the access check (QM-67, QM-149) starts at one location; if the
 * operator picks another before it lands, its error, banner or reload must not show on the new one.
 *
 * The operator's own picks are counted apart from the selection moving by itself (the first load,
 * or the reload replacing a lost location), so the access check can still say why the desk moved.
 */
import type { AccessLostOutcome } from "./accessLost";

export type DeskTicket = { readonly locationId: string; readonly pick: number };

export function createDeskSelection() {
  let selected: string | null = null;
  let picks = 0;
  return {
    /** The operator chose a location. Choosing the one already selected changes nothing. */
    pick(id: string | null): void {
      if (id === selected) return;
      picks += 1;
      selected = id;
    },
    /** The selection moved without the operator choosing it. */
    follow(id: string | null): void {
      selected = id;
    },
    /** Called when an action or check starts at `locationId`. */
    start(locationId: string): DeskTicket {
      return { locationId, pick: picks };
    },
    /** The result may show: the operator picked nothing since, and its location is still selected. */
    isCurrent(ticket: DeskTicket): boolean {
      return ticket.pick === picks && ticket.locationId === selected;
    },
    /** The operator picked nothing since, though the selection may have moved by itself. */
    notPickedSince(ticket: DeskTicket): boolean {
      return ticket.pick === picks;
    },
    /** The location selected now, including a pick whose render hasn't happened yet. */
    selectedId(): string | null {
      return selected;
    },
    /** Whether `locationId` is the one selected now. */
    isSelected(locationId: string): boolean {
      return locationId === selected;
    },
    /**
     * The access check an action's refusal may run (QM-149), run only while the action's result may
     * still show. Once stale, nothing is reloaded and no line is put up; its answer is "retry".
     */
    checkWhileCurrent(
      ticket: DeskTicket,
      check: (() => AccessLostOutcome | Promise<AccessLostOutcome>) | undefined,
    ): (() => AccessLostOutcome | Promise<AccessLostOutcome>) | undefined {
      return check && (() => (ticket.pick === picks && ticket.locationId === selected ? check() : "retry"));
    },
  };
}

export type DeskSelection = ReturnType<typeof createDeskSelection>;
