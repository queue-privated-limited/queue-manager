/**
 * Accessibility labels for the visitor's ticket controls (QM-77). A visitor can hold tickets at
 * several clinics, so every control on a ticket card names its clinic and token, and the join
 * alerts switch names the clinic it applies to. Each label starts with the control's visible text
 * (WCAG 2.5.3 Label in Name), so voice control still finds it by what it shows.
 */

interface TicketRef {
  locationName?: string | null;
  tokenNumber: number;
}

/** " at Apollo Andheri, token 12", or ", token 12" when the ticket has no clinic name. */
function ticketPlace({ locationName, tokenNumber }: TicketRef): string {
  const name = locationName?.trim();
  return name ? ` at ${name}, token ${tokenNumber}` : `, token ${tokenNumber}`;
}

/** The ticket's "Leave queue" button, and the confirmation's "Leave queue" button. */
export function leaveQueueLabel(ticket: TicketRef): string {
  return `Leave queue${ticketPlace(ticket)}`;
}

/** The confirmation's "Stay in the queue" button. */
export function stayInQueueLabel(ticket: TicketRef): string {
  return `Stay in the queue${ticketPlace(ticket)}`;
}

/**
 * The "Text me when my turn is near" switch. It applies to the next queue the visitor joins, so it
 * names that clinic when it is the only one that can be joined (`moreToLoad` false), and says so
 * plainly when there is a choice.
 */
export function joinAlertsLabel(joinableNames: readonly string[], moreToLoad: boolean): string {
  const only = joinableNames.length === 1 && !moreToLoad ? joinableNames[0]?.trim() : undefined;
  const scope = only ? `at ${only}` : "for the next clinic I join";
  return `Text me when my turn is near, ${scope}, by SMS and WhatsApp`;
}
