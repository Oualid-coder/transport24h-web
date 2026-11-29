// Boutons de « Invitations en attente » (components/admin/DriverInvitations.tsx) : appels à l'API
// et messages affichés pour « Renvoyer l'invitation » et « Annuler l'invitation ».
// Le comportement des boutons (double clic, désactivation, relecture de la liste) n'est pas testable
// sans DOM dans npm test : vérifié à la main au banc navigateur de la relecture (lot 13, sujet 58) ;
// ici, la chaîne réponse HTTP → ApiError → texte de l'écran.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ApiError, deactivateDriver, resendDriverInvitation } from "../lib/api"
import { errorMessage } from "../lib/error-message"
import { resendErrorMessage } from "../lib/invitation-resend"

// Replis de l'écran (mêmes textes que DriverInvitations.tsx)
const RESEND_FALLBACK = "L'invitation n'a pas pu être renvoyée. Réessayez."
const CANCEL_FALLBACK = "L'invitation n'a pas pu être annulée. Réessayez."
const ID = "00000000-0000-4000-8000-000000000001"

async function withFetch<T>(response: () => Response, run: () => Promise<T>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return response()
  }) as typeof fetch // signature simplifiée suffisante pour le test
  try {
    return { calls, result: await run() }
  } finally {
    globalThis.fetch = original
  }
}

const failure = async (response: () => Response, run: () => Promise<unknown>) => {
  const err = await withFetch(response, run).catch((e: unknown) => e)
  assert.ok(err instanceof ApiError, String(err))
  return err
}

test("renvoyer : POST /admin/drivers/{id}/resend-invitation via le proxy, sans corps", async () => {
  const { calls } = await withFetch(() => Response.json({ status: "sent" }), () => resendDriverInvitation(ID))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `/api/proxy/admin/drivers/${ID}/resend-invitation`)
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.body, undefined)
})

test("renvoyer : 429 avec Retry-After (secondes ou date) → délai affiché", async () => {
  const body = { error: "renvoi déjà effectué récemment : réessayez plus tard" }
  const err = await failure(
    () => Response.json(body, { status: 429, headers: { "Retry-After": "241" } }),
    () => resendDriverInvitation(ID),
  )
  assert.equal(err.retryAfter, 241)
  assert.equal(resendErrorMessage(err, RESEND_FALLBACK), "Renvoi déjà effectué récemment : réessayez dans 5 min.")

  const in2h = new Date(Date.now() + 2 * 3600 * 1000).toUTCString()
  const dated = await failure(
    () => Response.json(body, { status: 429, headers: { "Retry-After": in2h } }),
    () => resendDriverInvitation(ID),
  )
  assert.match(resendErrorMessage(dated, RESEND_FALLBACK), /^Renvoi déjà effectué récemment : réessayez dans (1 h 59 min|2 h)\.$/)
})

test("renvoyer : 429 sans Retry-After, illisible ou à 0 → « réessayez plus tard »", async () => {
  const later = "Renvoi déjà effectué récemment : réessayez plus tard."
  for (const headers of [{}, { "Retry-After": "bientôt" }, { "Retry-After": "0" }] as Array<Record<string, string>>) {
    const err = await failure(
      () => Response.json({ error: "renvoi déjà effectué récemment : réessayez plus tard" }, { status: 429, headers }),
      () => resendDriverInvitation(ID),
    )
    assert.equal(resendErrorMessage(err, RESEND_FALLBACK), later, JSON.stringify(headers))
  }
})

test("renvoyer : autres erreurs par errorMessage (409 texte de l'API, 503, sinon repli)", async () => {
  const cases: Array<[number, string, string]> = [
    [
      409,
      "le compte de ce chauffeur est déjà actif : aucune invitation à renvoyer (il peut choisir un nouveau mot de passe avec « Mot de passe oublié »)",
      "Le compte de ce chauffeur est déjà actif : aucune invitation à renvoyer (il peut choisir un nouveau mot de passe avec « Mot de passe oublié »)",
    ],
    [503, "service indisponible", "Service momentanément indisponible, réessayez."],
    [404, "chauffeur introuvable", RESEND_FALLBACK],
    [500, "erreur lors du renvoi de l'invitation", RESEND_FALLBACK],
    [400, "id invalide", RESEND_FALLBACK],
  ]
  for (const [status, apiMsg, shown] of cases) {
    const err = await failure(() => Response.json({ error: apiMsg }, { status }), () => resendDriverInvitation(ID))
    assert.equal(resendErrorMessage(err, RESEND_FALLBACK), shown, String(status))
    // hors 429, même texte que errorMessage
    assert.equal(resendErrorMessage(err, RESEND_FALLBACK), errorMessage(err, RESEND_FALLBACK))
  }
  assert.equal(resendErrorMessage(new TypeError("Failed to fetch"), RESEND_FALLBACK), RESEND_FALLBACK)
})

test("annuler : DELETE /admin/drivers/{id} via le proxy, 204 sans corps accepté", async () => {
  const { calls } = await withFetch(() => new Response(null, { status: 204 }), () => deactivateDriver(ID))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `/api/proxy/admin/drivers/${ID}`)
  assert.equal(calls[0].init.method, "DELETE")
})

test("annuler : 409 → texte de l'API ; 404, 500 → repli ; 503 → indisponible", async () => {
  const cases: Array<[number, string, string]> = [
    [
      409,
      "désactivation impossible : le chauffeur a encore des courses affectées non terminées. Réaffectez-les à un autre chauffeur, ou faites-les clôturer par le chauffeur, avant de le désactiver",
      "Désactivation impossible : le chauffeur a encore des courses affectées non terminées. Réaffectez-les à un autre chauffeur, ou faites-les clôturer par le chauffeur, avant de le désactiver",
    ],
    [404, "chauffeur introuvable", CANCEL_FALLBACK],
    [500, "erreur lors de la désactivation du chauffeur", CANCEL_FALLBACK],
    [503, "service indisponible", "Service momentanément indisponible, réessayez."],
  ]
  for (const [status, apiMsg, shown] of cases) {
    const err = await failure(() => Response.json({ error: apiMsg }, { status }), () => deactivateDriver(ID))
    assert.equal(errorMessage(err, CANCEL_FALLBACK), shown, String(status))
  }
})

test("les replis testés ici sont bien ceux de l'écran", () => {
  const src = readFileSync(fileURLToPath(new URL("../components/admin/DriverInvitations.tsx", import.meta.url)), "utf8")
  assert.ok(src.includes(`resendErrorMessage(lastError, "${RESEND_FALLBACK}")`))
  assert.ok(src.includes(`errorMessage(cancelMutation.error, "${CANCEL_FALLBACK}")`))
})

test("annuler : la liste n'est relue après une erreur que sur 409 et 404 (decisionErrorNeedsRefresh)", () => {
  const src = readFileSync(fileURLToPath(new URL("../components/admin/DriverInvitations.tsx", import.meta.url)), "utf8")
  assert.match(src, /onError: \(err\) => \{\s*if \(decisionErrorNeedsRefresh\(err\)\) refresh\(\)\s*\}/)
})
