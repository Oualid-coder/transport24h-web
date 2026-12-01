// Brouillon de réservation : ce que le client a saisi sur le devis (adresses, téléphone, commentaire).
// Il ne passe JAMAIS par l'URL (audit A900 : journaux d'accès, historique, URL de page lue par un
// traceur accepté) : il est gardé dans sessionStorage, propre à l'onglet, et survit au rechargement,
// au retour arrière et à la connexion en cours de route (même onglet). Stockage bloqué : repli en
// mémoire, qui ne survit qu'à une navigation interne (router.push).
import * as z from "@/lib/zod"
import { isValidPhone, normalizePhone } from "@/lib/register"
export { PHONE_HELP, PHONE_INVALID_MESSAGE } from "@/lib/register"
import type { TruckType } from "@/lib/types"

export { LEGACY_DRAFT_PARAMS, hasLegacyDraftParams } from "@/lib/legacy-booking-link"

export const DRAFT_KEY = "booking_draft"

export const COMMENT_MAX = 1000 // borne de l'API (client_comment)
// Bornes de l'API (billing_address), en caractères, blancs de début et de fin retirés
export const BILLING_ADDRESS_MIN = 5
export const BILLING_ADDRESS_MAX = 150
// Limite de saisie du champ (maxLength, en unités UTF-16 avant normalisation) : large, pour ne pas
// couper une adresse collée en accents décomposés (« e » + accent : deux unités) ; la règle de
// l'API (BILLING_ADDRESS_MAX, après NFC) est vérifiée à l'envoi. Sous la borne du brouillon (500).
export const BILLING_ADDRESS_INPUT_MAX = 3 * BILLING_ADDRESS_MAX

export interface BookingDraft {
  truck: TruckType
  handlers: number
  pickupLat: number
  pickupLng: number
  pickup: string
  deliveryLat: number
  deliveryLng: number
  delivery: string
  phone: string
  comment: string
  // Adresse de facturation saisie par le client sur /booking. Absente tant qu'il n'a pas modifié
  // le champ (et dans un brouillon écrit par une version antérieure du site) : l'adresse de
  // facturation est alors l'adresse d'enlèvement, et la suit si elle change.
  billingAddress?: string
  // Devis enregistré (POST /quotes) dont le prix est affiché sur /booking : réutilisé au
  // rechargement, et clé de l'anti-doublon de l'API (une seule course par devis).
  quoteId?: string
}

const draftSchema = z.object({
  truck: z.enum(["6m3", "12m3", "20m3"]),
  handlers: z.number().int().min(0).max(2),
  pickupLat: z.number().min(-90).max(90),
  pickupLng: z.number().min(-180).max(180),
  pickup: z.string().min(1).max(500),
  deliveryLat: z.number().min(-90).max(90),
  deliveryLng: z.number().min(-180).max(180),
  delivery: z.string().min(1).max(500),
  phone: z.string().max(40),
  comment: z.string().max(COMMENT_MAX),
  // Borne large (celle des adresses) : la règle de l'API est vérifiée à l'envoi (billingAddressError)
  billingAddress: z.string().max(500).optional(),
  quoteId: z.uuid().optional(),
})

// Valide un brouillon lu d'une source non fiable (stockage, ancienne URL). null s'il est inutilisable.
export function toDraft(value: unknown): BookingDraft | null {
  const parsed = draftSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function parseDraft(raw: string | null | undefined): BookingDraft | null {
  if (!raw) return null
  try {
    return toDraft(JSON.parse(raw))
  } catch {
    return null
  }
}

type QueryReader = { get(name: string): string | null; has(name: string): boolean }

// Ancien lien : le brouillon est repris une fois (puis l'URL est nettoyée par la page).
export function draftFromLegacyQuery(sp: QueryReader): BookingDraft | null {
  if (!sp.has("truck")) return null
  const num = (name: string): number => (sp.get(name) ? Number(sp.get(name)) : Number.NaN)
  return toDraft({
    truck: sp.get("truck"),
    handlers: sp.has("handlers") ? num("handlers") : 1,
    pickupLat: num("pickupLat"),
    pickupLng: num("pickupLng"),
    pickup: sp.get("pickup") ?? "",
    deliveryLat: num("deliveryLat"),
    deliveryLng: num("deliveryLng"),
    delivery: sp.get("delivery") ?? "",
    phone: (sp.get("phone") ?? "").slice(0, 40),
    comment: (sp.get("comment") ?? "").slice(0, COMMENT_MAX),
  })
}

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

// sessionStorage, ou null s'il est bloqué (l'accès lui-même peut lever une exception).
function sessionStore(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage
  } catch {
    return null
  }
}

let memoryDraft: BookingDraft | null = null

// true si le brouillon est écrit dans le stockage de l'onglet ; false : mémoire seulement.
export function saveDraft(draft: BookingDraft, storage: DraftStorage | null = sessionStore()): boolean {
  memoryDraft = draft
  if (!storage) return false
  try {
    storage.setItem(DRAFT_KEY, JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

export function loadDraft(storage: DraftStorage | null = sessionStore()): BookingDraft | null {
  if (storage) {
    try {
      const stored = parseDraft(storage.getItem(DRAFT_KEY))
      if (stored) return stored
    } catch {
      // stockage illisible : repli en mémoire
    }
  }
  return memoryDraft
}

export function clearDraft(storage: DraftStorage | null = sessionStore()): void {
  memoryDraft = null
  if (!storage) return
  try {
    storage.removeItem(DRAFT_KEY)
  } catch {
    // rien à effacer
  }
}

// Téléphone de contact envoyé à l'API avec la réservation : nettoyé (espaces, points, tirets,
// 00 → +), au format de l'API (validateur phone_fr : numéro français ou international +XX…).
// null si le numéro saisi n'est pas valide.
export function contactPhone(raw: string): string | null {
  return isValidPhone(raw) ? normalizePhone(raw) : null
}

// Valeur du champ « Adresse de facturation » : celle du client s'il a modifié le champ, sinon
// l'adresse d'enlèvement (pré-remplissage), sauf si l'API la refuserait comme adresse de
// facturation (plus de 150 caractères, hors alphabet latin) : champ vide, la facture portera
// alors l'adresse de départ.
export function billingAddressValue(draft: Pick<BookingDraft, "pickup" | "billingAddress">): string {
  if (draft.billingAddress !== undefined) return draft.billingAddress
  return billingAddressError(draft.pickup) ? "" : draft.pickup
}

// Brouillon après une saisie dans le champ. Une valeur identique à l'adresse d'enlèvement n'est pas
// gardée : le champ est de nouveau considéré comme non modifié.
export function withBillingAddress(draft: BookingDraft, value: string): BookingDraft {
  const { billingAddress: _previous, ...rest } = draft
  void _previous
  return value.trim() === draft.pickup.trim() ? rest : { ...rest, billingAddress: value }
}

// Saisie du champ gardée dans le brouillon de l'onglet. Jamais de brouillon recréé : après une
// réservation envoyée ou une déconnexion (brouillon effacé), une frappe tardive ne le fait pas
// revenir (le retour arrière proposerait de réserver une seconde fois la même demande).
export function saveBillingAddress(value: string, storage: DraftStorage | null = sessionStore()): void {
  const current = loadDraft(storage)
  if (current) saveDraft(withBillingAddress(current, value), storage)
}

export const BILLING_ADDRESS_INVALID_MESSAGE =
  "Adresse de facturation invalide : 5 à 150 caractères, sur une seule ligne."
export const BILLING_ADDRESS_CHARSET_MESSAGE =
  "Adresse de facturation invalide : caractère non pris en charge sur la facture, utilisez l'alphabet latin (ex. « Lodz » pour « Łódź »)."

// Caractères de contrôle ou invisibles refusés par l'API (catégories Unicode Cc, Cf, Zl, Zp).
// new RegExp : les classes \p{…} ne sont pas admises dans un littéral avec la cible ES2017.
const BILLING_ADDRESS_FORBIDDEN = new RegExp("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]", "u")

// Caractères de Windows-1252, l'encodage des factures PDF (même liste que l'API) : alphabet latin
// et lettres accentuées d'Europe de l'Ouest et du Nord ; pas de polonais, grec, cyrillique, émojis…
const BILLING_ADDRESS_CHARSET = /^[\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/

// Même règle que l'API, sur la valeur envoyée (blancs de début et de fin retirés, accents
// décomposés recomposés comme le fait l'API : NFC) : vide = pas d'adresse de facturation (l'adresse
// d'enlèvement figure sur la facture), sinon une seule ligne de 5 à 150 caractères de l'alphabet
// latin. null si la valeur est acceptable.
export function billingAddressError(value: string): string | null {
  const sent = value.trim().normalize("NFC")
  if (!sent) return null
  const length = [...sent].length
  if (BILLING_ADDRESS_FORBIDDEN.test(sent) || length < BILLING_ADDRESS_MIN || length > BILLING_ADDRESS_MAX)
    return BILLING_ADDRESS_INVALID_MESSAGE
  return BILLING_ADDRESS_CHARSET.test(sent) ? null : BILLING_ADDRESS_CHARSET_MESSAGE
}

// 422 de POST /bookings sur l'adresse de facturation (reconnu au texte : à mettre à jour si l'API
// change ce message) : affiché sous le champ.
export function isBillingAddressApiError(status: number, apiMessage: string): boolean {
  return status === 422 && /^adresse de facturation invalide/i.test(apiMessage.trim())
}

// Nouveau devis fait dans le même onglet (retour sur l'accueil) : l'adresse de facturation que le
// client a saisie lui-même est reprise ; un champ non modifié ou vidé suit la nouvelle adresse
// d'enlèvement.
export function carriedBillingAddress(
  previous: Pick<BookingDraft, "billingAddress"> | null,
  pickup: string,
): string | undefined {
  const own = previous?.billingAddress
  return own && own.trim() && own.trim() !== pickup.trim() ? own : undefined
}

// Un devis enregistré n'est repris que s'il est encore réservable : actif et pas sur le point
// d'expirer (marge d'une minute). Sinon un nouveau devis est créé, et son prix affiché.
export function isReusableQuote(
  quote: { status: string; expires_at: string },
  now: number = Date.now(),
): boolean {
  const expires = Date.parse(quote.expires_at)
  return quote.status === "active" && Number.isFinite(expires) && expires > now + 60_000
}

// Déconnexion : le brouillon (adresses, téléphone, commentaire) ne reste pas dans l'onglet pour
// la personne suivante, même si l'appel de déconnexion échoue.
export async function logoutAndClearDraft(
  logout: () => Promise<void>,
  storage: DraftStorage | null = sessionStore(),
): Promise<void> {
  clearDraft(storage)
  await logout()
}
