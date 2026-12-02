// Adresse de facturation d'une course, vue et modifiée par l'admin
// (PUT /admin/bookings/{id}/billing-address). Mêmes règles qu'à la réservation (billingAddressError,
// lib/booking-draft.ts) ; effacement possible. Seule la course change : une facture ou un avoir déjà
// émis n'est jamais modifié, la nouvelle adresse vaut pour les documents émis ensuite.
import { ApiError } from "@/lib/api"
import { billingAddressError } from "@/lib/booking-draft"
import { errorMessage } from "@/lib/error-message"
import type { BookingWithClient } from "@/lib/types"

export const BILLING_DOCUMENTS_NOTICE =
  "Les factures et avoirs déjà émis ne sont jamais modifiés : ils gardent l'adresse en vigueur à leur " +
  "émission. La nouvelle adresse vaut pour les documents émis ensuite (facture de la course si elle " +
  "n'est pas encore émise, avoirs de remboursement ou d'annulation, facture et avoir d'une correction ou d'un " +
  "ajustement de prix). Un avoir émis ensuite portera donc la nouvelle adresse, alors que la facture " +
  "d'origine qu'il corrige garde l'ancienne."
export const BILLING_CLEAR_NOTICE =
  "Sans adresse de facturation, les prochains documents portent l'adresse d'enlèvement, libellée comme telle."
export const BILLING_EMPTY_MESSAGE =
  "Saisissez une adresse, ou utilisez « Effacer l'adresse » pour la retirer."
export const BILLING_NOT_AVAILABLE_MESSAGE =
  "Modification de l'adresse de facturation pas encore disponible : réessayez après la mise à jour du serveur."

// Ligne affichée sur la carte de la course
export function billingAddressLabel(b: Pick<BookingWithClient, "billing_address">): {
  text: string
  missing: boolean
} {
  const addr = b.billing_address?.trim()
  return addr
    ? { text: addr, missing: false }
    : { text: "aucune (documents à l'adresse d'enlèvement)", missing: true }
}

// Erreur de saisie avant envoi (enregistrement) ; l'effacement passe par clearBillingAddressBody.
export function adminBillingAddressError(value: string): string | null {
  if (!value.trim()) return BILLING_EMPTY_MESSAGE
  return billingAddressError(value)
}

// Corps de la requête : la valeur telle que l'API la validera (blancs retirés, NFC) ; null = effacement.
export function billingAddressBody(value: string | null): { billing_address: string | null } {
  const sent = value?.trim().normalize("NFC") ?? ""
  return { billing_address: sent || null }
}

// Réponse du PUT : la course (même forme que la liste admin). Si l'API a écrit sans pouvoir relire la
// course, elle répond { updated: true } : rien à mettre dans le cache, la liste est relue.
export function updatedBooking(res: unknown): BookingWithClient | null {
  if (typeof res !== "object" || res === null) return null
  const r = res as { id?: unknown; status?: unknown }
  // Garde ci-dessus : objet de l'API avec un id et un statut, forme de bookingWithClientResponse.
  return typeof r.id === "string" && typeof r.status === "string" ? (res as BookingWithClient) : null
}

// Échec : 404/405 sans « réservation introuvable » = route absente (API antérieure) ; sinon message
// de l'API (422 de validation, 409 course anonymisée…) ou repli.
export function billingAddressFailure(err: unknown): string {
  if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
    return /introuvable/i.test(err.message) ? "Réservation introuvable." : BILLING_NOT_AVAILABLE_MESSAGE
  }
  return errorMessage(err, "L'adresse de facturation n'a pas pu être enregistrée. Réessayez.")
}
