// Page /booking/confirmation : ce qui s'affiche dépend de l'état RÉEL de la course lu depuis l'API
// (audit A804). « Confirmée » n'est jamais affiché pour une course non payée, refusée, annulée,
// introuvable ou dont l'état n'a pas pu être lu.
import { ApiError } from "@/lib/api"
import { errorMessage } from "@/lib/error-message"

export type ConfirmationKind =
  | "confirmed"
  | "done"
  | "pending_review"
  | "awaiting_payment"
  | "processing"
  | "payment_failed"
  | "cancelled"
  | "unknown"

export type ConfirmationTone = "success" | "info" | "warning" | "error"

export interface ConfirmationView {
  kind: ConfirmationKind
  tone: ConfirmationTone
  title: string
  message: string
  // Lien vers la page de paiement (course à payer ou paiement refusé, jamais pour une entreprise)
  canPay: boolean
  // Le montant TTC affiché a bien été payé (particulier)
  paid: boolean
}

// Statut de l'API → cas d'affichage. Un statut que cette version du site ne connaît pas (ex. un
// futur « paiement en cours de vérification ») donne « unknown » : message neutre, pas une erreur.
export function confirmationKind(status: string): ConfirmationKind {
  switch (status) {
    case "confirmed":
    case "assigned":
      return "confirmed"
    case "done":
      return "done"
    case "pending_review":
      return "pending_review"
    case "awaiting_payment":
      return "awaiting_payment"
    case "payment_processing":
      return "processing"
    case "payment_failed":
      return "payment_failed"
    case "cancelled":
      return "cancelled"
    default:
      return "unknown"
  }
}

// Une course d'entreprise est confirmée sans paiement en ligne ; celle d'un particulier ne l'est
// qu'après le débit.
export function confirmationView(status: string, isB2b: boolean): ConfirmationView {
  const kind = confirmationKind(status)
  switch (kind) {
    case "confirmed":
      return {
        kind, tone: "success", canPay: false, paid: !isB2b,
        title: "Réservation confirmée",
        message: isB2b
          ? "Votre course est enregistrée et confirmée. Aucun paiement en ligne n'a été effectué."
          : "Votre paiement a bien été reçu et votre réservation est confirmée.",
      }
    case "done":
      return {
        kind, tone: "success", canPay: false, paid: !isB2b,
        title: "Course terminée",
        message: "Cette course a été effectuée.",
      }
    case "pending_review":
      return {
        kind, tone: "info", canPay: false, paid: !isB2b,
        title: isB2b ? "Réservation en attente de validation" : "Paiement reçu, réservation en attente de validation",
        message: isB2b
          ? "Notre équipe vérifie votre demande avant de la confirmer."
          : "Votre paiement a bien été reçu. Notre équipe vérifie votre demande avant de la confirmer.",
      }
    case "awaiting_payment":
      return {
        kind, tone: "warning", canPay: !isB2b, paid: false,
        title: "Réservation en attente de paiement",
        message: "Cette réservation n'est pas encore payée : elle ne sera confirmée qu'après le paiement.",
      }
    case "processing":
      return {
        kind, tone: "info", canPay: false, paid: false,
        title: "Paiement en cours de traitement",
        message:
          "Ne relancez pas le paiement. Actualisez cette page dans quelques instants, ou suivez l'état de la réservation dans votre espace client.",
      }
    case "payment_failed":
      return {
        kind, tone: "error", canPay: !isB2b, paid: false,
        title: "Paiement échoué",
        message: "Le paiement a été refusé : votre réservation n'est pas confirmée.",
      }
    case "cancelled":
      return {
        kind, tone: "error", canPay: false, paid: false,
        title: "Réservation annulée",
        message: "Cette réservation a été annulée. Le détail figure dans votre espace client.",
      }
    default:
      return {
        kind, tone: "info", canPay: false, paid: false,
        title: "Réservation en cours de traitement",
        message:
          "L'état de votre réservation est en cours de mise à jour. Ne relancez pas le paiement : son état à jour s'affiche dans votre espace client.",
      }
  }
}

export const CONFIRMATION_NOT_FOUND_TITLE = "Réservation introuvable"
export const CONFIRMATION_NOT_FOUND_MESSAGE =
  "Cette réservation n'existe pas, ou elle n'est pas rattachée à votre compte."
export const CONFIRMATION_UNAVAILABLE_TITLE = "État de la réservation indisponible"

// Échec de lecture de la course. 400 (identifiant illisible), 403 et 404 → introuvable, sans
// nouvel essai. Autre erreur (réseau, 5xx, 429, 503) : état inconnu, « Réessayer ».
export function confirmationLoadFailure(err: unknown): { notFound: boolean; title: string; message: string } {
  if (err instanceof ApiError && (err.status === 400 || err.status === 403 || err.status === 404)) {
    return { notFound: true, title: CONFIRMATION_NOT_FOUND_TITLE, message: CONFIRMATION_NOT_FOUND_MESSAGE }
  }
  return {
    notFound: false,
    title: CONFIRMATION_UNAVAILABLE_TITLE,
    message: errorMessage(
      err,
      "L'état de votre réservation n'a pas pu être chargé. Ne relancez pas le paiement : réessayez, ou retrouvez-la dans votre espace client.",
    ),
  }
}

// Statuts d'une course de particulier dont le paiement est encaissé (événement de conversion).
export function isPaidStatus(status: string): boolean {
  return status === "pending_review" || status === "confirmed" || status === "assigned" || status === "done"
}

// Statuts où la page de paiement a un sens : à payer, paiement refusé (nouvel essai), débit en cours.
// Tout autre statut (course payée, annulée, inconnue) : la page renvoie vers la confirmation, qui
// affiche l'état réel — aucun second débit n'est proposé.
export function isPayableStatus(status: string): boolean {
  return status === "awaiting_payment" || status === "payment_failed" || status === "payment_processing"
}

export function paymentPageRedirect(booking: { id: string; status: string }): string | null {
  return isPayableStatus(booking.status) ? null : `/booking/confirmation?id=${booking.id}`
}
