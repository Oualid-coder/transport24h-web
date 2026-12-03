import type { Booking } from "@/lib/types"

// Espace chauffeur — GET /driver/bookings/mine paginé (A257) et coordonnées du client
// masquées par l'API 7 jours après la fin de la course (A904).
// L'API renvoie toujours un tableau, ordre scheduled_at décroissant puis id ; la page suivante
// part de la dernière course reçue (before_scheduled_at + before_id). Une page plus courte que
// la taille demandée est la dernière.

export const DRIVER_BOOKINGS_PAGE_SIZE = 50

export type DriverBookingsCursor = { scheduledAt: string; id: string }

export const DRIVER_CONTACT_HIDDEN_LABEL =
  "Adresses et téléphone du client masqués (course terminée ou annulée depuis plus de 7 jours)"

// Course encore assignée (jamais terminée) dont l'heure prévue est dépassée depuis 8 jours :
// l'API masque aussi ses coordonnées (24 h « en cours » + 7 jours).
export const DRIVER_MISSION_CONTACT_HIDDEN_LABEL =
  "Adresses et téléphone du client masqués (heure prévue dépassée depuis plus de 8 jours) : contactez l'administration"

export function driverBookingsPath(cursor?: DriverBookingsCursor | null): string {
  const params = new URLSearchParams({ limit: String(DRIVER_BOOKINGS_PAGE_SIZE) })
  if (cursor) {
    params.set("before_scheduled_at", cursor.scheduledAt)
    params.set("before_id", cursor.id)
  }
  return `/driver/bookings/mine?${params.toString()}`
}

// Curseur de la page suivante, ou undefined s'il n'y en a pas. Une API antérieure ignore la
// pagination et renvoie tout : plus de DRIVER_BOOKINGS_PAGE_SIZE courses, ou une page déjà
// entièrement reçue, veut dire qu'il n'y a rien de plus à demander.
export function nextDriverBookingsCursor(
  lastPage: Booking[],
  allPages: Booking[][],
): DriverBookingsCursor | undefined {
  if (lastPage.length !== DRIVER_BOOKINGS_PAGE_SIZE) return undefined
  if (allPages.length > 1) {
    const before = new Set(allPages.slice(0, -1).flat().map((b) => b.id))
    if (lastPage.every((b) => before.has(b.id))) return undefined
  }
  const last = lastPage[lastPage.length - 1]
  return { scheduledAt: last.scheduled_at, id: last.id }
}

// Pages mises bout à bout, chaque course une seule fois (première occurrence gardée).
export function mergeDriverBookingPages(pages: Booking[][] | undefined): Booking[] {
  const seen = new Set<string>()
  const out: Booking[] = []
  for (const page of pages ?? []) {
    for (const b of page) {
      if (seen.has(b.id)) continue
      seen.add(b.id)
      out.push(b)
    }
  }
  return out
}

// Coordonnées du client masquées par l'API (ou absentes) : rien à afficher.
export function driverContactHidden(b: Booking): boolean {
  return b.client_contact_hidden === true
}
