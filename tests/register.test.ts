// Lancer : npm test (Node >= 23.6 — suppression des types native, sans dépendance)
import { test } from "node:test"
import assert from "node:assert/strict"
import { register } from "../lib/api"
import { TERMS_VERSION, formatTermsDate } from "../lib/legal"
import {
  buildRegisterBody,
  PHONE_HELP,
  PHONE_INVALID_MESSAGE,
  isValidPhone,
  normalizePhone,
  registerErrorMessage,
  type RegisterFormValues,
} from "../lib/register"

const base: RegisterFormValues = {
  firstName: "Jean",
  lastName: "Dupont",
  email: "jean.dupont@example.com",
  password: "motdepasse1",
  acceptTerms: true,
}

// Capture la requête réellement envoyée par lib/api.ts
async function sentRequest(form: RegisterFormValues) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(null, { status: 204 })
  }) as typeof fetch // signature simplifiée suffisante pour le test
  try {
    await register(buildRegisterBody(form))
  } finally {
    globalThis.fetch = original
  }
  assert.equal(calls.length, 1)
  return {
    url: calls[0].url,
    method: calls[0].init.method,
    body: JSON.parse(String(calls[0].init.body)) as Record<string, unknown>,
  }
}

test("case cochée : terms_accepted et terms_version envoyés, téléphone nettoyé", async () => {
  const req = await sentRequest({ ...base, phone: "06 12.34-56 78" })
  assert.equal(req.url, "/api/proxy/auth/register")
  assert.equal(req.method, "POST")
  assert.deepEqual(req.body, {
    first_name: "Jean",
    last_name: "Dupont",
    email: "jean.dupont@example.com",
    password: "motdepasse1",
    phone: "0612345678",
    terms_accepted: true,
    terms_version: TERMS_VERSION,
  })
})

test("jamais de date d'acceptation envoyée", async () => {
  const req = await sentRequest(base)
  for (const key of Object.keys(req.body)) assert.ok(!/_at$|date/i.test(key), key)
})

test("sans téléphone (absent ou vide) : champ phone absent", async () => {
  assert.equal("phone" in (await sentRequest(base)).body, false)
  assert.equal("phone" in (await sentRequest({ ...base, phone: "" })).body, false)
  assert.equal("phone" in (await sentRequest({ ...base, phone: "  " })).body, false)
})

test("case non cochée : aucun champ terms_* envoyé", async () => {
  const req = await sentRequest({ ...base, acceptTerms: false })
  assert.equal("terms_accepted" in req.body, false)
  assert.equal("terms_version" in req.body, false)
})

test("TERMS_VERSION respecte le format exigé par l'API", () => {
  assert.match(TERMS_VERSION, /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/)
  assert.equal(TERMS_VERSION, "2026-12-02.2")
  assert.equal(formatTermsDate(), "2 décembre 2026")
})

test("formatTermsDate : seuls les 10 premiers caractères (AAAA-MM-JJ) font la date", () => {
  assert.equal(formatTermsDate("2026-11-17"), "17 novembre 2026")
  assert.equal(formatTermsDate("2026-11-17.2"), "17 novembre 2026")
  assert.equal(formatTermsDate("2026-11-17_rev-3"), "17 novembre 2026")
  assert.equal(formatTermsDate("2027-01-01.10"), "1 janvier 2027")
})

// Table de cas des tests de l'API (internal/handler/phone_test.go, TestClientPhone_Table), reprise
// telle quelle : nom, saisie, forme nettoyée (celle que l'API enregistre si le numéro est valide), validité.
const PHONE_CASES: [string, string, string, boolean][] = [
  ["mobile collé", "0612345678", "0612345678", true],
  ["mobile espaces", "06 12 34 56 78", "0612345678", true],
  ["mobile points", "06.12.34.56.78", "0612345678", true],
  ["mobile tirets", "06-12-34-56-78", "0612345678", true],
  ["mobile 07", "0712345678", "0712345678", true],
  ["fixe", "01 23 45 67 89", "0123456789", true],
  ["espaces insécables", "06\u00a012\u202f34\u00a056 78", "0612345678", true],
  ["blancs autour", "  0612345678  ", "0612345678", true],
  ["+33 collé", "+33612345678", "+33612345678", true],
  ["+33 espaces", "+33 6 12 34 56 78", "+33612345678", true],
  ["0033", "0033612345678", "+33612345678", true],
  ["00 33 espaces", "00 33 6 12 34 56 78", "+33612345678", true],
  ["Belgique", "+32 470 12 34 56", "+32470123456", true],
  ["Royaume-Uni", "+44 20 7946 0958", "+442079460958", true],
  ["Allemagne", "+49 151 12345678", "+4915112345678", true],
  ["États-Unis tirets", "+1 415-555-2671", "+14155552671", true],
  ["Allemagne par 00", "0049 151 23456789", "+4915123456789", true],
  ["Suisse points", "+41.79.123.45.67", "+41791234567", true],
  ["8 chiffres", "+29012345", "+29012345", true],
  ["15 chiffres", "+212345678901234", "+212345678901234", true],
  ["7 chiffres", "+2901234", "+2901234", false],
  ["16 chiffres", "+2123456789012345", "+2123456789012345", false],
  ["00 puis 10 chiffres", "002901234567", "+2901234567", true],
  ["00 Belgique", "0032 470 12 34 56", "+32470123456", true],
  ["00 puis 9 chiffres", "00290123456", "00290123456", false],
  ["00 puis 8 chiffres", "0029012345", "0029012345", false],
  ["mobile français avec un 0 en trop", "00612345678", "00612345678", false],
  ["mobile français avec un 0 en trop, espaces", "00 6 12 34 56 78", "00612345678", false],
  ["+1 par 00", "001 415 555 2671", "+14155552671", true],
  ["+1 trop court", "+1415555267", "+1415555267", false],
  ["+1 trop long", "+141555526712", "+141555526712", false],
  ["+1 à 8 chiffres", "+12345678", "+12345678", false],
  ["+1 par 00 trop long", "001 415 555 26712", "+141555526712", false],
  ["tabulation", "06\t12\t34 56 78", "0612345678", true],
  ["espace fine", "+32\u2009470\u200912 34 56", "+32470123456", true],
  ["tiret insécable", "06\u201112\u201134\u201156\u201178", "0612345678", true],
  ["marques de direction autour", "\u202a+33 6 12 34 56 78\u202c", "+33612345678", true],
  ["marques gauche-droite et isolats", "\u200e\u2066+1 415\u2011555\u20112671\u2069\u200f", "+14155552671", true],
  ["toutes les marques", "\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u20690612345678", "0612345678", true],
  ["espace de largeur nulle non retirée", "06\u200b12345678", "06\u200b12345678", false],
  ["indicatif nul", "+0612345678", "+0612345678", false],
  ["00 puis 0", "000612345678", "+0612345678", false],
  ["sans 0 initial", "612345678", "612345678", false],
  ["français trop court", "061234567", "061234567", false],
  ["français trop long", "06123456789", "06123456789", false],
  ["français 00… trop court", "00612345", "00612345", false],
  ["+33 trop court", "+336123456", "+336123456", false],
  ["+33 trop long", "+336123456789", "+336123456789", false],
  ["+33 avec 0", "+330612345678", "+330612345678", false],
  ["+33 (0)", "+33 (0)6 12 34 56 78", "+33(0)612345678", false],
  ["parenthèses", "+1 (415) 555-2671", "+1(415)5552671", false],
  ["lettres", "mon numéro", "monnuméro", false],
  ["poste", "0612345678 poste 3", "0612345678poste3", false],
  ["double +", "++33612345678", "++33612345678", false],
  ["+ au milieu", "06+12345678", "06+12345678", false],
  ["+ seul", "+", "+", false],
  ["00 seul", "00", "00", false],
  ["barre oblique", "06/12/34/56/78", "06/12/34/56/78", false],
  ["chiffres arabes-indiens", "+٣٣٦١٢٣٤٥٦٧٨", "+٣٣٦١٢٣٤٥٦٧٨", false],
  ["retour à la ligne", "0612345678\n", "0612345678", true],
  ["retour à la ligne au milieu", "06123\n45678", "06123\n45678", false],
  ["vide", "", "", false],
]
// Cas ajoutés côté web : saisie → forme envoyée, ou null si le numéro est refusé
const PHONE_EXTRA: [string, string | null][] = [
  ["  06\u00a012\u202f34 56 78  ", "0612345678"],
  ["0044 20 7946 0958", "+442079460958"],
  ["+33 06 12 34 56 78", null],
  ["+3361234567", null],
  ["0012345678901234567", null],
  ["+44 (0)20 7946 0958", null],
  ["06 12 34 56 7a", null],
  ["+33+612345678", null],
  ["(06) 12 34 56 78", null],
  ["06\t12345678", "0612345678"],
  ["appelez-moi", null],
  ["   ", null],
]

test("téléphone : nettoyage et validation alignés sur l'API (français, ou international +XX…)", () => {
  assert.equal(PHONE_CASES.length, 62)
  for (const [name, raw, stored, valid] of PHONE_CASES) {
    assert.equal(normalizePhone(raw), stored, name)
    assert.equal(isValidPhone(raw), valid, name)
  }
  for (const [raw, sent] of PHONE_EXTRA) {
    assert.equal(isValidPhone(raw), sent !== null, JSON.stringify(raw))
    if (sent !== null) assert.equal(normalizePhone(raw), sent, JSON.stringify(raw))
  }
  // Inscription : le numéro part nettoyé, sous la forme que l'API enregistre
  assert.equal(buildRegisterBody({ ...base, phone: "0044 20 7946 0958" }).phone, "+442079460958")
  assert.equal(buildRegisterBody({ ...base, phone: "+33 6.12.34.56.78" }).phone, "+33612345678")
  assert.match(PHONE_INVALID_MESSAGE, /Numéro français, ou international au format \+XX…/)
  assert.match(PHONE_HELP, /^Numéro français, ou international au format \+XX…/)
})

test("erreurs API : 422 traduit en message lisible, jamais le texte technique", () => {
  const raw = "Key: 'registerRequest.Phone' Error:Field validation for 'Phone' failed on the 'phone_fr' tag"
  const msg = registerErrorMessage(422, raw)
  assert.match(msg, /téléphone invalide/)
  assert.ok(!msg.includes("Key:"))
  assert.match(registerErrorMessage(422, "Key: 'registerRequest.TermsVersion' Error:..."), /conditions/)
  assert.match(registerErrorMessage(422, "Key: 'registerRequest.Email' Error:..."), /e-mail invalide/)
  assert.match(registerErrorMessage(422, "inconnu"), /Vérifiez le formulaire/)
  assert.equal(registerErrorMessage(409, "cet email est déjà utilisé"), "Un compte existe déjà avec cet e-mail.")
  assert.equal(registerErrorMessage(500, "erreur lors de la création du compte"), "erreur lors de la création du compte")
})

test("erreurs API : bornes de longueur traduites", () => {
  assert.equal(
    registerErrorMessage(422, "le mot de passe ne doit pas dépasser 72 octets (72 caractères sans accents)"),
    "Mot de passe trop long — 72 caractères maximum (sans accents).",
  )
  assert.equal(
    registerErrorMessage(422, "le champ email ne doit pas dépasser 254 caractères"),
    "Adresse e-mail trop longue (254 caractères maximum).",
  )
  assert.equal(
    registerErrorMessage(422, "le champ last_name ne doit pas dépasser 100 caractères"),
    "Le prénom et le nom ne doivent pas dépasser 100 caractères.",
  )
})
