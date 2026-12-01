// Brouillon de réservation : ce que le client a saisi sur le devis (adresses, téléphone, commentaire).
// Il ne passe JAMAIS par l'URL (audit A900 : journaux d'accès, historique, URL de page lue par un
// traceur accepté) : il est gardé dans sessionStorage, propre à l'onglet, et survit au rechargement,
// au retour arrière et à la connexion en cours de route (même onglet). Stockage bloqué : repli en
// mémoire, qui ne survit qu'à une navigation interne (router.push).
import * as z from "@/lib/zod"
import { isValidPhone, normalizePhone } from "@/lib/register"
import type { TruckType } from "@/lib/types"

export { LEGACY_DRAFT_PARAMS, hasLegacyDraftParams } from "@/lib/legacy-booking-link"

export const DRAFT_KEY = "booking_draft"

export const COMMENT_MAX = 1000 // borne de l'API (client_comment)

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

export const PHONE_INVALID_MESSAGE =
  "Numéro de téléphone invalide : saisissez un numéro français, par exemple 06 12 34 56 78."

// Téléphone de contact envoyé à l'API avec la réservation : nettoyé (espaces, points, tirets),
// au format de l'API (validateur phone_fr). null si le numéro saisi n'est pas valide.
export function contactPhone(raw: string): string | null {
  return isValidPhone(raw) ? normalizePhone(raw) : null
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
