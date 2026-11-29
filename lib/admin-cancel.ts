import { ApiError } from "@/lib/api"
import { errorMessage } from "@/lib/error-message"
import { formatCents } from "@/lib/price-adjustment"
import { canRefund, refundCapCents } from "@/lib/refund"
import type { BookingToRefundRow, BookingWithClient, StripeReconciliationRow } from "@/lib/types"

// Annulation admin d'une course payée (POST /admin/bookings/{id}/cancel-paid) : l'annulation ne rembourse
// pas, la course devient « à rembourser » (to_refund) jusqu'au remboursement, qui reste une action séparée
// (RefundModal, POST /admin/bookings/{id}/refund). Rien n'est remboursé automatiquement côté web.

export const CANCEL_REASON_MAX = 500

export type CancelChoice = "now" | "later"

// Bouton d'annulation : course payée non B2B, confirmée ou assignée. to_refund absent = API antérieure
// sans la route cancel-paid : bouton masqué.
export function canCancelPaid(
  b: Pick<BookingWithClient, "payment_status" | "status" | "is_b2b" | "to_refund">,
): boolean {
  return (
    typeof b.to_refund === "boolean" &&
    b.payment_status === "paid" &&
    !b.is_b2b &&
    (b.status === "confirmed" || b.status === "assigned")
  )
}

// Badge et filtre « À rembourser » : seulement si l'API le dit (absent avec une API antérieure).
export function isToRefund(b: Pick<BookingWithClient, "to_refund">): boolean {
  return b.to_refund === true
}

export const CANCEL_PAID_WARNING =
  "Le remboursement du client est une action séparée. Le client reçoit un e-mail d'annulation (le remboursement lui sera confirmé par un e-mail séparé) et le chauffeur affecté est prévenu."

export const REFUND_LATER_NOTICE =
  "Si le remboursement échoue ou est abandonné, la course reste annulée et marquée « À rembourser »."

export const REFUND_AFTER_CANCEL_NOTICE =
  "Course annulée. Si le remboursement échoue ou si vous fermez cette fenêtre sans rembourser, la course reste annulée et marquée « À rembourser »."

// Longueur en caractères (et non en unités UTF-16) du motif nettoyé, comme l'API.
export function cancelReasonLength(reason: string): number {
  return [...reason.trim()].length
}

export function cancelReasonError(reason: string): string | null {
  return cancelReasonLength(reason) > CANCEL_REASON_MAX
    ? `Le motif ne doit pas dépasser ${CANCEL_REASON_MAX} caractères.`
    : null
}

// 404 traduit ici ; 409 non payée : la route citée par l'API devient le bouton du web ; autres 409/422 :
// phrase française de l'API ; sinon repli prudent (l'annulation a pu passer : la liste est relue).
export function cancelPaidErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) {
    return "Course introuvable : la liste a été actualisée."
  }
  if (err instanceof ApiError && err.status === 409 && err.message.includes("/admin/bookings")) {
    return "Course non payée : utilisez « Annuler la réservation » des courses en attente de paiement."
  }
  return errorMessage(
    err,
    "L'annulation n'a pas pu être confirmée : la liste a été actualisée, vérifiez la course avant de réessayer.",
  )
}

export type CancelOutcome =
  | { kind: "refund"; maxCents: number }
  | { kind: "message"; message: string }

// Suite d'une annulation réussie, sur la course relue renvoyée par l'API.
export function afterCancel(
  updated: Pick<BookingWithClient, "payment_status" | "status" | "price_ttc" | "refundable_cents">,
  choice: CancelChoice,
): CancelOutcome {
  if (choice === "now" && canRefund(updated)) return { kind: "refund", maxCents: refundCapCents(updated) }
  if (choice === "now") {
    return {
      kind: "message",
      message:
        "Course annulée et marquée « À rembourser », mais aucun montant remboursable n'est connu : vérifiez dans « Rapprochement Stripe » avant de rembourser.",
    }
  }
  return {
    kind: "message",
    message:
      "Course annulée sans remboursement : elle est marquée « À rembourser ». Remboursez-la depuis sa carte (onglet « À rembourser ») ou depuis « Rapprochement Stripe ».",
  }
}

// ── Rapprochement Stripe : courses annulées à rembourser ─────────────────────

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0

export interface ToRefundRowView {
  charged: string
  refunded: string
  refundable: string
  // Raison de ne pas proposer « Rembourser » (doute ou montant inconnu), null sinon.
  doubt: string | null
  // Montant proposé par « Rembourser », null si l'action n'est pas proposée.
  refundCents: number | null
}

// Montants réels de la ligne ; « Rembourser » proposé seulement sans aucun doute : pas de refund_in_doubt,
// remboursable connu et positif, et aucun remboursement Stripe sans avoir listé pour la même course.
export function toRefundRowView(
  row: BookingToRefundRow,
  refunds: Pick<StripeReconciliationRow, "booking_id">[],
): ToRefundRowView {
  const refundable = isCents(row.refundable_cents) ? row.refundable_cents : null
  let doubt: string | null = null
  if (row.refund_in_doubt) {
    doubt =
      "Doute sur le reste dû (remboursement non réussi, avoir en échec, ajustement ou paiement en attente, ou encaissé inconnu) : vérifiez dans Stripe avant tout remboursement."
  } else if (refunds.some((r) => r.booking_id === row.booking_id)) {
    doubt =
      "Un remboursement Stripe sans avoir est listé pour cette course : traitez-le d'abord, puis actualisez."
  } else if (refundable === null || refundable === 0) {
    doubt = "Montant remboursable inconnu : vérifiez dans Stripe avant tout remboursement."
  }
  return {
    charged: isCents(row.charged_amount_cents) ? formatCents(row.charged_amount_cents) : "Inconnu",
    refunded: isCents(row.total_refunded_cents) ? formatCents(row.total_refunded_cents) : "Inconnu",
    refundable: refundable === null ? "Inconnu" : formatCents(refundable),
    doubt,
    refundCents: doubt === null ? refundable : null,
  }
}
