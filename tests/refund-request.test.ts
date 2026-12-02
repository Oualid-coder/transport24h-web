import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import {
  REFUND_ABANDON_CONFIRM_LABEL,
  REFUND_CHARGE_IN_PROGRESS_MESSAGE,
  REFUND_CHARGE_IN_PROGRESS_RETRY_MESSAGE,
  REFUND_JUST_DONE_MESSAGE,
  REFUND_PENDING_MESSAGE,
  REFUND_PI_MISSING_MESSAGE,
  REFUND_REQUEST_CONFLICT_MESSAGE,
  REFUND_REQUEST_IN_PROGRESS_MESSAGE,
  REFUND_STRIPE_ERROR_MESSAGE,
  REFUND_UNCERTAIN_MESSAGE,
  REFUND_UNDER_REVIEW_MESSAGE,
  forgetRefundRequest,
  keepRefundRequest,
  keptRefundRequest,
  refundBody,
  refundFailure,
  refundSuccessMessage,
  requestToKeep,
} from "../lib/refund"

// Textes exacts des 409 de POST /admin/bookings/{id}/refund (api : internal/handler/refund_errors.go).
const API_409 = {
  pending:
    "remboursement créé chez Stripe mais pas encore abouti : il est en cours de vérification, ne pas le refaire. L'avoir sera émis quand Stripe le confirmera ; une alerte suivra s'il échoue.",
  stateChanged: "opération concurrente, réessaie",
  charge: "débit en cours sur cette course : remboursement impossible pour le moment",
  inProgress:
    "cette demande de remboursement est déjà en cours de traitement : attendre sa réponse, ne pas la renvoyer",
  conflict:
    "cette demande de remboursement a déjà été utilisée pour un autre remboursement (autre course, autre montant ou résultat partiel) : vérifier la course avant toute nouvelle demande",
  piMissing:
    "course payée dont le paiement Stripe n'est pas rattaché (PaymentIntent introuvable) : rien n'a été remboursé ni annulé, à vérifier dans Stripe",
  uncertain:
    "un remboursement de cette course est en cours de vérification dans Stripe : aucun autre remboursement possible tant que son issue n'est pas connue (voir « Avoirs à émettre »)",
}

test("409 : chaque refus de l'API a son message et son traitement", () => {
  const want: [string, string, string, boolean][] = [
    // Parti chez Stripe : gardé même au premier envoi (réouverture en lecture seule, sans envoi)
    [API_409.pending, "stopped", REFUND_PENDING_MESSAGE, true],
    [API_409.stateChanged, "uncertain", REFUND_JUST_DONE_MESSAGE, true],
    [API_409.charge, "stopped", REFUND_CHARGE_IN_PROGRESS_MESSAGE, false],
    [API_409.inProgress, "uncertain", REFUND_REQUEST_IN_PROGRESS_MESSAGE, true],
    [API_409.conflict, "stopped", REFUND_REQUEST_CONFLICT_MESSAGE, false],
    [API_409.piMissing, "stopped", REFUND_PI_MISSING_MESSAGE, false],
    [API_409.uncertain, "stopped", REFUND_UNDER_REVIEW_MESSAGE, false],
  ]
  for (const [api, kind, message, keep] of want) {
    const f = refundFailure(new ApiError(409, api))
    assert.equal(f.kind, kind, api)
    assert.equal(f.message, message, api)
    assert.equal(f.keepRequest, keep, api)
    assert.equal(f.refundableChanged, false)
  }
})

test("409 : accents, casse, majuscule initiale et espaces sans effet", () => {
  assert.equal(refundFailure(new ApiError(409, "Remboursement cree chez STRIPE mais  pas encore abouti")).message, REFUND_PENDING_MESSAGE)
  assert.equal(refundFailure(new ApiError(409, "Débit en cours sur cette course")).kind, "stopped")
})

test("409 inconnu : arrêt, message de l'API, aucun nouvel envoi", () => {
  const f = refundFailure(new ApiError(409, "nouveau refus de l'API"))
  assert.equal(f.kind, "stopped")
  assert.equal(f.message, "Nouveau refus de l'API")
})

test("aucun message d'arrêt ne pousse à refaire le remboursement", () => {
  for (const m of [REFUND_PENDING_MESSAGE, REFUND_UNDER_REVIEW_MESSAGE, REFUND_REQUEST_CONFLICT_MESSAGE]) {
    assert.doesNotMatch(m, /réessa/i)
  }
  assert.match(REFUND_PENDING_MESSAGE, /ne le refaites pas/)
  assert.match(REFUND_UNDER_REVIEW_MESSAGE, /Ne refaites pas/)
})

test("réponse incertaine (réseau, délai, 5xx, 429, 401) : même demande gardée et figée", () => {
  for (const err of [
    new TypeError("Failed to fetch"),
    new DOMException("signal timed out", "TimeoutError"),
    new ApiError(502, "Bad Gateway"),
    new ApiError(503, "Service momentanément indisponible, réessayez."),
    new ApiError(504, "Gateway Timeout"),
    new ApiError(401, "Non autorisé"),
  ]) {
    const f = refundFailure(err)
    assert.equal(f.kind, "uncertain", String(err))
    assert.equal(f.keepRequest, true)
    assert.equal(f.message, REFUND_UNCERTAIN_MESSAGE)
  }
  const stripe = refundFailure(new ApiError(500, "erreur lors du remboursement Stripe"))
  assert.deepEqual([stripe.kind, stripe.keepRequest, stripe.message], ["uncertain", true, REFUND_STRIPE_ERROR_MESSAGE])
  const limited = refundFailure(new ApiError(429, "Too Many Requests", 30))
  assert.equal(limited.kind, "uncertain")
  assert.match(limited.message, /30 s/)
  assert.match(limited.message, /même demande/)
})

test("refus définitif au premier envoi : formulaire, clé abandonnée", () => {
  for (const err of [new ApiError(400, "amount_cents doit être positif"), new ApiError(422, "booking non payé ou sans PaymentIntent"), new ApiError(404, "Not Found")]) {
    const f = refundFailure(err)
    assert.equal(f.kind, "definitive")
    assert.equal(f.keepRequest, false)
  }
})

test("après un envoi incertain : un refus qui ne prouve rien garde la demande (et le dit)", () => {
  for (const api of [API_409.piMissing, API_409.uncertain, API_409.pending]) {
    const f = refundFailure(new ApiError(409, api), true)
    assert.equal(f.kind, "stopped", api)
    assert.equal(f.keepRequest, true, api)
    assert.match(f.message, /prochaine ouverture/)
  }
  // Débit en cours sur une relance : l'API teste le débit avant la clé, rien n'est dit de l'envoi précédent.
  const charge = refundFailure(new ApiError(409, API_409.charge), true)
  assert.deepEqual([charge.kind, charge.keepRequest, charge.message], ["stopped", true, REFUND_CHARGE_IN_PROGRESS_RETRY_MESSAGE])
  assert.doesNotMatch(charge.message, /n'a pas été fait/)
  const definitive = refundFailure(new ApiError(422, "aucun montant encaissé sur cette course"), true)
  assert.equal(definitive.keepRequest, true)
  // Clé déjà utilisée pour autre chose, ou plafond dépassé après vérification de la clé : abandonnée.
  assert.equal(refundFailure(new ApiError(409, API_409.conflict), true).keepRequest, false)
  assert.equal(
    refundFailure(new ApiError(422, "Montant supérieur au remboursable de cette course (encaissé moins déjà remboursé) : rien n'a été remboursé."), true).keepRequest,
    false,
  )
})

test("demande gardée par course : reprise identique, oubliée sur demande", () => {
  const req = { requestId: "0b9c5a1e-3a6f-4d1e-9a39-2b8f0f6f7f10", cents: 5000, reason: "Geste commercial" }
  assert.equal(keptRefundRequest("course-1"), null)
  keepRefundRequest("course-1", req)
  assert.deepEqual(keptRefundRequest("course-1"), req)
  assert.equal(keptRefundRequest("course-2"), null)
  forgetRefundRequest("course-1")
  assert.equal(keptRefundRequest("course-1"), null)
})

test("corps envoyé : request_id, montant en centimes et motif de la demande", () => {
  assert.deepEqual(refundBody({ requestId: "id-1", cents: 2160, reason: "Retard" }), {
    amount_cents: 2160,
    reason: "Retard",
    request_id: "id-1",
  })
})

test("demande gardée : arrêtée (message, sans envoi) ou relançable", () => {
  const req = { requestId: "id-2", cents: 1000, reason: "Motif" }
  const pending = refundFailure(new ApiError(409, API_409.pending))
  assert.deepEqual(requestToKeep(req, pending), { ...req, stopped: REFUND_PENDING_MESSAGE })
  assert.deepEqual(requestToKeep({ ...req, stopped: "ancien" }, refundFailure(new TypeError("x"))), req)
})

test("succès : relance sans affirmer un nouvel e-mail ; premier envoi inchangé", () => {
  const first = refundSuccessMessage(5000, false)
  assert.match(first, /50,00\s€/)
  assert.match(first, /Le client reçoit un e-mail/)
  const replay = refundSuccessMessage(5000, true)
  assert.doesNotMatch(replay, /Le client reçoit/)
  assert.match(replay, /qu'une fois/)
})

test("abandon : confirmation explicite de la vérification dans Stripe", () => {
  assert.match(REFUND_ABANDON_CONFIRM_LABEL, /vérifié dans Stripe/)
  assert.match(REFUND_ABANDON_CONFIRM_LABEL, /aucun remboursement n'est parti/)
})
