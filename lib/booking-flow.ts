// Logique de la page /booking, hors composant (testée avec node --test) : devis enregistré dont le
// prix est affiché avant la validation, corps de POST /bookings, page suivante.
import { ApiError } from "@/lib/api"
import { isReusableQuote, loadDraft, saveDraft, type BookingDraft } from "@/lib/booking-draft"
import { TRUCK_VOLUME } from "@/lib/types"
import type { Booking, CreateBookingBody, CreateQuoteBody, SavedQuote } from "@/lib/types"

// Le devis du brouillon a déjà été transformé en course.
export class QuoteAlreadyBookedError extends Error {}

export interface QuoteDeps {
  getQuoteById: (id: string) => Promise<SavedQuote>
  createSavedQuote: (body: CreateQuoteBody) => Promise<SavedQuote>
  // Brouillon à jour (stockage de l'onglet) et son écriture ; par défaut lib/booking-draft
  load?: () => BookingDraft | null
  save?: (draft: BookingDraft) => void
}

// Devis enregistré dont le prix est affiché AVANT la validation : celui du brouillon s'il est
// encore réservable (rechargement de la page), sinon un nouveau. La course est créée sur ce devis
// précis : le prix affiché est celui de la course, et l'API refuse une seconde course sur le même
// devis (double envoi).
export async function ensureSavedQuote(draft: BookingDraft, deps: QuoteDeps): Promise<SavedQuote> {
  const stored = (deps.load ?? loadDraft)()
  const quoteId = stored ? stored.quoteId : draft.quoteId
  if (quoteId) {
    try {
      const existing = await deps.getQuoteById(quoteId)
      if (isReusableQuote(existing)) return existing
      // Devis déjà transformé en course (réponse de POST /bookings perdue, puis rechargement) :
      // pas de nouveau devis, donc pas de seconde course pour la même demande.
      if (existing.status === "converted") throw new QuoteAlreadyBookedError()
    } catch (err) {
      if (err instanceof QuoteAlreadyBookedError) throw err
      // Session perdue : la redirection vers la connexion est en cours.
      if (err instanceof ApiError && err.status === 401) throw err
      // Devis introuvable ou d'un autre compte : on en crée un nouveau.
    }
  }
  const quote = await deps.createSavedQuote({
    pickup_address: draft.pickup,
    pickup_lat: draft.pickupLat,
    pickup_lng: draft.pickupLng,
    delivery_address: draft.delivery,
    delivery_lat: draft.deliveryLat,
    delivery_lng: draft.deliveryLng,
    volume_m3: TRUCK_VOLUME[draft.truck],
    helpers_count: draft.handlers,
    truck_type: draft.truck,
  })
  // Brouillon relu après l'appel : une saisie faite entre-temps sur /booking (adresse de
  // facturation) n'est pas écrasée ; un brouillon effacé entre-temps (déconnexion) n'est pas recréé.
  const current = (deps.load ?? loadDraft)()
  if (current) (deps.save ?? saveDraft)({ ...current, quoteId: quote.id })
  return quote
}

// Oublie le devis enregistré du brouillon (devis expiré) : le prochain ensureSavedQuote en crée un.
export function forgetSavedQuote(
  draft: BookingDraft,
  load: () => BookingDraft | null = loadDraft,
  save: (draft: BookingDraft) => void = saveDraft,
): void {
  const { quoteId: _forgotten, ...rest } = load() ?? draft
  void _forgotten
  save(rest)
}

// 422 de POST /bookings « le devis est expiré ou inactif » (reconnu au texte : à mettre à jour si
// l'API change ce message).
export function isQuoteExpiredError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 422 && /devis est expiré/i.test(err.message)
}

// Message après le renouvellement d'un devis expiré : le client revoit le prix avant de valider.
export function quoteRenewedMessage(previousTtcCents: number | null, nextTtcCents: number | null): string {
  return previousTtcCents !== null && nextTtcCents !== null && previousTtcCents !== nextTtcCents
    ? "Votre devis avait expiré : le prix a été recalculé et a changé. Vérifiez-le ci-dessus, puis validez de nouveau."
    : "Votre devis avait expiré : il a été renouvelé. Vérifiez le prix ci-dessus, puis validez de nouveau."
}

// Corps de POST /bookings : le téléphone de contact et l'adresse de facturation partent dans le
// corps, jamais dans une URL. Adresse de facturation vide : champ absent, l'API retient alors
// l'adresse d'enlèvement (comme avant ce champ).
export function buildBookingBody(
  draft: Pick<BookingDraft, "comment">,
  quoteId: string,
  scheduledAt: string,
  phone: string,
  billingAddress: string = "",
): CreateBookingBody {
  const body: CreateBookingBody = {
    quote_id: quoteId,
    scheduled_at: scheduledAt,
    client_comment: draft.comment || undefined,
    contact_phone: phone,
  }
  const billing = billingAddress.trim()
  if (billing) body.billing_address = billing
  return body
}

// Page suivante : seule la référence technique de la course figure dans l'URL.
export function bookingNextUrl(booking: Pick<Booking, "id" | "status">): string {
  return booking.status === "confirmed"
    ? `/booking/confirmation?id=${booking.id}`
    : `/booking/payment?id=${booking.id}`
}

// Un devis expiré n'est renouvelé qu'une fois par page : un second 422 s'affiche comme une erreur.
export function canRenewQuote(err: unknown, alreadyRenewed: boolean): boolean {
  return !alreadyRenewed && isQuoteExpiredError(err)
}

// Résultat du renouvellement : le nouveau devis, ou null s'il n'a pas été obtenu. Une relecture
// en échec garde l'ancien devis dans ses données : seul un AUTRE devis, obtenu avec succès, compte.
export function renewedQuote<Q extends { id: string }>(
  previousId: string,
  result: { isSuccess: boolean; data?: Q },
): Q | null {
  return result.isSuccess && result.data && result.data.id !== previousId ? result.data : null
}

// Devis utilisable pour valider : jamais celui d'une lecture en échec (devis périmé gardé en cache).
export function usableQuote<Q>(query: { isError: boolean; data?: Q }): Q | undefined {
  return query.isError ? undefined : query.data
}

// Visiteur sans session sur /booking. Ancien lien (laissé passer par proxy.ts) : reprise de session
// d'abord (jeton d'accès expiré, session encore valide) ; sinon connexion. Jamais de donnée saisie.
export function bookingSessionUrl(fromLegacyLink: boolean): string {
  return fromLegacyLink ? "/session?redirect=%2Fbooking" : "/login?redirect=/booking"
}
