import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import {
  CONFIRMATION_NOT_FOUND_TITLE,
  confirmationKind,
  confirmationLoadFailure,
  confirmationView,
  isPaidStatus,
} from "../lib/booking-confirmation"
import { createSubmitLock } from "../lib/submit-lock"

test("confirmation : « confirmée » seulement pour une course confirmée ou affectée", () => {
  for (const status of ["confirmed", "assigned"]) {
    const v = confirmationView(status, false)
    assert.equal(v.title, "Réservation confirmée")
    assert.equal(v.tone, "success")
    assert.equal(v.paid, true)
    assert.equal(v.canPay, false)
  }
  for (const status of ["awaiting_payment", "payment_processing", "payment_failed", "cancelled", "pending_review", "payment_verifying", "", "CONFIRMED"]) {
    for (const b2b of [false, true]) {
      const v = confirmationView(status, b2b)
      assert.doesNotMatch(v.title + " " + v.message, /Réservation confirmée|(?<!pas )est confirmée/, `${status} b2b=${b2b}`)
      assert.notEqual(v.tone, "success", status)
    }
  }
})

test("confirmation : chaque état réel a son message", () => {
  assert.equal(confirmationView("awaiting_payment", false).title, "Réservation en attente de paiement")
  assert.equal(confirmationView("awaiting_payment", false).canPay, true)
  assert.equal(confirmationView("payment_failed", false).title, "Paiement échoué")
  assert.equal(confirmationView("payment_failed", false).canPay, true)
  assert.equal(confirmationView("payment_processing", false).title, "Paiement en cours de traitement")
  assert.equal(confirmationView("payment_processing", false).canPay, false)
  assert.equal(confirmationView("cancelled", false).title, "Réservation annulée")
  assert.equal(confirmationView("cancelled", false).tone, "error")
  assert.match(confirmationView("pending_review", false).title, /^Paiement reçu, réservation en attente de validation$/)
  assert.equal(confirmationView("pending_review", false).paid, true)
  assert.equal(confirmationView("done", false).title, "Course terminée")
})

test("confirmation : statut inconnu de cette version → message neutre, pas une erreur", () => {
  const v = confirmationView("payment_verifying", false)
  assert.equal(confirmationKind("payment_verifying"), "unknown")
  assert.equal(v.tone, "info")
  assert.equal(v.title, "Réservation en cours de traitement")
  assert.match(v.message, /Ne relancez pas le paiement/)
  assert.equal(v.canPay, false)
  assert.equal(v.paid, false)
})

test("confirmation : compte entreprise, aucun paiement annoncé ni proposé", () => {
  const v = confirmationView("confirmed", true)
  assert.equal(v.title, "Réservation confirmée")
  assert.equal(v.paid, false)
  assert.match(v.message, /Aucun paiement en ligne/)
  assert.equal(confirmationView("awaiting_payment", true).canPay, false)
  assert.equal(confirmationView("payment_failed", true).canPay, false)
})

test("confirmation : échec de lecture → introuvable (400, 403, 404) ou indisponible, jamais un succès", () => {
  for (const status of [400, 403, 404]) {
    const f = confirmationLoadFailure(new ApiError(status, "réservation introuvable"))
    assert.equal(f.notFound, true)
    assert.equal(f.title, CONFIRMATION_NOT_FOUND_TITLE)
    assert.match(f.message, /n'est pas rattachée à votre compte/)
  }
  const down = confirmationLoadFailure(new ApiError(500, "erreur serveur"))
  assert.equal(down.notFound, false)
  assert.match(down.message, /Ne relancez pas le paiement/)
  assert.equal(confirmationLoadFailure(new ApiError(503, "")).message, "Service momentanément indisponible, réessayez.")
  assert.equal(confirmationLoadFailure(new TypeError("fetch failed")).notFound, false)
})

test("confirmation : conversion publicitaire pour les seuls statuts payés", () => {
  for (const s of ["pending_review", "confirmed", "assigned", "done"]) assert.equal(isPaidStatus(s), true, s)
  for (const s of ["awaiting_payment", "payment_processing", "payment_failed", "cancelled", "inconnu"]) assert.equal(isPaidStatus(s), false, s)
})

test("verrou d'envoi : un seul passage tant qu'il n'est pas rendu", () => {
  const lock = createSubmitLock()
  assert.equal(lock.held, false)
  assert.equal(lock.tryAcquire(), true)
  assert.equal(lock.tryAcquire(), false) // double clic
  assert.equal(lock.tryAcquire(), false)
  assert.equal(lock.held, true)
  lock.release() // échec : nouvel essai permis
  assert.equal(lock.tryAcquire(), true)
})
