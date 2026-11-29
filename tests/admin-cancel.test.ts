// Annulation admin d'une course payée et courses « à rembourser » (sujet 56). Lancer : npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError, cancelPaidBooking, getAdminBookings } from "../lib/api"
import {
  CANCEL_PAID_WARNING,
  REFUND_AFTER_CANCEL_NOTICE,
  REFUND_LATER_NOTICE,
  afterCancel,
  canCancelPaid,
  cancelPaidErrorMessage,
  cancelReasonError,
  cancelReasonLength,
  isToRefund,
  toRefundRowView,
} from "../lib/admin-cancel"
import type { BookingToRefundRow, BookingWithClient } from "../lib/types"

const nb = (s: string | null) => (s ?? "").replace(/[\u00a0\u202f]/g, " ")

async function withFetch<T>(response: () => Response, run: () => Promise<T>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return response()
  }) as typeof fetch
  try {
    return { calls, result: await run() }
  } finally {
    globalThis.fetch = original
  }
}

type C = Pick<BookingWithClient, "payment_status" | "status" | "is_b2b" | "to_refund">
const payee: C = { payment_status: "paid", status: "assigned", is_b2b: false, to_refund: false }
const c = (o: Partial<C>): C => ({ ...payee, ...o })

test("annulation : bouton sur une course payée non B2B, confirmée ou assignée", () => {
  assert.equal(canCancelPaid(payee), true)
  assert.equal(canCancelPaid(c({ status: "confirmed" })), true)
  for (const status of ["pending_review", "payment_processing", "awaiting_payment", "done", "cancelled", "payment_failed"] as const) {
    assert.equal(canCancelPaid(c({ status })), false, status)
  }
  assert.equal(canCancelPaid(c({ is_b2b: true })), false)
  assert.equal(canCancelPaid(c({ payment_status: "pending" })), false)
  assert.equal(canCancelPaid(c({ payment_status: "refunded" })), false)
})

test("annulation : API antérieure (to_refund absent) → pas de bouton, pas de badge", () => {
  const ancienne: C = { payment_status: "paid", status: "assigned", is_b2b: false }
  assert.equal(canCancelPaid(ancienne), false)
  assert.equal(isToRefund(ancienne), false)
  assert.equal(isToRefund({ to_refund: false }), false)
  assert.equal(isToRefund({ to_refund: true }), true)
})

test("annulation : textes — ne rembourse pas, reste « À rembourser » en cas d'échec ou d'abandon", () => {
  assert.match(CANCEL_PAID_WARNING, /remboursement du client est une action séparée.*chauffeur affecté est prévenu/)
  assert.match(REFUND_LATER_NOTICE, /échoue ou est abandonné.*reste annulée et marquée « À rembourser »/)
  assert.match(REFUND_AFTER_CANCEL_NOTICE, /reste annulée et marquée « À rembourser »/)
})

test("annulation : motif ≤ 500 caractères, compté en caractères après nettoyage", () => {
  assert.equal(cancelReasonError(""), null)
  assert.equal(cancelReasonError("a".repeat(500)), null)
  assert.equal(cancelReasonError(`  ${"a".repeat(500)}  `), null)
  assert.equal(cancelReasonError("a".repeat(501)), "Le motif ne doit pas dépasser 500 caractères.")
  // 500 emojis = 1000 unités UTF-16 : accepté comme par l'API (runes)
  assert.equal(cancelReasonLength("😀".repeat(500)), 500)
  assert.equal(cancelReasonError("😀".repeat(500)), null)
})

test("annulation : POST cancel-paid avec le motif nettoyé, renvoie la course relue", async () => {
  const relue = { id: "b1", status: "cancelled", to_refund: true }
  const { calls, result } = await withFetch(() => Response.json(relue), () => cancelPaidBooking("b1", "Plus de chauffeur"))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "/api/proxy/admin/bookings/b1/cancel-paid")
  assert.equal(calls[0].init.method, "POST")
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { reason: "Plus de chauffeur" })
  assert.deepEqual(result, relue)
})

test("liste : to_refund=true seulement si demandé, combinable avec status et date", async () => {
  const body = { bookings: [], total: 0, page: 1, limit: 20 }
  let r = await withFetch(() => Response.json(body), () => getAdminBookings(undefined, undefined, 1, 20, true))
  assert.equal(r.calls[0].url, "/api/proxy/admin/bookings?to_refund=true&page=1&limit=20")
  r = await withFetch(() => Response.json(body), () => getAdminBookings("cancelled", "today", 2, 20, true))
  assert.equal(r.calls[0].url, "/api/proxy/admin/bookings?status=cancelled&date=today&to_refund=true&page=2&limit=20")
  r = await withFetch(() => Response.json(body), () => getAdminBookings())
  assert.equal(r.calls[0].url, "/api/proxy/admin/bookings?page=1&limit=20")
})

test("annulation : erreurs — 409 de l'API, non payée reformulée, 404 traduit, réseau prudent", () => {
  assert.equal(
    cancelPaidErrorMessage(new ApiError(409, "Cette course est déjà annulée.")),
    "Cette course est déjà annulée.",
  )
  assert.equal(
    cancelPaidErrorMessage(new ApiError(409, "Course en attente de validation : utilise « Refuser », qui rembourse le client.")),
    "Course en attente de validation : utilise « Refuser », qui rembourse le client.",
  )
  assert.equal(
    cancelPaidErrorMessage(
      new ApiError(409, "Course non payée : utilise l'annulation des courses en attente de paiement (POST /admin/bookings/{id}/cancel)."),
    ),
    "Course non payée : utilisez « Annuler la réservation » des courses en attente de paiement.",
  )
  assert.equal(cancelPaidErrorMessage(new ApiError(404, "réservation introuvable")), "Course introuvable : la liste a été actualisée.")
  assert.equal(
    cancelPaidErrorMessage(new ApiError(422, "le motif ne doit pas dépasser 500 caractères")),
    "Le motif ne doit pas dépasser 500 caractères",
  )
  assert.match(cancelPaidErrorMessage(new ApiError(500, "erreur lors de l'annulation")), /n'a pas pu être confirmée.*vérifiez la course/)
  assert.match(cancelPaidErrorMessage(new TypeError("Failed to fetch")), /n'a pas pu être confirmée/)
  assert.match(cancelPaidErrorMessage(new ApiError(429, "x", 12)), /12 s/)
})

type R = Pick<BookingWithClient, "payment_status" | "status" | "price_ttc" | "refundable_cents">
// Course B des faits, relue après annulation : 12,00 € encaissés, rien remboursé
const courseB: R = { payment_status: "paid", status: "cancelled", price_ttc: 12, refundable_cents: 1200 }

test("après annulation : « maintenant » ouvre le remboursement au remboursable de la course relue", () => {
  assert.deepEqual(afterCancel(courseB, "now"), { kind: "refund", maxCents: 1200 })
  // Course A : prix affiché 6,00 € mais 21,60 € encaissés → le remboursable, pas le prix
  assert.deepEqual(afterCancel({ ...courseB, price_ttc: 6, refundable_cents: 2160 }, "now"), { kind: "refund", maxCents: 2160 })
})

test("après annulation : « plus tard » ou rien de remboursable connu → message, aucun remboursement", () => {
  const later = afterCancel(courseB, "later")
  assert.equal(later.kind, "message")
  assert.match(later.kind === "message" ? later.message : "", /sans remboursement.*« À rembourser »/)
  const none = afterCancel({ ...courseB, refundable_cents: 0 }, "now")
  assert.equal(none.kind, "message")
  assert.match(none.kind === "message" ? none.message : "", /aucun montant remboursable n'est connu/)
})

const ligneB: BookingToRefundRow = {
  booking_id: "f6982726-0000-0000-0000-000000000000",
  reference: "T24H-2026-0006",
  charged_amount_cents: 1200,
  total_refunded_cents: 0,
  refundable_cents: 1200,
  cancelled_at: "2026-10-28T16:38:00Z",
  refund_in_doubt: false,
}

test("rapprochement : montants réels et « Rembourser » proposé sans doute", () => {
  const v = toRefundRowView(ligneB, [])
  assert.equal(nb(v.charged), "12,00 €")
  assert.equal(nb(v.refunded), "0,00 €")
  assert.equal(nb(v.refundable), "12,00 €")
  assert.equal(v.doubt, null)
  assert.equal(v.refundCents, 1200)
})

test("rapprochement : doute signalé, aucune action proposée", () => {
  const doute = toRefundRowView({ ...ligneB, refund_in_doubt: true }, [])
  assert.match(nb(doute.doubt), /Doute sur le reste dû/)
  assert.equal(doute.refundCents, null)
  // Montants affichés quand même (réels)
  assert.equal(nb(doute.refundable), "12,00 €")

  const inconnu = toRefundRowView({ ...ligneB, charged_amount_cents: null, refundable_cents: null, refund_in_doubt: true }, [])
  assert.equal(inconnu.charged, "Inconnu")
  assert.equal(inconnu.refundable, "Inconnu")
  assert.equal(inconnu.refundCents, null)

  // Contrat inattendu : encaissé inconnu sans doute signalé → doute quand même
  const sansDoute = toRefundRowView({ ...ligneB, charged_amount_cents: null, refundable_cents: null }, [])
  assert.match(nb(sansDoute.doubt), /Montant remboursable inconnu/)
  assert.equal(sansDoute.refundCents, null)

  // Remboursement Stripe sans avoir listé pour la même course : à traiter d'abord
  const stripe = toRefundRowView(ligneB, [{ booking_id: "autre" }, { booking_id: ligneB.booking_id }])
  assert.match(nb(stripe.doubt), /remboursement Stripe sans avoir est listé/)
  assert.equal(stripe.refundCents, null)
  assert.equal(toRefundRowView(ligneB, [{ booking_id: null }]).refundCents, 1200)
})

test("focus à la fermeture : bouton d'origine s'il est encore là, sinon onglet actif, sinon défaut", async () => {
  const { focusReturnTarget } = await import("../lib/focus-return")
  const el = (isConnected: boolean) => ({ isConnected, focus: () => {} })
  const opener = el(true)
  const tabEl = el(true)
  assert.equal(focusReturnTarget(opener, () => tabEl), opener)
  assert.equal(focusReturnTarget(el(false), () => tabEl), tabEl)
  assert.equal(focusReturnTarget(null, () => tabEl), tabEl)
  assert.equal(focusReturnTarget(el(false), () => null), true)
})
