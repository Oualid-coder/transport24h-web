import { isChargeInProgress } from "@/lib/booking-status"
import { formatCents, parseFrenchPrice } from "@/lib/price-adjustment"
import type { BookingWithClient } from "@/lib/types"

// Remboursement admin d'une course payée (POST /admin/bookings/{id}/refund, montant en centimes).
// Le plafond est le montant réellement encaissé moins les remboursements déjà faits (refundable_cents de
// l'API, même règle que ReserveRefund), jamais le prix TTC affiché : le prix a pu changer après le paiement.

type RefundFields = Pick<
  BookingWithClient,
  "price_ttc" | "charged_amount_cents" | "total_refunded_cents" | "refundable_cents"
>

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0

// Plafond en centimes. Champ absent (API antérieure) : prix TTC, comme avant. Champ présent mais hors
// contrat (null, négatif, décimal) : 0, on ne propose rien plutôt que de deviner un montant.
export function refundCapCents(b: Pick<RefundFields, "price_ttc" | "refundable_cents">): number {
  if (b.refundable_cents === undefined) return Math.round(b.price_ttc * 100)
  return isCents(b.refundable_cents) ? b.refundable_cents : 0
}

// Bouton « Rembourser » : course payée, hors validation et débit en cours, et encore un montant remboursable.
export function canRefund(
  b: Pick<BookingWithClient, "payment_status" | "status" | "price_ttc" | "refundable_cents">,
): boolean {
  return (
    b.payment_status === "paid" &&
    b.status !== "pending_review" &&
    !isChargeInProgress(b.status) &&
    refundCapCents(b) > 0
  )
}

export interface RefundSummary {
  charged: string
  refunded: string
  refundable: string
}

// Montants réels à afficher sur la carte quand l'encaissé diffère du prix TTC affiché ou qu'un remboursement
// a déjà eu lieu ; null sinon (course non payée, B2B, API antérieure, rien de particulier).
export function refundSummary(b: RefundFields): RefundSummary | null {
  const charged = b.charged_amount_cents
  if (!isCents(charged) || b.refundable_cents === undefined) return null
  const refunded = isCents(b.total_refunded_cents) ? b.total_refunded_cents : 0
  if (charged === Math.round(b.price_ttc * 100) && refunded === 0) return null
  return {
    charged: formatCents(charged),
    refunded: formatCents(refunded),
    refundable: formatCents(refundCapCents(b)),
  }
}

// Valeur initiale du champ montant : « 21.60 » (format d'un <input type="number">).
export function refundInputValue(cents: number): string {
  return (cents / 100).toFixed(2)
}

// Saisie → centimes entiers ; null si invalide, nulle ou à plus de deux décimales.
export function parseRefundCents(input: string): number | null {
  const euros = parseFrenchPrice(input)
  return euros === null ? null : Math.round(euros * 100)
}

// Premier problème de saisie, null si le remboursement peut être envoyé.
export function refundFormError(input: string, reason: string, capCents: number): string | null {
  const cents = parseRefundCents(input)
  if (cents === null) return "Montant invalide."
  if (cents > capCents) return `Le montant ne peut pas dépasser ${formatCents(capCents)}.`
  if (!reason.trim()) return "Le motif est requis."
  return null
}

// Liste admin en cache après un remboursement réussi : déduit le montant envoyé de la course concernée,
// sans attendre le rechargement (qui peut échouer). Champs absents (API antérieure) : inchangée.
export function applyRefundToList<T extends { bookings: BookingWithClient[] }>(
  data: T | undefined,
  bookingId: string,
  cents: number,
): T | undefined {
  if (!data) return data
  return {
    ...data,
    bookings: data.bookings.map((b) =>
      b.id !== bookingId || b.refundable_cents === undefined
        ? b
        : {
            ...b,
            total_refunded_cents: (b.total_refunded_cents ?? 0) + cents,
            refundable_cents: Math.max(0, (isCents(b.refundable_cents) ? b.refundable_cents : 0) - cents),
          },
    ),
  }
}
