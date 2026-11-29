import { test } from "node:test"
import assert from "node:assert/strict"
import { applyRefundToList, canRefund, parseRefundCents, refundCapCents, refundFormError, refundInputValue } from "../lib/refund"
import type { BookingWithClient } from "../lib/types"

// Aller-retour valeur initiale → saisie → centimes : le montant proposé est exactement celui envoyé.
test("remboursement : valeur initiale relue au centime près (1 c à 5 000 €)", () => {
  for (let c = 1; c <= 500_000; c++) {
    const back = parseRefundCents(refundInputValue(c))
    if (back !== c) assert.fail(`${c} c → « ${refundInputValue(c)} » → ${back}`)
  }
})

// Le plafond accepte exactement le remboursable, refuse un centime de plus.
test("remboursement : plafond exact au centime", () => {
  for (const cap of [1, 29, 1160, 1999, 2160, 50_000]) {
    assert.equal(refundFormError(refundInputValue(cap), "Motif", cap), null)
    assert.match(refundFormError(refundInputValue(cap + 1), "Motif", cap) ?? "", /ne peut pas dépasser/)
  }
})

// Ancienne API : prix TTC flottant arrondi au centime (19,99 € → 1999, 0,1 + 0,2 → 30).
test("remboursement : ancienne API, prix TTC flottant arrondi au centime", () => {
  assert.equal(refundCapCents({ price_ttc: 16.66 * 1.2 }), 1999)
  assert.equal(refundCapCents({ price_ttc: 21.6 }), 2160)
})

// Course B des faits : annulée, payée, 12,00 € encaissés, rien remboursé → bouton et plafond 12,00 €.
test("remboursement : course annulée payée (course B) remboursable à hauteur de l'encaissé", () => {
  const b = { payment_status: "paid" as const, status: "cancelled" as const, price_ttc: 12, refundable_cents: 1200 }
  assert.equal(canRefund(b), true)
  assert.equal(refundCapCents(b), 1200)
})

// Correctif proposé (état périmé) : la liste en cache reflète le remboursement avant tout rechargement.
test("remboursement : liste en cache mise à jour après un remboursement partiel", () => {
  const b = (id: string, o: Partial<BookingWithClient>) => ({ id, ...o }) as BookingWithClient
  const data = { bookings: [b("a", { total_refunded_cents: 0, refundable_cents: 2160 }), b("x", { refundable_cents: 500 }), b("old", {})] }
  const out = applyRefundToList(data, "a", 1000)!
  assert.equal(out.bookings[0].refundable_cents, 1160)
  assert.equal(out.bookings[0].total_refunded_cents, 1000)
  assert.equal(out.bookings[1].refundable_cents, 500)
  assert.deepEqual(applyRefundToList(data, "old", 100)!.bookings[2], data.bookings[2])
  assert.equal(applyRefundToList(undefined, "a", 1), undefined)
  assert.equal(applyRefundToList(data, "a", 5000)!.bookings[0].refundable_cents, 0)
})
