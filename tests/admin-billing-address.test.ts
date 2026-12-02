import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import {
  BILLING_DOCUMENTS_NOTICE,
  BILLING_EMPTY_MESSAGE,
  BILLING_NOT_AVAILABLE_MESSAGE,
  adminBillingAddressError,
  billingAddressBody,
  billingAddressFailure,
  billingAddressLabel,
  updatedBooking,
} from "../lib/admin-billing-address"
import { BILLING_ADDRESS_CHARSET_MESSAGE, BILLING_ADDRESS_INVALID_MESSAGE } from "../lib/booking-draft"

test("carte : adresse affichée, ou repli explicite sur l'adresse d'enlèvement", () => {
  assert.deepEqual(billingAddressLabel({ billing_address: "Dupont SARL, 12 rue de la Paix" }), {
    text: "Dupont SARL, 12 rue de la Paix",
    missing: false,
  })
  for (const b of [{}, { billing_address: "" }, { billing_address: "   " }]) {
    assert.equal(billingAddressLabel(b).missing, true)
    assert.match(billingAddressLabel(b).text, /adresse d'enlèvement/)
  }
})

test("saisie : mêmes règles qu'à la réservation, vide refusé à l'enregistrement", () => {
  assert.equal(adminBillingAddressError("12 rue de la Paix, Paris"), null)
  assert.equal(adminBillingAddressError("  "), BILLING_EMPTY_MESSAGE)
  assert.equal(adminBillingAddressError("1 rX"), BILLING_ADDRESS_INVALID_MESSAGE)
  assert.equal(adminBillingAddressError("a".repeat(151)), BILLING_ADDRESS_INVALID_MESSAGE)
  assert.equal(adminBillingAddressError("12 rue\n75002 Paris"), BILLING_ADDRESS_INVALID_MESSAGE)
  assert.equal(adminBillingAddressError("ul. Piotrkowska 1, Łódź"), BILLING_ADDRESS_CHARSET_MESSAGE)
  // Accents décomposés : 150 caractères après NFC acceptés
  assert.equal(adminBillingAddressError("e\u0301".repeat(150)), null)
})

test("corps : valeur nettoyée (blancs, NFC) ; null ou vide → effacement", () => {
  assert.deepEqual(billingAddressBody("  rue de l'E\u0301glise 1  "), { billing_address: "rue de l'Église 1" })
  assert.deepEqual(billingAddressBody(null), { billing_address: null })
  assert.deepEqual(billingAddressBody("   "), { billing_address: null })
})

test("réponse : la course si l'API la renvoie, sinon rien à mettre en cache", () => {
  assert.equal(updatedBooking({ updated: true }), null)
  assert.equal(updatedBooking(null), null)
  const b = { id: "b1", status: "confirmed" }
  assert.equal(updatedBooking(b), b)
})

test("erreurs : message de l'API (422, 409), route absente, repli", () => {
  assert.equal(
    billingAddressFailure(new ApiError(422, "adresse de facturation invalide : 5 à 150 caractères, sur une seule ligne")),
    "Adresse de facturation invalide : 5 à 150 caractères, sur une seule ligne",
  )
  assert.match(
    billingAddressFailure(new ApiError(409, "course anonymisée (durée de conservation dépassée) : adresse de facturation non modifiable")),
    /^Course anonymisée/,
  )
  assert.equal(billingAddressFailure(new ApiError(404, "réservation introuvable")), "Réservation introuvable.")
  assert.equal(billingAddressFailure(new ApiError(404, "Not Found")), BILLING_NOT_AVAILABLE_MESSAGE)
  assert.equal(billingAddressFailure(new ApiError(405, "Method Not Allowed")), BILLING_NOT_AVAILABLE_MESSAGE)
  assert.match(billingAddressFailure(new TypeError("Failed to fetch")), /n'a pas pu être enregistrée/)
})

test("l'interface dit que les documents émis ne changent pas", () => {
  assert.match(BILLING_DOCUMENTS_NOTICE, /déjà émis ne sont jamais modifiés/)
  assert.match(BILLING_DOCUMENTS_NOTICE, /documents émis ensuite/)
  assert.match(BILLING_DOCUMENTS_NOTICE, /avoir émis ensuite portera donc la nouvelle adresse/)
  assert.match(BILLING_DOCUMENTS_NOTICE, /facture\s+d'origine qu'il corrige garde l'ancienne/)
})
