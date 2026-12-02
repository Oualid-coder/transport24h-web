import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import { REFUNDABLE_CHANGED_MESSAGE, isRefundableChangedError, refundFailure } from "../lib/refund"

// Texte exact de l'API (msgAdminRefundExceedsRefundable, internal/handler/admin_bookings.go)
const API_422 = "Montant supérieur au remboursable de cette course (encaissé moins déjà remboursé) : rien n'a été remboursé."
// API antérieure : message générique de refundErrorResponse
const API_422_ANCIEN = "remboursement supérieur au net encaissé"

test("remboursable changé : 422 au texte de l'API reconnu (actuel et antérieur)", () => {
  assert.equal(isRefundableChangedError(new ApiError(422, API_422)), true)
  assert.equal(isRefundableChangedError(new ApiError(422, API_422_ANCIEN)), true)
})

test("remboursable changé : casse, accents et espaces sans effet", () => {
  assert.equal(isRefundableChangedError(new ApiError(422, "MONTANT SUPERIEUR AU REMBOURSABLE de cette course")), true)
  assert.equal(isRefundableChangedError(new ApiError(422, "montant  supérieur au remboursable")), true)
  assert.equal(isRefundableChangedError(new ApiError(422, "Remboursement supérieur au net encaissé.")), true)
})

test("remboursable changé : même texte avec un autre statut → non", () => {
  for (const status of [400, 409, 500, 503]) {
    assert.equal(isRefundableChangedError(new ApiError(status, API_422)), false, String(status))
  }
})

test("remboursable changé : autre 422 → non", () => {
  assert.equal(isRefundableChangedError(new ApiError(422, "aucun montant encaissé sur cette course")), false)
  assert.equal(isRefundableChangedError(new ApiError(422, "booking non payé ou sans PaymentIntent")), false)
  assert.equal(isRefundableChangedError(new ApiError(422, "")), false)
})

test("remboursable changé : jamais déduit du texte d'une erreur qui n'est pas une ApiError", () => {
  assert.equal(isRefundableChangedError(new Error(`422 ${API_422}`)), false)
  assert.equal(isRefundableChangedError(API_422), false)
  assert.equal(isRefundableChangedError({ status: 422, message: API_422 }), false)
  assert.equal(isRefundableChangedError(null), false)
  assert.equal(isRefundableChangedError(undefined), false)
})

test("échec du remboursement : 422 remboursable changé → message dédié, envoi bloqué", () => {
  const f = refundFailure(new ApiError(422, API_422))
  assert.deepEqual(f, {
    kind: "refundableChanged",
    message: REFUNDABLE_CHANGED_MESSAGE,
    refundableChanged: true,
    keepRequest: false,
  })
  assert.match(f.message, /montant remboursable de cette course a changé/)
  assert.match(f.message, /déjà été remboursée/)
  assert.match(f.message, /Vérifiez/)
  assert.doesNotMatch(f.message, /\d/) // aucun montant (l'ancien plafond est faux)
})

// Lot 17 (A105) : les 409, 500 et erreurs réseau ont leur propre traitement (tests/refund-request.test.ts) ;
// seuls les refus prouvant que rien n'est parti gardent le formulaire.
test("échec du remboursement : autres erreurs → errorMessage, formulaire gardé", () => {
  assert.deepEqual(refundFailure(new ApiError(422, "aucun montant encaissé sur cette course")), {
    kind: "definitive",
    message: "Aucun montant encaissé sur cette course",
    refundableChanged: false,
    keepRequest: false,
  })
  assert.equal(refundFailure(new ApiError(500, "erreur lors du remboursement Stripe")).refundableChanged, false)
  assert.equal(refundFailure(new TypeError("Failed to fetch")).refundableChanged, false)
  assert.equal(refundFailure(new ApiError(503, "indisponible")).refundableChanged, false)
})
