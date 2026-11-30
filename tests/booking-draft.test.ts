import { test } from "node:test"
import assert from "node:assert/strict"
import {
  DRAFT_KEY,
  clearDraft,
  contactPhone,
  draftFromLegacyQuery,
  hasLegacyDraftParams,
  isReusableQuote,
  loadDraft,
  parseDraft,
  saveDraft,
  toDraft,
  type BookingDraft,
  type DraftStorage,
} from "../lib/booking-draft"
import { isLegacyBookingLink, sessionRedirectTarget } from "../proxy"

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

function memoryStorage(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

const blockedStorage: DraftStorage = {
  getItem: () => { throw new Error("bloqué") },
  setItem: () => { throw new Error("bloqué") },
  removeItem: () => { throw new Error("bloqué") },
}

test("brouillon : écrit dans le stockage de l'onglet, relu, effacé", () => {
  const storage = memoryStorage()
  clearDraft(storage)
  assert.equal(saveDraft(DRAFT, storage), true)
  assert.deepEqual(JSON.parse(storage.data.get(DRAFT_KEY) ?? ""), DRAFT)
  assert.deepEqual(loadDraft(storage), DRAFT)
  // devis enregistré mémorisé pour le rechargement
  const withQuote = { ...DRAFT, quoteId: "6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b" }
  saveDraft(withQuote, storage)
  assert.deepEqual(loadDraft(storage), withQuote)
  clearDraft(storage)
  assert.equal(storage.data.has(DRAFT_KEY), false)
  assert.equal(loadDraft(storage), null)
})

test("brouillon : stockage bloqué ou absent → repli en mémoire, sans exception", () => {
  clearDraft(null)
  assert.equal(saveDraft(DRAFT, blockedStorage), false)
  assert.deepEqual(loadDraft(blockedStorage), DRAFT)
  clearDraft(blockedStorage)
  assert.equal(loadDraft(blockedStorage), null)
  assert.equal(saveDraft(DRAFT, null), false)
  assert.deepEqual(loadDraft(null), DRAFT)
  clearDraft(null)
})

test("brouillon : contenu du stockage invalide → refusé", () => {
  assert.equal(parseDraft(null), null)
  assert.equal(parseDraft(""), null)
  assert.equal(parseDraft("{"), null)
  assert.equal(parseDraft("null"), null)
  // l'ancienne page pouvait écrire des coordonnées NaN (null en JSON)
  assert.equal(parseDraft(JSON.stringify({ ...DRAFT, pickupLat: null })), null)
  assert.equal(toDraft({ ...DRAFT, truck: "40m3" }), null)
  assert.equal(toDraft({ ...DRAFT, handlers: 3 }), null)
  assert.equal(toDraft({ ...DRAFT, pickup: "" }), null)
  assert.equal(toDraft({ ...DRAFT, comment: "x".repeat(1001) }), null)
  assert.equal(toDraft({ ...DRAFT, quoteId: "pas-un-uuid" }), null)
  assert.deepEqual(toDraft(DRAFT), DRAFT)
})

test("ancien lien /booking?… : repris une fois, reconnu pour nettoyer l'URL", () => {
  const sp = new URLSearchParams(
    "truck=12m3&handlers=1&pickupLat=48.8698&pickupLng=2.3311&pickup=12+Rue+de+la+Paix+75002+Paris" +
      "&deliveryLat=45.7676&deliveryLng=4.8345&delivery=5+Avenue+Victor+Hugo+69002+Lyon&phone=0612345678&comment=3e+%C3%A9tage%2C+digicode+12A",
  )
  assert.equal(hasLegacyDraftParams(sp), true)
  assert.deepEqual(draftFromLegacyQuery(sp), DRAFT)
  // coordonnées absentes ("undefined" de l'ancien lien) → inutilisable
  assert.equal(draftFromLegacyQuery(new URLSearchParams("truck=12m3&pickupLat=undefined&pickup=x&delivery=y")), null)
  assert.equal(draftFromLegacyQuery(new URLSearchParams("")), null)
  assert.equal(hasLegacyDraftParams(new URLSearchParams("phone=0612345678")), true)
  assert.equal(hasLegacyDraftParams(new URLSearchParams("id=abc")), false)
})

test("proxy : la query de /booking n'est jamais recopiée dans /session?redirect=", () => {
  assert.equal(sessionRedirectTarget("/booking", "?truck=12m3&phone=0612345678&pickup=12+rue"), "/booking")
  assert.equal(sessionRedirectTarget("/booking", ""), "/booking")
  // les identifiants de course (non personnels) restent transmis
  assert.equal(sessionRedirectTarget("/booking/payment", "?id=abc"), "/booking/payment?id=abc")
  assert.equal(sessionRedirectTarget("/dashboard", ""), "/dashboard")
})

test("téléphone de contact : format de l'API (phone_fr), nettoyé", () => {
  assert.equal(contactPhone("06 12 34 56 78"), "0612345678")
  assert.equal(contactPhone("06.12.34.56.78"), "0612345678")
  assert.equal(contactPhone("+33 6 12 34 56 78"), "+33612345678")
  assert.equal(contactPhone("06-12-34-56-78"), "0612345678")
  for (const bad of ["", "   ", "0033612345678", "+336123456", "+44 20 7946 0958", "appelez-moi", "+33 (0)6 12 34 56 78", "061234567"]) {
    assert.equal(contactPhone(bad), null, bad)
  }
})

test("devis enregistré : repris seulement s'il est actif et non expiré", () => {
  const now = Date.parse("2026-12-01T10:00:00Z")
  assert.equal(isReusableQuote({ status: "active", expires_at: "2026-12-02T10:00:00Z" }, now), true)
  assert.equal(isReusableQuote({ status: "converted", expires_at: "2026-12-02T10:00:00Z" }, now), false)
  assert.equal(isReusableQuote({ status: "expired", expires_at: "2026-12-02T10:00:00Z" }, now), false)
  assert.equal(isReusableQuote({ status: "active", expires_at: "2026-12-01T09:59:00Z" }, now), false)
  // marge d'une minute
  assert.equal(isReusableQuote({ status: "active", expires_at: "2026-12-01T10:00:30Z" }, now), false)
  assert.equal(isReusableQuote({ status: "active", expires_at: "n'importe quoi" }, now), false)
})

test("proxy : un ancien lien /booking avec brouillon passe sans session (la page range le brouillon)", () => {
  assert.equal(isLegacyBookingLink("/booking", new URLSearchParams("truck=12m3&phone=0612345678")), true)
  assert.equal(isLegacyBookingLink("/booking", new URLSearchParams("")), false)
  assert.equal(isLegacyBookingLink("/booking", new URLSearchParams("id=abc")), false)
  // les autres pages protégées ne sont jamais ouvertes par ces paramètres
  assert.equal(isLegacyBookingLink("/booking/payment", new URLSearchParams("truck=12m3")), false)
  assert.equal(isLegacyBookingLink("/dashboard", new URLSearchParams("phone=0612345678")), false)
  assert.equal(isLegacyBookingLink("/admin/dashboard", new URLSearchParams("truck=12m3")), false)
})
