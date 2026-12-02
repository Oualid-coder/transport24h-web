// Hausse de prix après paiement en deux temps (proposition puis accord du client) : corps envoyés,
// saisie de l'accord, messages des refus de l'API, trace de l'historique. Lancer : npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError, createPriceAdjustment, recordPriceIncreaseAgreement, withdrawPriceIncrease } from "../lib/api"
import {
  STATUS_LABEL,
  UNCERTAIN_AGREEMENT_MESSAGE,
  adjustmentFailure,
  adjustmentFormError,
  adjustmentOutcome,
  agreementFailure,
  agreementFormError,
  agreementSummary,
  buildAdjustmentBody,
  buildAgreementBody,
  isAwaitingAgreement,
  proposalSummary,
  resumeQuestion,
  toDateTimeLocal,
  withdrawFormError,
  withdrawnSummary,
} from "../lib/price-adjustment"

const nb = (s: string) => s.replace(/(\d) (?=\d)/g, "$1 ").replace(/ €/g, " €")

async function withFetch<T>(responses: Array<() => Response>, run: () => Promise<T>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const next = responses.shift()
    if (!next) throw new Error("appel inattendu")
    return next()
  }) as typeof fetch
  try {
    return { calls, result: await run() }
  } finally {
    globalThis.fetch = original
  }
}

const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

test("hausse : corps de proposition (jamais client_agreed), baisse inchangée", () => {
  assert.deepEqual(buildAdjustmentBody(150, " Étage ", "id-1", true), {
    new_price_ht: 150,
    reason: "Étage",
    propose_increase: true,
    request_id: "id-1",
  })
  assert.deepEqual(buildAdjustmentBody(80, "Moins", "id-2", false), {
    new_price_ht: 80,
    reason: "Moins",
    client_agreed: true,
    request_id: "id-2",
  })
})

test("formulaire : la case « accord » n'est exigée que hors hausse", () => {
  const base = { priceInput: "150", reason: "Étage", clientAgreed: false, currentPriceHT: 120 }
  assert.equal(adjustmentFormError({ ...base, increase: true }), null)
  assert.match(adjustmentFormError({ ...base, increase: false }) ?? "", /accord/)
  assert.match(adjustmentFormError({ ...base, increase: null }) ?? "", /accord/)
})

test("statut awaiting_client : libellé, issue, boutons ; reprise d'une ligne pending = débit", () => {
  assert.equal(adjustmentOutcome("awaiting_client"), "awaiting")
  assert.equal(STATUS_LABEL.awaiting_client, "En attente de l'accord du client")
  assert.equal(isAwaitingAgreement({ status: "awaiting_client" }), true)
  assert.equal(isAwaitingAgreement({ status: "pending" }), false)
  assert.equal(resumeQuestion({ delta_cents: 3000 }), nb("Débiter 30,00 € sur la carte du client ?"))
  assert.equal(resumeQuestion({ delta_cents: -3000 }), nb("Rembourser 30,00 € au client ?"))
})

test("saisie de l'accord : date ≤ maintenant et ≥ proposition (à la minute), canal, commentaire ≤ 500", () => {
  const now = new Date("2026-12-02T10:00:30")
  const a = { created_at: new Date("2026-12-02T09:15:40").toISOString() }
  const ok = { agreedAt: "2026-12-02T09:30", channel: "phone" as const, comment: "Appel du client" }
  assert.equal(agreementFormError(a, ok, now), null)
  assert.equal(agreementFormError(a, { ...ok, agreedAt: "2026-12-02T09:15" }, now), null) // même minute
  assert.match(agreementFormError(a, { ...ok, agreedAt: "2026-12-02T09:14" }, now) ?? "", /précéder/)
  assert.match(agreementFormError(a, { ...ok, agreedAt: "2026-12-02T10:01" }, now) ?? "", /futur/)
  assert.match(agreementFormError(a, { ...ok, agreedAt: "" }, now) ?? "", /date/)
  assert.match(agreementFormError(a, { ...ok, channel: null }, now) ?? "", /téléphone ou e-mail/)
  assert.match(agreementFormError(a, { ...ok, comment: "  " }, now) ?? "", /commentaire est requis/i)
  assert.match(agreementFormError(a, { ...ok, comment: "é".repeat(501) }, now) ?? "", /500/)
  assert.equal(agreementFormError(a, { ...ok, comment: "🚚".repeat(500) }, now), null)
  // Accord antérieur à l'envoi réel de l'e-mail (à la minute) : refusé ; même minute : accepté.
  const sent = { ...a, proposal_mail_sent_at: new Date("2026-12-02T09:40:20").toISOString() }
  assert.match(agreementFormError(sent, ok, now) ?? "", /précéder l.envoi de l.e-mail/)
  assert.equal(agreementFormError(sent, { ...ok, agreedAt: "2026-12-02T09:40" }, now), null)
})

test("corps de l'accord : date RFC 3339 (UTC), commentaire nettoyé", () => {
  const local = toDateTimeLocal(new Date(2026, 11, 2, 9, 30))
  assert.equal(local, "2026-12-02T09:30")
  const body = buildAgreementBody({ agreedAt: local, channel: "email", comment: "  Réponse au mail  " })
  assert.equal(body.agreed_at, new Date(2026, 11, 2, 9, 30).toISOString())
  assert.equal(body.channel, "email")
  assert.equal(body.comment, "Réponse au mail")
})

test("refus de l'accord : messages de l'API ; incertain → même accord renvoyé", () => {
  const mail = agreementFailure(
    new ApiError(409, "L'e-mail de proposition n'est pas encore parti chez le client : réessayez dans quelques minutes. Rien n'a été débité."),
  )
  assert.equal(mail.kind, "definitive")
  assert.match(mail.message, /pas encore parti/)
  assert.equal(agreementFailure(new ApiError(402, "Débit refusé : carte expirée. Aucun document émis, prix inchangé.")).kind, "definitive")
  assert.equal(agreementFailure(new ApiError(422, "La date de l'accord ne peut pas être dans le futur.")).message,
    "La date de l'accord ne peut pas être dans le futur.")
  assert.deepEqual(agreementFailure(new ApiError(503, "Résultat du débit incertain")), {
    kind: "uncertain",
    message: UNCERTAIN_AGREEMENT_MESSAGE,
  })
  assert.equal(agreementFailure(new TypeError("Failed to fetch")).kind, "uncertain")
})

test("proposition : 503 « proposition annulée » = refus définitif (rien débité), nouvelle demande possible", () => {
  const f = adjustmentFailure(
    new ApiError(503, "L'e-mail d'information au client n'a pas pu partir : proposition annulée, rien n'a été débité. Réessayez dans quelques minutes."),
    false,
  )
  assert.equal(f.kind, "definitive")
  assert.match(f.message, /proposition annulée/)
  // Ancien parcours refusé par l'API (422) : message clair, définitif.
  const old = adjustmentFailure(new ApiError(422, "Une hausse demande désormais l'accord enregistré du client : proposez d'abord la hausse."), false)
  assert.equal(old.kind, "definitive")
  assert.match(old.message, /proposez d'abord la hausse/)
})

test("abandon : motif requis", () => {
  assert.match(withdrawFormError("  ") ?? "", /requis/)
  assert.equal(withdrawFormError("Refus du client"), null)
})

test("trace de l'historique : proposition, e-mail, accord, abandon", () => {
  const sent = "2026-12-02T08:31:00Z"
  assert.equal(
    proposalSummary({ delta_cents: 3000, status: "awaiting_client", proposal_mail_state: "sent", proposal_mail_sent_at: sent, client_notified_at: sent, client_agreed_at: null }),
    nb("Proposé au client : complément de 30,00 €") + " · e-mail envoyé au client le 02/12/2026 09:31",
  )
  assert.match(
    proposalSummary({ delta_cents: 3000, status: "awaiting_client", proposal_mail_state: "pending", proposal_mail_sent_at: null, client_notified_at: sent, client_agreed_at: null }) ?? "",
    /pas encore parti/,
  )
  assert.match(
    proposalSummary({ delta_cents: 3000, status: "awaiting_client", proposal_mail_state: "failed", proposal_mail_sent_at: null, client_notified_at: null, client_agreed_at: null }) ?? "",
    /NON envoyé/,
  )
  // Hausse d'avant 061 ou baisse : pas de ligne de proposition.
  assert.equal(proposalSummary({ delta_cents: 3000, status: "succeeded", client_notified_at: null }), null)
  assert.equal(proposalSummary({ delta_cents: -3000, status: "succeeded", client_notified_at: null }), null)
  assert.equal(
    agreementSummary({
      client_agreed_at: "2026-12-02T09:30:00Z",
      client_agreement_channel: "phone",
      client_agreement_comment: "Appel du client",
      client_agreement_recorded_at: "2026-12-02T09:45:00Z",
      client_agreement_recorded_by_name: "Oualid Admin",
    }),
    "Accord du client le 02/12/2026 10:30 (téléphone) · enregistré par Oualid Admin le 02/12/2026 10:45 · Commentaire : Appel du client",
  )
  assert.equal(agreementSummary({ client_agreed_at: null }), null)
  assert.equal(
    withdrawnSummary({ withdrawn_at: "2026-12-02T09:30:00Z", withdrawn_by_name: "Oualid Admin" }),
    "Proposition abandonnée le 02/12/2026 10:30 par Oualid Admin : rien n'a été débité.",
  )
})

test("API : proposition, accord et abandon envoient les bons corps aux bonnes routes", async () => {
  const adj = { adjustment: { id: "a1", status: "awaiting_client" } }
  const { calls } = await withFetch([json(200, adj), json(200, adj), json(200, adj)], async () => {
    await createPriceAdjustment("b1", buildAdjustmentBody(150, "Étage", "r1", true))
    await recordPriceIncreaseAgreement("b1", "a1", { agreed_at: "2026-12-02T09:30:00.000Z", channel: "phone", comment: "ok" })
    await withdrawPriceIncrease("b1", "a1", { reason: "Refus" })
  })
  assert.match(calls[0].url, /\/admin\/bookings\/b1\/price-adjustments$/)
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { new_price_ht: 150, reason: "Étage", propose_increase: true, request_id: "r1" })
  assert.match(calls[1].url, /\/admin\/bookings\/b1\/price-adjustments\/a1\/agreement$/)
  assert.equal(calls[1].init.method, "POST")
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { agreed_at: "2026-12-02T09:30:00.000Z", channel: "phone", comment: "ok" })
  assert.match(calls[2].url, /\/admin\/bookings\/b1\/price-adjustments\/a1\/withdraw$/)
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), { reason: "Refus" })
})
