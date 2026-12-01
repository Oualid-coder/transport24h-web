import { test } from "node:test"
import assert from "node:assert/strict"
import {
  BILLING_ADDRESS_CHARSET_MESSAGE,
  BILLING_ADDRESS_INPUT_MAX,
  BILLING_ADDRESS_INVALID_MESSAGE,
  BILLING_ADDRESS_MAX,
  BILLING_ADDRESS_MIN,
  DRAFT_KEY,
  billingAddressError,
  billingAddressValue,
  carriedBillingAddress,
  clearDraft,
  contactPhone,
  isBillingAddressApiError,
  saveBillingAddress,
  withBillingAddress,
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

test("téléphone de contact : format de l'API (phone_fr), nettoyé ; français ou international", () => {
  assert.equal(contactPhone("06 12 34 56 78"), "0612345678")
  assert.equal(contactPhone("06.12.34.56.78"), "0612345678")
  assert.equal(contactPhone("+33 6 12 34 56 78"), "+33612345678")
  assert.equal(contactPhone("06-12-34-56-78"), "0612345678")
  assert.equal(contactPhone("0033612345678"), "+33612345678")
  assert.equal(contactPhone("+44 20 7946 0958"), "+442079460958")
  assert.equal(contactPhone("+32 470 12 34 56"), "+32470123456")
  for (const bad of ["", "   ", "+336123456", "+330612345678", "+1234567", "appelez-moi", "+33 (0)6 12 34 56 78", "061234567"]) {
    assert.equal(contactPhone(bad), null, bad)
  }
})

test("adresse de facturation : pré-remplie avec l'enlèvement tant que le client ne l'a pas modifiée", () => {
  // brouillon écrit par une version antérieure du site (sans le champ) : lisible, pré-rempli
  const old = parseDraft(JSON.stringify(DRAFT))
  assert.deepEqual(old, DRAFT)
  assert.equal(billingAddressValue(DRAFT), DRAFT.pickup)

  const own = withBillingAddress(DRAFT, "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles")
  assert.equal(own.billingAddress, "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles")
  assert.equal(billingAddressValue(own), "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles")
  assert.deepEqual(parseDraft(JSON.stringify(own)), own)
  // vidée par le client : le champ reste vide au rechargement
  const emptied = withBillingAddress(own, "")
  assert.equal(emptied.billingAddress, "")
  assert.equal(billingAddressValue(parseDraft(JSON.stringify(emptied))!), "")
  // remise à l'adresse d'enlèvement : de nouveau « non modifiée »
  const back = withBillingAddress(own, ` ${DRAFT.pickup} `)
  assert.equal("billingAddress" in back, false)
  assert.deepEqual(back, DRAFT)
  // le devis enregistré du brouillon est conservé
  const Q = "6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b"
  assert.equal(withBillingAddress({ ...DRAFT, quoteId: Q }, "1 rue X, Lille").quoteId, Q)
  assert.equal(toDraft({ ...DRAFT, billingAddress: 12 }), null)
  assert.equal(toDraft({ ...DRAFT, billingAddress: "x".repeat(501) }), null)
})

test("adresse de facturation : retour sur le devis, le pré-remplissage suit sauf saisie du client", () => {
  const next = "8 Rue Nationale 59000 Lille"
  // jamais modifiée, premier devis, ancien brouillon : suit la nouvelle adresse d'enlèvement
  assert.equal(carriedBillingAddress(null, next), undefined)
  assert.equal(carriedBillingAddress(DRAFT, next), undefined)
  assert.equal(billingAddressValue({ pickup: next, billingAddress: carriedBillingAddress(DRAFT, next) }), next)
  // saisie par le client : reprise
  const own = withBillingAddress(DRAFT, "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles")
  assert.equal(carriedBillingAddress(own, next), "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles")
  // vidée, ou identique à la nouvelle adresse d'enlèvement : suit de nouveau
  assert.equal(carriedBillingAddress(withBillingAddress(DRAFT, "  "), next), undefined)
  assert.equal(carriedBillingAddress(withBillingAddress(DRAFT, next), next), undefined)
  // brouillon avec une clé billingAddress indéfinie (écrit par l'accueil) : relu sans la clé
  const storage = memoryStorage()
  saveDraft({ ...DRAFT, billingAddress: undefined }, storage)
  assert.deepEqual(loadDraft(storage), DRAFT)
  clearDraft(storage)
})

// Table de cas des tests de l'API (TestCleanBillingAddress_Table) : saisie → erreur attendue côté web.
// Le web ne retire pas les balises et ne décode pas les entités (l'API le fait) : pour ces cas, noté
// « API », le web laisse passer ou refuse plus tôt, et le 422 de l'API s'affiche sous le champ.
const OK = null
const LEN = BILLING_ADDRESS_INVALID_MESSAGE
const CHARSET = BILLING_ADDRESS_CHARSET_MESSAGE
const BILLING_CASES: [string, string, string | null][] = [
  ["absente", "", OK],
  ["blancs", "   ", OK],
  ["blancs et retour à la ligne", " \n\t ", OK],
  ["simple", "12 rue de la Paix, 75002 Paris", OK],
  ["blancs autour", "  12 rue de la Paix, 75002 Paris  ", OK],
  ["société étrangère", "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles, Belgique", OK],
  ["accents et signes Windows-1252", "Müller & Søn GmbH – Straße 5, 10115 Berlin « siège » n° 3 €", OK],
  ["apostrophe et esperluette", "L'Atelier & Fils, 3 quai d'Orsay", OK],
  ["parenthèses et barre oblique inverse", "Bât. (C) \\ 2e étage, 1 rue X", OK],
  ["balise retirée", "<b>12 rue de la Paix</b>, Paris", OK],
  ["script retiré", "12 rue de la Paix<script>alert(1)</script>, Paris", OK],
  ["5 caractères", "1 r X", OK],
  ["150 caractères", "é".repeat(150), OK],
  ["4 caractères", "1 rX", LEN],
  ["151 caractères", "é".repeat(151), LEN],
  ["150 caractères après retrait des balises (API : accepté ; web : 157 caractères saisis, refusé)", `<b>${"a".repeat(150)}</b>`, LEN],
  ["que des balises (API : refusé)", "<b></b><i></i>", OK],
  ["balises puis trop court (API : refusé)", "<script>12 rue de la Paix</script>ab", OK],
  ["retour à la ligne", "12 rue de la Paix\n75002 Paris", LEN],
  ["retour chariot", "12 rue de la Paix\r75002 Paris", LEN],
  ["tabulation", "12 rue de la Paix\t75002 Paris", LEN],
  ["octet nul", "12 rue de la Paix\x00 Paris", LEN],
  ["échappement", "12 rue de la Paix\x1b[31m Paris", LEN],
  ["contrôle C1", "12 rue de la Paix\u0085 Paris", LEN],
  ["séparateur de ligne", "12 rue de la Paix\u2028 Paris", LEN],
  ["renversement de direction", "12 rue \u202eed al xiaP, Paris", LEN],
  ["espace de largeur nulle", "12 rue\u200b de la Paix", LEN],
  ["marque d'ordre d'octets en tête (API : refusée ; web : retirée avec les blancs, jamais envoyée)", "\ufeff12 rue de la Paix", OK],
  ["marque d'ordre d'octets au milieu", "12 rue\ufeff de la Paix", LEN],
  ["entité décodée en retour à la ligne (API : refusé)", "12 rue de la Paix&#10;75002 Paris", OK],
  ["entité décodée en octet de contrôle (API : refusé)", "12 rue de la Paix&#27; Paris", OK],
  ["hors Windows-1252 (polonais)", "ul. Piotrkowska 1, Łódź", CHARSET],
  ["hors Windows-1252 (cyrillique)", "ул. Тверская 1, Москва", CHARSET],
  ["hors Windows-1252 (émoji)", "12 rue de la Paix 🏠 Paris", CHARSET],
]

test("adresse de facturation : même règle que l'API (5 à 150 caractères, une ligne, alphabet latin)", () => {
  for (const [name, value, expected] of BILLING_CASES) assert.equal(billingAddressError(value), expected, name)
  // la valeur envoyée est celle qui a été contrôlée (blancs de début et de fin retirés)
  assert.equal(billingAddressError(` ${"x".repeat(150)} `), null)
  assert.equal(billingAddressError("\t12 rue de la Paix\n"), null)
  assert.equal(billingAddressError("Æblegård 3 – Ærø « Nord », 12 € ñ ß ø œ Ÿ’"), null)
  assert.equal(billingAddressError("1 rue\u00adX, Lille"), LEN)
  // la longueur se compte en caractères : 150 émojis ont une longueur admise, un alphabet refusé
  assert.equal(billingAddressError("😀".repeat(150)), CHARSET)
  assert.equal(billingAddressError("😀".repeat(151)), LEN)
  assert.equal(BILLING_ADDRESS_MIN, 5)
  assert.equal(BILLING_ADDRESS_MAX, 150)
  assert.match(BILLING_ADDRESS_INVALID_MESSAGE, /5 à 150 caractères/)
  // 422 de l'API sur ce champ (ses deux messages) : reconnu pour être affiché sous le champ
  assert.equal(isBillingAddressApiError(422, "adresse de facturation invalide : 5 à 150 caractères, sur une seule ligne"), true)
  assert.equal(isBillingAddressApiError(422, "adresse de facturation invalide : caractère non pris en charge sur la facture, utilisez l'alphabet latin (ex. « Lodz » pour « Łódź »)"), true)
  assert.equal(isBillingAddressApiError(422, "le devis est expiré ou inactif"), false)
  assert.equal(isBillingAddressApiError(400, "adresse de facturation invalide"), false)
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

test("adresse de facturation : la saisie est gardée dans le brouillon existant, jamais dans un brouillon recréé", () => {
  const storage = memoryStorage()
  clearDraft(storage)
  const quoted = { ...DRAFT, quoteId: "6f1c2a34-5b6d-4e7f-8a9b-0c1d2e3f4a5b" }
  saveDraft(quoted, storage)
  saveBillingAddress("Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles", storage)
  assert.deepEqual(loadDraft(storage), { ...quoted, billingAddress: "Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles" })
  // réservation envoyée (ou déconnexion) : une frappe tardive ne fait pas revenir le brouillon
  clearDraft(storage)
  saveBillingAddress("Dupont SPRL, Rue de la Loi 16, 1000 Bruxelles bis", storage)
  assert.equal(loadDraft(storage), null)
  assert.equal(storage.data.size, 0)
  // stockage bloqué : même règle sur le repli en mémoire
  saveDraft(DRAFT, blockedStorage)
  saveBillingAddress("1 rue B, 69001 Lyon", blockedStorage)
  assert.equal(loadDraft(blockedStorage)?.billingAddress, "1 rue B, 69001 Lyon")
  clearDraft(blockedStorage)
  saveBillingAddress("1 rue B, 69001 Lyon", blockedStorage)
  assert.equal(loadDraft(blockedStorage), null)
})

test("adresse de facturation : accents décomposés recomposés (NFC) avant le contrôle, comme l'API", () => {
  const acute = String.fromCodePoint(0x301) // accent aigu combinant (copier-coller macOS)
  assert.equal(billingAddressError(`12 rue de l'E${acute}glise, 75002 Paris`), null)
  assert.equal(billingAddressError(`e${acute}`.repeat(150)), null)
  assert.equal(billingAddressError(`e${acute}`.repeat(151)), BILLING_ADDRESS_INVALID_MESSAGE)
  // « ź » décomposé reste hors Windows-1252 une fois recomposé
  assert.equal(billingAddressError(`ul. Piotrkowska 1, Lo${acute}dz${acute}`), BILLING_ADDRESS_CHARSET_MESSAGE)
  // le champ ne coupe pas une adresse de 150 caractères saisie décomposée, et reste sous la borne du brouillon
  assert.ok(`e${acute}`.repeat(BILLING_ADDRESS_MAX).length <= BILLING_ADDRESS_INPUT_MAX)
  assert.ok(BILLING_ADDRESS_INPUT_MAX <= 500)
})

test("adresse de facturation : pas de pré-remplissage avec une adresse d'enlèvement que l'API refuserait", () => {
  const long = `${"12 rue de la Paix, ".repeat(9)}75002 Paris` // plus de 150 caractères
  assert.ok([...long].length > BILLING_ADDRESS_MAX)
  assert.equal(billingAddressValue({ pickup: long }), "")
  assert.equal(billingAddressValue({ pickup: "ul. Piotrkowska 1, 90-001 Łódź" }), "")
  // adresse acceptable : pré-remplie ; saisie du client : toujours gardée telle quelle
  assert.equal(billingAddressValue({ pickup: DRAFT.pickup }), DRAFT.pickup)
  assert.equal(billingAddressValue({ pickup: long, billingAddress: "1 rue X, 59000 Lille" }), "1 rue X, 59000 Lille")
  // champ vide affiché : rien n'est envoyé, la facture porte l'adresse de départ
  assert.equal(billingAddressError(billingAddressValue({ pickup: long })), null)
})
