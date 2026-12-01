import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import { logoutAndClearDraft, saveDraft, loadDraft, type BookingDraft, type DraftStorage } from "../lib/booking-draft"
import {
  QuoteAlreadyBookedError,
  bookingNextUrl,
  buildBookingBody,
  ensureSavedQuote,
  forgetSavedQuote,
  isQuoteExpiredError,
  quoteRenewedMessage,
} from "../lib/booking-flow"
import { isPayableStatus, paymentPageRedirect } from "../lib/booking-confirmation"
import { sessionRedirectTarget } from "../proxy"
import type { CreateQuoteBody, SavedQuote } from "../lib/types"

const DRAFT: BookingDraft = {
  truck: "12m3",
  handlers: 1,
  pickupLat: 48.8698,
  pickupLng: 2.3311,
  pickup: "12 Rue de la Paix 75002 Paris",
  deliveryLat: 45.7676,
  deliveryLng: 4.8345,
  delivery: "5 Avenue Victor Hugo 69002 Lyon",
  phone: "0612345678",
  comment: "3e étage, digicode 12A",
}
const Q1 = "6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b"
const Q2 = "7a1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5c"
const quote = (id: string, status = "active", expires = new Date(Date.now() + 3600e3).toISOString()): SavedQuote => ({
  id, pickup_address: DRAFT.pickup, delivery_address: DRAFT.delivery, distance_km: 40, volume_m3: 12,
  helpers_count: 1, price_ht: 100, price_ttc: 120, vat_rate: 20, status, expires_at: expires, created_at: "2026-11-30T10:00:00Z",
})

// Faux appels API + brouillon en mémoire
function deps(stored: BookingDraft | null, get: (id: string) => Promise<SavedQuote>) {
  const calls = { get: [] as string[], create: [] as CreateQuoteBody[], saved: [] as BookingDraft[] }
  return {
    calls,
    deps: {
      getQuoteById: (id: string) => { calls.get.push(id); return get(id) },
      createSavedQuote: async (body: CreateQuoteBody) => { calls.create.push(body); return quote(Q2) },
      load: () => stored,
      save: (d: BookingDraft) => void calls.saved.push(d),
    },
  }
}

test("devis enregistré : créé une fois, son identifiant gardé dans le brouillon", async () => {
  const d = deps(DRAFT, async () => { throw new Error("inattendu") })
  const q = await ensureSavedQuote(DRAFT, d.deps)
  assert.equal(q.id, Q2)
  assert.equal(d.calls.get.length, 0)
  assert.deepEqual(d.calls.create[0], {
    pickup_address: DRAFT.pickup, pickup_lat: 48.8698, pickup_lng: 2.3311,
    delivery_address: DRAFT.delivery, delivery_lat: 45.7676, delivery_lng: 4.8345,
    volume_m3: 12, helpers_count: 1, truck_type: "12m3",
  })
  assert.deepEqual(d.calls.saved, [{ ...DRAFT, quoteId: Q2 }])
})

test("devis enregistré : réutilisé au rechargement s'il est encore réservable (aucun nouveau devis)", async () => {
  const d = deps({ ...DRAFT, quoteId: Q1 }, async (id) => quote(id))
  const q = await ensureSavedQuote(DRAFT, d.deps) // l'état React n'a pas encore l'identifiant : le stockage fait foi
  assert.equal(q.id, Q1)
  assert.deepEqual(d.calls.get, [Q1])
  assert.equal(d.calls.create.length, 0)
  assert.equal(d.calls.saved.length, 0)
})

test("devis déjà transformé en course : pas de nouveau devis, donc pas de seconde course", async () => {
  const d = deps({ ...DRAFT, quoteId: Q1 }, async (id) => quote(id, "converted"))
  await assert.rejects(ensureSavedQuote(DRAFT, d.deps), QuoteAlreadyBookedError)
  assert.equal(d.calls.create.length, 0)
})

test("devis expiré, introuvable ou d'un autre compte : nouveau devis ; session perdue : erreur propagée", async () => {
  for (const get of [
    async (id: string) => quote(id, "expired"),
    async (id: string) => quote(id, "active", "2020-01-01T00:00:00Z"),
    async () => { throw new ApiError(404, "devis introuvable") },
    async () => { throw new ApiError(403, "ce devis ne vous appartient pas") },
  ]) {
    const d = deps({ ...DRAFT, quoteId: Q1 }, get)
    assert.equal((await ensureSavedQuote(DRAFT, d.deps)).id, Q2)
    assert.equal(d.calls.create.length, 1)
  }
  const d = deps({ ...DRAFT, quoteId: Q1 }, async () => { throw new ApiError(401, "Non autorisé") })
  await assert.rejects(ensureSavedQuote(DRAFT, d.deps), (e) => e instanceof ApiError && e.status === 401)
  assert.equal(d.calls.create.length, 0)
})

test("devis expiré à l'envoi (422) : reconnu, identifiant oublié, message selon le prix", () => {
  assert.equal(isQuoteExpiredError(new ApiError(422, "le devis est expiré ou inactif")), true)
  assert.equal(isQuoteExpiredError(new ApiError(422, "numéro de téléphone invalide")), false)
  assert.equal(isQuoteExpiredError(new ApiError(409, "le devis est expiré ou inactif")), false)
  assert.equal(isQuoteExpiredError(new Error("le devis est expiré")), false)
  const saved: BookingDraft[] = []
  forgetSavedQuote(DRAFT, () => ({ ...DRAFT, quoteId: Q1 }), (d) => void saved.push(d))
  assert.deepEqual(saved, [DRAFT])
  assert.equal("quoteId" in saved[0], false)
  assert.match(quoteRenewedMessage(12000, 12600), /le prix a été recalculé et a changé/)
  assert.match(quoteRenewedMessage(12000, 12000), /il a été renouvelé/)
  assert.doesNotMatch(quoteRenewedMessage(null, null), /a changé/)
})

test("POST /bookings : contact_phone dans le corps ; aucune URL du parcours ne porte de donnée saisie", () => {
  const body = buildBookingBody(DRAFT, Q1, "2026-12-05T09:00:00+01:00", "0612345678")
  assert.deepEqual(body, {
    quote_id: Q1, scheduled_at: "2026-12-05T09:00:00+01:00", client_comment: DRAFT.comment, contact_phone: "0612345678",
  })
  assert.equal(buildBookingBody({ comment: "" }, Q1, "2026-12-05T09:00:00+01:00", "+33612345678").client_comment, undefined)

  const id = "aaaaaaaa-0000-4000-8000-00000000000a"
  const urls = [
    bookingNextUrl({ id, status: "awaiting_payment" }),
    bookingNextUrl({ id, status: "confirmed" }),
    paymentPageRedirect({ id, status: "confirmed" }) ?? "",
    sessionRedirectTarget("/booking", "?phone=0612345678&pickup=12+Rue+de+la+Paix&comment=digicode"),
  ]
  assert.deepEqual(urls, [`/booking/payment?id=${id}`, `/booking/confirmation?id=${id}`, `/booking/confirmation?id=${id}`, "/booking"])
  for (const u of urls) assert.doesNotMatch(u, /0612345678|phone|Paix|pickup|comment|digicode/i)
})

test("POST /bookings : adresse de facturation dans le corps (billing_address), absente si vide", () => {
  const at = "2026-12-05T09:00:00+01:00"
  assert.deepEqual(buildBookingBody(DRAFT, Q1, at, "+32470123456", "  Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles  "), {
    quote_id: Q1, scheduled_at: at, client_comment: DRAFT.comment, contact_phone: "+32470123456",
    billing_address: "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles",
  })
  // vide ou blancs : champ absent (l'API retient l'adresse d'enlèvement)
  for (const empty of ["", "   "]) {
    const body = buildBookingBody(DRAFT, Q1, at, "0612345678", empty)
    assert.equal("billing_address" in body, false)
    assert.equal(JSON.stringify(body).includes("billing"), false)
  }
})

test("devis enregistré : une saisie faite pendant sa création (adresse de facturation) n'est pas écrasée", async () => {
  let stored: BookingDraft | null = DRAFT
  const saved: BookingDraft[] = []
  const q = await ensureSavedQuote(DRAFT, {
    getQuoteById: async () => { throw new Error("inattendu") },
    // le client modifie le champ pendant l'appel POST /quotes
    createSavedQuote: async () => { stored = { ...DRAFT, billingAddress: "1 rue X, 59000 Lille" }; return quote(Q2) },
    load: () => stored,
    save: (d) => void saved.push(d),
  })
  assert.equal(q.id, Q2)
  assert.deepEqual(saved, [{ ...DRAFT, billingAddress: "1 rue X, 59000 Lille", quoteId: Q2 }])
  // devis expiré oublié : l'adresse de facturation saisie reste dans le brouillon
  const kept: BookingDraft[] = []
  forgetSavedQuote(DRAFT, () => saved[0]!, (d) => void kept.push(d))
  assert.deepEqual(kept, [{ ...DRAFT, billingAddress: "1 rue X, 59000 Lille" }])
})

test("devis enregistré : un brouillon effacé pendant sa création (déconnexion) n'est pas recréé", async () => {
  let stored: BookingDraft | null = DRAFT
  const saved: BookingDraft[] = []
  const q = await ensureSavedQuote(DRAFT, {
    getQuoteById: async () => { throw new Error("inattendu") },
    // déconnexion pendant l'appel POST /quotes : brouillon effacé
    createSavedQuote: async () => { stored = null; return quote(Q2) },
    load: () => stored,
    save: (d) => void saved.push(d),
  })
  assert.equal(q.id, Q2)
  assert.deepEqual(saved, [])
})

test("page de paiement : une course qui n'est plus à payer renvoie vers la confirmation", () => {
  const id = "aaaaaaaa-0000-4000-8000-00000000000a"
  for (const status of ["awaiting_payment", "payment_failed", "payment_processing"]) {
    assert.equal(isPayableStatus(status), true, status)
    assert.equal(paymentPageRedirect({ id, status }), null, status)
  }
  for (const status of ["confirmed", "pending_review", "assigned", "done", "cancelled", "payment_verifying"]) {
    assert.equal(paymentPageRedirect({ id, status }), `/booking/confirmation?id=${id}`, status)
  }
})

test("déconnexion : le brouillon est effacé, même si l'appel de déconnexion échoue", async () => {
  const data = new Map<string, string>()
  const storage: DraftStorage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
  saveDraft(DRAFT, storage)
  let called = 0
  await logoutAndClearDraft(async () => { called++ }, storage)
  assert.equal(called, 1)
  assert.equal(data.size, 0)
  assert.equal(loadDraft(storage), null)

  saveDraft(DRAFT, storage)
  await assert.rejects(logoutAndClearDraft(async () => { throw new Error("réseau") }, storage))
  assert.equal(loadDraft(storage), null)
})

test("devis expiré : renouvelé une seule fois par page", async () => {
  const { canRenewQuote } = await import("../lib/booking-flow")
  const expired = new ApiError(422, "le devis est expiré ou inactif")
  assert.equal(canRenewQuote(expired, false), true)
  assert.equal(canRenewQuote(expired, true), false) // second 422 : erreur affichée, pas de boucle
  assert.equal(canRenewQuote(new ApiError(422, "numéro de téléphone invalide"), false), false)
  assert.equal(canRenewQuote(new ApiError(500, "erreur"), false), false)
})

test("renouvellement en échec : l'ancien devis gardé en cache n'est ni annoncé ni utilisable", async () => {
  const { renewedQuote, usableQuote } = await import("../lib/booking-flow")
  const old = quote(Q1)
  const fresh = quote(Q2)
  assert.equal(renewedQuote(Q1, { isSuccess: true, data: fresh }), fresh)
  // POST /quotes en 500 pendant le renouvellement : la relecture échoue et rend l'ancien devis
  assert.equal(renewedQuote(Q1, { isSuccess: false, data: old }), null)
  assert.equal(renewedQuote(Q1, { isSuccess: true, data: old }), null)
  assert.equal(renewedQuote(Q1, { isSuccess: false }), null)
  // bouton inactif et prix masqué tant qu'il n'y a pas de devis valide
  assert.equal(usableQuote({ isError: true, data: old }), undefined)
  assert.equal(usableQuote({ isError: false, data: fresh }), fresh)
  assert.equal(usableQuote({ isError: false }), undefined)
})

test("sans session sur /booking : ancien lien → reprise de session, sinon connexion ; rien de personnel", async () => {
  const { bookingSessionUrl } = await import("../lib/booking-flow")
  assert.equal(bookingSessionUrl(true), "/session?redirect=%2Fbooking")
  assert.equal(bookingSessionUrl(false), "/login?redirect=/booking")
})
