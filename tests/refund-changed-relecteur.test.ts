import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import { isRefundableChangedError, refundFailure } from "../lib/refund"

// Espaces insécables (fines ou non) et retours à la ligne éventuels d'un relais : toujours reconnu.
test("remboursable changé : espaces insécables et retour à la ligne", () => {
  assert.equal(isRefundableChangedError(new ApiError(422, "Montant supérieur au remboursable de cette course")), true)
  assert.equal(isRefundableChangedError(new ApiError(422, "Montant supérieur\nau remboursable")), true)
})

// Corps illisible : ApiError porte le statusText ; jamais pris pour un « remboursable changé ».
test("remboursable changé : 422 sans corps JSON → formulaire gardé", () => {
  const f = refundFailure(new ApiError(422, "Unprocessable Entity"))
  assert.equal(f.refundableChanged, false)
})

// Texte composé (accents décomposés NFD) : reconnu comme le texte NFC.
test("remboursable changé : accents décomposés", () => {
  assert.equal(isRefundableChangedError(new ApiError(422, "Montant supérieur au remboursable")), true)
})
