import type {
  AdminStats,
  Booking,
  BookingPhotos,
  BookingWithClient,
  CancellationResult,
  BookingsReport,
  Company,
  CompanyDetail,
  ConfirmSetupResult,
  CreatedCompany,
  CreateBookingBody,
  CreditNoteRetry,
  CreditNoteRetryResult,
  CreateQuoteBody,
  Driver,
  DriverCreated,
  DriverInvitation,
  EstimateBody,
  EstimateResult,
  HelpersSurcharge,
  InviteCompanyBody,
  PartnerApplyBody,
  AcceptInvitationBody,
  PartnerApplication,
  PaymentIntent,
  PaginatedBookings,
  PriceAdjustment,
  PriceAdjustmentAgreementBody,
  PriceAdjustmentBody,
  PriceAdjustmentCloseBody,
  PriceAdjustmentPreview,
  PriceAdjustmentWithdrawBody,
  PricingConfig,
  RefundResult,
  RegisterBody,
  SavedQuote,
  SetupIntentResponse,
  StripeActivationResult,
  StripeReconciliation,
  StripeRefundCreditNoteResult,
  TruckSurcharge,
  TruckType,
} from "@/lib/types"
import { safeRedirectPath } from "@/lib/safe-redirect"
import { ADDRESS_UNAVAILABLE_MESSAGE, addressQuery, parseGeocodeResponse, type AddressResult } from "@/lib/address-search"
import { reportFilename, reportPath, type ReportFilters, type ReportTarget } from "@/lib/bookings-report"
import { driverBookingsPath, type DriverBookingsCursor } from "@/lib/driver-bookings"
import type { ChangePasswordBody, ResetPasswordBody } from "@/lib/password"
import {
  parsePushConfig,
  parsePushDevice,
  parsePushTestResult,
  type PushConfig,
  type PushDevice,
  type PushSubscriptionBody,
} from "@/lib/push"

// Toutes les requêtes authentifiées passent par le proxy Next.js (/api/proxy).
// Le Route Handler lit le cookie httpOnly access_token côté serveur et injecte
// le header Authorization: Bearer — résout le problème cross-origin (3000 → 8080).
const PROXY_BASE = "/api/proxy"

// URL directe du backend — réservée aux routes publiques sans auth (ex: /quotes/estimate)
const PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    // Délai en secondes lu dans l'en-tête Retry-After (429), null s'il est absent
    public readonly retryAfter: number | null = null,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

// parseRetryAfter lit Retry-After : nombre de secondes ou date HTTP. null si absent ou illisible.
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null
  const v = value.trim()
  if (/^\d+$/.test(v)) return Number(v)
  const date = Date.parse(v)
  if (Number.isNaN(date)) return null
  return Math.max(0, Math.ceil((date - now) / 1000))
}

// Renouvellement de session (audit M5) : POST /api/auth/refresh repose access_token depuis le cookie
// refresh_token. Une seule tentative en vol : les requêtes qui échouent en parallèle attendent la même.
// unauthorized (401/403) : session finie → connexion. rateLimited (429, limite de la gateway par IP) et
// unavailable (5xx, réseau) : passagers → message, sans redirection (le formulaire en cours est gardé).
export type RefreshResult =
  | { kind: "ok" }
  | { kind: "unauthorized" }
  | { kind: "rateLimited"; retryAfter: number | null }
  | { kind: "unavailable" }

let refreshInFlight: Promise<RefreshResult> | null = null

export function refreshSession(): Promise<RefreshResult> {
  if (!refreshInFlight) {
    refreshInFlight = fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin" })
      .then((res): RefreshResult => {
        if (res.ok) return { kind: "ok" }
        if (res.status === 401 || res.status === 403) return { kind: "unauthorized" }
        if (res.status === 429) return { kind: "rateLimited", retryAfter: parseRetryAfter(res.headers.get("retry-after")) }
        return { kind: "unavailable" }
      })
      .catch((): RefreshResult => ({ kind: "unavailable" }))
      .finally(() => {
        refreshInFlight = null
      })
  }
  return refreshInFlight
}

// Message affiché quand le renouvellement échoue pour une raison passagère
export function refreshErrorMessage(result: { kind: "rateLimited"; retryAfter: number | null } | { kind: "unavailable" }): string {
  if (result.kind === "unavailable") return "Service momentanément indisponible, réessayez."
  return result.retryAfter !== null && result.retryAfter > 0
    ? `Trop de demandes en ce moment, réessayez dans ${result.retryAfter} s.`
    : "Trop de demandes en ce moment, réessayez dans quelques instants."
}

// Valeur d'un cookie non httpOnly (user_role) dans une chaîne document.cookie
function cookieValue(cookieString: string, name: string): string | null {
  for (const part of cookieString.split(";")) {
    const [k, ...v] = part.trim().split("=")
    if (k === name) return v.join("=")
  }
  return null
}

function homeForRole(role: string | null): string {
  if (role === "admin") return "/admin/dashboard"
  if (role === "driver") return "/driver/dashboard"
  return "/dashboard"
}

const readDocumentCookies = (): string => (typeof document !== "undefined" ? document.cookie : "")

export type ResumeResult =
  | { kind: "navigate"; to: string }
  | { kind: "retry"; message: string; retryAfter: number | null; loginUrl: string }
  | { kind: "stopped"; loginUrl: string }

// Page /session (redirection de proxy.ts sans access_token) : que faire après une tentative de refresh.
// - succès ET cookie user_role visible (posé avec access_token) → page demandée, ou accueil du rôle ;
//   cookie absent (non enregistré) → connexion, jamais de retour vers la page protégée (boucle) ;
// - session refusée → connexion ; 429 / indisponible → message et nouvel essai (pas de redirection).
// recentAttempt : des renouvellements viennent déjà de réussir (gardes de lib/session-resume.ts)
// → arrêt sur /session (message + « Se connecter »), aucun appel ni navigation (pas de boucle).
function clearDocumentRoleCookie(): void {
  if (typeof document === "undefined") return
  document.cookie = "user_role=; path=/; max-age=0"
}

export async function resumeSession(
  rawRedirect: string | null,
  recentAttempt = false,
  readCookies: () => string = readDocumentCookies,
  clearRoleCookie: () => void = clearDocumentRoleCookie,
): Promise<ResumeResult> {
  const asked = safeRedirectPath(rawRedirect)
  const loginUrl = (to: string | null) => (to ? `/login?redirect=${encodeURIComponent(to)}` : "/login")
  if (recentAttempt) return { kind: "stopped", loginUrl: loginUrl(asked) }
  // Un ancien user_role resté dans le navigateur ne doit pas faire croire que le refresh a
  // posé ses cookies : on l'efface d'abord, sa présence ensuite prouve l'enregistrement.
  clearRoleCookie()
  const result = await refreshSession()
  if (result.kind === "ok") {
    const role = cookieValue(readCookies(), "user_role")
    if (!role) return { kind: "navigate", to: loginUrl(asked) }
    return { kind: "navigate", to: asked ?? homeForRole(role) }
  }
  if (result.kind === "unauthorized") return { kind: "navigate", to: loginUrl(asked) }
  return {
    kind: "retry",
    message: refreshErrorMessage(result),
    retryAfter: result.kind === "rateLimited" ? result.retryAfter : null,
    loginUrl: loginUrl(asked),
  }
}

// Un corps ReadableStream est consommé au premier envoi : il ne peut pas être rejoué.
// Chaîne, Blob/File (photos), ArrayBuffer, FormData et URLSearchParams sont relus à chaque envoi.
export function isReplayableBody(body: BodyInit | null | undefined): boolean {
  return !(typeof ReadableStream !== "undefined" && body instanceof ReadableStream)
}

function redirectToLogin(): void {
  if (typeof window !== "undefined") {
    window.location.href = `/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`
  }
}

// Envoie la requête ; sur 401, un seul renouvellement de session puis un seul rejeu. Jamais de boucle :
// un 401 après rejeu, ou un refresh refusé (401/403), redirige vers la connexion. Refresh en 429 ou
// indisponible : ApiError 429 / 503 avec message, sans redirection (l'utilisateur garde sa saisie).
async function fetchWithRefresh(url: string, init: RequestInit, body: BodyInit | null | undefined): Promise<Response> {
  let res = await fetch(url, init)
  if (res.status === 401 && isReplayableBody(body)) {
    const refreshed = await refreshSession()
    if (refreshed.kind === "ok") res = await fetch(url, init)
    else if (refreshed.kind === "rateLimited") throw new ApiError(429, refreshErrorMessage(refreshed), refreshed.retryAfter)
    else if (refreshed.kind === "unavailable") throw new ApiError(503, refreshErrorMessage(refreshed))
  }
  if (res.status === 401) {
    redirectToLogin()
    throw new ApiError(401, "Non autorisé")
  }
  return res
}

// apiResponse exécute la requête via le proxy et lève ApiError sur tout statut non 2xx.
// Retourne la Response brute pour les appels dont le code 2xx a un sens métier (202 vs 204).
async function apiResponse(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const url = `${PROXY_BASE}${path}`

  const res = await fetchWithRefresh(url, {
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
    ...init,
  }, init?.body)

  if (!res.ok) {
    let message = res.statusText
    try {
      const body = (await res.json()) as { error?: string; message?: string }
      if (body.error) message = body.error
      else if (body.message) message = body.message
    } catch {
      // ignore parse error
    }
    throw new ApiError(res.status, message, parseRetryAfter(res.headers.get("retry-after")))
  }

  return res
}

async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await apiResponse(path, init)
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

// ── Recherche d'adresse (BAN, par l'API) ──────────────────────────────────────

// POST /geocode/completion — public, appel direct à la gateway comme
// /quotes/estimate (IP du visiteur pour sa limite). Texte dans le corps, jamais dans l'URL.
// Erreurs : ApiError 422 (texte refusé), 429 (limite, retryAfter), 503 (API ou Géoplateforme
// indisponible, réseau, réponse hors contrat). Annulation (signal) : AbortError propagée.
async function geocodeRequest(kind: "completion", text: string, signal?: AbortSignal): Promise<AddressResult[]> {
  let res: Response
  try {
    res = await fetch(`${PUBLIC_API_URL}/geocode/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      credentials: "omit",
      signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err
    throw new ApiError(503, ADDRESS_UNAVAILABLE_MESSAGE)
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    const status = res.status === 422 || res.status === 429 ? res.status : 503
    throw new ApiError(status, data.error ?? res.statusText, parseRetryAfter(res.headers.get("retry-after")))
  }
  const results = parseGeocodeResponse(await res.json().catch(() => null))
  if (!results) throw new ApiError(503, ADDRESS_UNAVAILABLE_MESSAGE)
  return results
}

// Jusqu'à 5 suggestions pour l'autocomplétion ; [] si le texte est hors bornes (aucune requête).
export function searchAddresses(query: string, signal?: AbortSignal): Promise<AddressResult[]> {
  const q = addressQuery(query)
  if (!q) return Promise.resolve([])
  return geocodeRequest("completion", q, signal)
}

// ── Devis ─────────────────────────────────────────────────────────────────────

// POST /quotes/estimate — public, pas de JWT → appel direct, pas de proxy
export async function getQuoteEstimate(body: EstimateBody): Promise<EstimateResult> {
  const res = await fetch(`${PUBLIC_API_URL}/quotes/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(res.status, data.error ?? res.statusText)
  }
  return res.json() as Promise<EstimateResult>
}

// POST /quotes/ — authentifié
export function createSavedQuote(body: CreateQuoteBody): Promise<SavedQuote> {
  return apiFetch<SavedQuote>("/quotes", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function getQuoteById(id: string): Promise<SavedQuote> {
  return apiFetch<SavedQuote>(`/quotes/${id}`)
}

// ── Réservations ──────────────────────────────────────────────────────────────

// POST /bookings — authentifié
export function createBooking(body: CreateBookingBody): Promise<Booking> {
  return apiFetch<Booking>("/bookings", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function getMyBookings(): Promise<Booking[]> {
  return apiFetch<Booking[]>("/bookings/me")
}

// PUT /bookings/{id}/address — modifie les adresses et recalcule le prix
// Bloque côté serveur si la date est passée ou le statut non modifiable.
export function updateBookingAddress(
  id: string,
  body: {
    pickup_address?: string
    pickup_lat?: number
    pickup_lng?: number
    delivery_address?: string
    delivery_lat?: number
    delivery_lng?: number
  },
): Promise<Booking> {
  return apiFetch<Booking>(`/bookings/${id}/address`, {
    method: "PUT",
    body: JSON.stringify(body),
  })
}

export function getBookingById(id: string): Promise<Booking> {
  return apiFetch<Booking>(`/bookings/${id}`)
}

// POST /bookings/{id}/cancel — annulation par le client (JWT requis, propriétaire uniquement)
export function cancelBooking(id: string): Promise<CancellationResult> {
  return apiFetch<CancellationResult>(`/bookings/${id}/cancel`, { method: "POST" })
}

// ── Admin ─────────────────────────────────────────────────────────────────────

// GET /admin/bookings — retourne un format paginé
// Paramètres :
//   status : filtre par statut ("pending_review" | "confirmed" | "cancelled" | …)
//   date   : filtre par date de course ("today" ou "YYYY-MM-DD")
//   page, limit : pagination (défaut 1, 20)
//   toRefund : true → seulement les courses « à rembourser » (to_refund=true, annulées comprises)
// Sans status, les réservations cancelled et payment_failed sont exclues (active_only).
export function getAdminBookings(
  status?: string,
  date?: string,
  page = 1,
  limit = 20,
  toRefund = false,
): Promise<PaginatedBookings> {
  const params = new URLSearchParams()
  if (status) params.set("status", status)
  if (date) params.set("date", date)
  if (toRefund) params.set("to_refund", "true")
  params.set("page", String(page))
  params.set("limit", String(limit))
  return apiFetch<PaginatedBookings>(`/admin/bookings?${params.toString()}`)
}

export function getAdminStats(): Promise<AdminStats> {
  return apiFetch<AdminStats>("/admin/stats")
}

export function updateBookingPrice(id: string, priceHT: number): Promise<BookingWithClient> {
  return apiFetch<BookingWithClient>(`/admin/bookings/${id}/price`, {
    method: "PUT",
    body: JSON.stringify({ price_ht: priceHT }),
  })
}

// ── Admin — ajustement du prix d'une course payée ─────────────────────────────

// GET /admin/bookings/{id}/price-adjustments/preview — montants TTC débités ou remboursés (409/422 : refus)
export function previewPriceAdjustment(
  id: string,
  newPriceHT: number,
  signal?: AbortSignal,
): Promise<PriceAdjustmentPreview> {
  const params = new URLSearchParams({ new_price_ht: String(newPriceHT) })
  return apiFetch<PriceAdjustmentPreview>(
    `/admin/bookings/${id}/price-adjustments/preview?${params.toString()}`,
    { signal },
  )
}

// POST /admin/bookings/{id}/price-adjustments — 402 débit refusé (rien émis), 409/422 refus,
// 503 résultat incertain : renvoyer le même request_id (l'API rend alors le même ajustement).
export function createPriceAdjustment(
  id: string,
  body: PriceAdjustmentBody,
): Promise<{ adjustment: PriceAdjustment }> {
  return apiFetch<{ adjustment: PriceAdjustment }>(`/admin/bookings/${id}/price-adjustments`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// GET /admin/bookings/{id}/price-adjustments — historique des ajustements de la course
export function getPriceAdjustments(id: string): Promise<{ adjustments: PriceAdjustment[] }> {
  return apiFetch<{ adjustments: PriceAdjustment[] }>(`/admin/bookings/${id}/price-adjustments`)
}

// POST /admin/bookings/{id}/price-adjustments/{adjustment_id}/close — clôture d'une ligne bloquée après
// vérification dans Stripe (aucun appel Stripe côté API). 409 non clôturable, 422 saisie invalide.
export function closePriceAdjustment(
  bookingId: string,
  adjustmentId: string,
  body: PriceAdjustmentCloseBody,
): Promise<{ adjustment: PriceAdjustment }> {
  return apiFetch<{ adjustment: PriceAdjustment }>(
    `/admin/bookings/${bookingId}/price-adjustments/${adjustmentId}/close`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

// POST /admin/bookings/{id}/price-adjustments/{adjustment_id}/agreement — accord du client sur une hausse
// proposée (e-mail parti), puis débit du complément. Mêmes réponses que la création (402 refus, 503 incertain :
// renvoyer le même accord) ; 409 proposition qui n'attend plus, e-mail pas encore parti ; 422 saisie invalide.
export function recordPriceIncreaseAgreement(
  bookingId: string,
  adjustmentId: string,
  body: PriceAdjustmentAgreementBody,
): Promise<{ adjustment: PriceAdjustment }> {
  return apiFetch<{ adjustment: PriceAdjustment }>(
    `/admin/bookings/${bookingId}/price-adjustments/${adjustmentId}/agreement`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

// POST /admin/bookings/{id}/price-adjustments/{adjustment_id}/withdraw — abandon d'une hausse proposée (refus du
// client) : rien n'est débité, e-mail au client. 409 si la proposition n'attend plus d'accord.
export function withdrawPriceIncrease(
  bookingId: string,
  adjustmentId: string,
  body: PriceAdjustmentWithdrawBody,
): Promise<{ adjustment: PriceAdjustment }> {
  return apiFetch<{ adjustment: PriceAdjustment }>(
    `/admin/bookings/${bookingId}/price-adjustments/${adjustmentId}/withdraw`,
    { method: "POST", body: JSON.stringify(body) },
  )
}

// PUT /admin/bookings/{id}/confirm — 204 sans corps.
// 409 : pas en attente de validation, refus en cours, ou remboursement intégral / à vérifier.
export function confirmBooking(id: string): Promise<void> {
  return apiFetch<void>(`/admin/bookings/${id}/confirm`, {
    method: "PUT",
  })
}

// POST /admin/bookings/{id}/refund — déclenche un remboursement Stripe. request_id (UUID) : clé de la
// demande ; un second envoi de la même clé ne rembourse pas une seconde fois (lib/refund.ts).
export function adminRefund(
  bookingId: string,
  body: { amount_cents: number; reason: string; request_id: string },
): Promise<RefundResult> {
  return apiFetch<RefundResult>(`/admin/bookings/${bookingId}/refund`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// PUT /admin/bookings/{id}/billing-address — adresse de facturation (null : effacement). Réponse : la
// course, ou { updated: true } si l'API n'a pas pu la relire (updatedBooking, lib/admin-billing-address.ts).
export function updateBillingAddress(
  id: string,
  body: { billing_address: string | null },
): Promise<BookingWithClient | { updated: true }> {
  return apiFetch<BookingWithClient | { updated: true }>(`/admin/bookings/${id}/billing-address`, {
    method: "PUT",
    body: JSON.stringify(body),
  })
}

// PUT /admin/bookings/{id}/schedule — modifie la date de la course
// 422 si la date est passée, 409 si la course est terminée ou annulée
export function updateBookingSchedule(
  id: string,
  scheduledAt: string,
): Promise<BookingWithClient> {
  return apiFetch<BookingWithClient>(`/admin/bookings/${id}/schedule`, {
    method: "PUT",
    body: JSON.stringify({ scheduled_at: scheduledAt }),
  })
}

// POST /admin/bookings/{id}/cancel — annule un booking bloqué en awaiting_payment (aucun paiement capturé)
export function cancelUnpaidBooking(id: string): Promise<void> {
  return apiFetch<void>(`/admin/bookings/${id}/cancel`, { method: "POST" })
}

// POST /admin/bookings/{id}/cancel-paid — annule une course payée non B2B (confirmed / assigned) SANS la
// rembourser : elle devient « à rembourser ». Motif facultatif (≤ 500 caractères), envoyé au client dans
// le mail, stocké nulle part. 200 → la course relue. 409 message français, 404 course introuvable.
export function cancelPaidBooking(id: string, reason: string): Promise<BookingWithClient> {
  return apiFetch<BookingWithClient>(`/admin/bookings/${id}/cancel-paid`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  })
}

// POST /admin/bookings/{id}/reject — refuse un booking payé en pending_review (remboursement Stripe intégral)
export function rejectBooking(id: string): Promise<void> {
  return apiFetch<void>(`/admin/bookings/${id}/reject`, { method: "POST" })
}

// POST /admin/invoices/{id}/send — envoie la facture par email au client
export function sendInvoice(invoiceId: string): Promise<{ status: string }> {
  return apiFetch<{ status: string }>(`/admin/invoices/${invoiceId}/send`, {
    method: "POST",
  })
}

// ── Admin — avoirs à émettre ──────────────────────────────────────────────────

// GET /admin/credit-note-retries — remboursements dont l'avoir reste à émettre
export function getCreditNoteRetries(): Promise<CreditNoteRetry[]> {
  return apiFetch<CreditNoteRetry[]>("/admin/credit-note-retries")
}

// POST /admin/credit-note-retries/{refund_key}/retry
// 201 → avoir émis et envoyé (created: true), 200 → déjà émis (created: false).
// Erreurs : 404 plus rien à émettre, 409 vérification Stripe requise, 422 aucune facture d'origine.
export function retryCreditNote(
  refundKey: string,
  confirmedInStripe: boolean,
): Promise<CreditNoteRetryResult> {
  return apiFetch<CreditNoteRetryResult>(
    `/admin/credit-note-retries/${encodeURIComponent(refundKey)}/retry`,
    {
      method: "POST",
      body: JSON.stringify({ confirmed_in_stripe: confirmedInStripe }),
    },
  )
}

// ── Admin — rapprochement Stripe ──────────────────────────────────────────────

// GET /admin/stripe-reconciliation?days=N — remboursements Stripe sans avoir (lecture seule de Stripe).
export function getStripeReconciliation(days: number): Promise<StripeReconciliation> {
  return apiFetch<StripeReconciliation>(`/admin/stripe-reconciliation?days=${encodeURIComponent(String(days))}`)
}

// POST /admin/stripe-reconciliation/{re_…}/credit-note — envoyé après la seconde confirmation.
// 201 → avoir émis et envoyé (created: true), 200 → déjà émis (created: false, rien renvoyé).
export function issueStripeRefundCreditNote(refundId: string): Promise<StripeRefundCreditNoteResult> {
  return apiFetch<StripeRefundCreditNoteResult>(
    `/admin/stripe-reconciliation/${encodeURIComponent(refundId)}/credit-note`,
    { method: "POST", body: JSON.stringify({ confirmed_in_stripe: true }) },
  )
}

// POST /admin/stripe-reconciliation/activate — envoyé après la seconde confirmation. Pose la date
// de mise en service une seule fois (201) ; déjà posée → 200, jamais déplacée.
export function activateStripeAutoCreditNotes(): Promise<StripeActivationResult> {
  return apiFetch<StripeActivationResult>("/admin/stripe-reconciliation/activate", {
    method: "POST",
    body: JSON.stringify({ confirmed: true }),
  })
}

// ── Admin — notifications push (contrat /admin/push/*) ───────────────────────

// Réponse 2xx hors contrat : traitée comme une panne (message de repli de l'écran).
function unexpectedPushResponse(): ApiError {
  return new ApiError(502, "Réponse inattendue")
}

// GET /admin/push/vapid-public-key → { enabled, public_key, events: [{ code, label }] }
export async function getPushConfig(): Promise<PushConfig> {
  const config = parsePushConfig(await apiFetch<unknown>("/admin/push/vapid-public-key"))
  if (!config) throw unexpectedPushResponse()
  return config
}

// POST /admin/push/subscriptions — enregistre ou met à jour CET appareil (clé : endpoint), renvoie
// son id. 201/200 → Abonnement ; 409 plus de 20 appareils ; 422 validation ; 503 push désactivée.
export async function registerPushDevice(body: PushSubscriptionBody): Promise<PushDevice> {
  const device = parsePushDevice(
    await apiFetch<unknown>("/admin/push/subscriptions", { method: "POST", body: JSON.stringify(body) }),
  )
  if (!device) throw unexpectedPushResponse()
  return device
}

// PUT /admin/push/subscriptions/{id}/events
export async function updatePushEvents(id: string, events: string[]): Promise<PushDevice> {
  const device = parsePushDevice(
    await apiFetch<unknown>(`/admin/push/subscriptions/${encodeURIComponent(id)}/events`, {
      method: "PUT",
      body: JSON.stringify({ events }),
    }),
  )
  if (!device) throw unexpectedPushResponse()
  return device
}

// DELETE /admin/push/subscriptions/{id} — 204.
export function deletePushDevice(id: string): Promise<void> {
  return apiFetch<void>(`/admin/push/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" })
}

// POST /admin/push/subscriptions/{id}/test — envoi direct à cet appareil. 410 : abonnement supprimé
// par l'API (à refaire) ; 502 : service push injoignable ou refus.
export async function sendPushTest(id: string): Promise<PushDevice> {
  const device = parsePushTestResult(
    await apiFetch<unknown>(`/admin/push/subscriptions/${encodeURIComponent(id)}/test`, { method: "POST" }),
  )
  if (!device) throw unexpectedPushResponse()
  return device
}

// ── Admin — entreprises B2B ───────────────────────────────────────────────────

// GET /admin/companies
export function getAdminCompanies(): Promise<Company[]> {
  return apiFetch<Company[]>("/admin/companies")
}

// GET /admin/companies/{id} — fiche de l'entreprise (page /admin/companies/[id])
export function getAdminCompany(id: string): Promise<CompanyDetail> {
  return apiFetch<CompanyDetail>(`/admin/companies/${encodeURIComponent(id)}`)
}

// Relevé des courses : GET /admin/companies/{id}/bookings-report (vue admin) ou /b2b/bookings-report
// (vue company, entreprise déduite du compte connecté). 404 entreprise inconnue, 403 compte sans
// entreprise, 422 période invalide ou de plus de 366 jours.
export function getBookingsReport(target: ReportTarget, filters: ReportFilters): Promise<BookingsReport> {
  return apiFetch<BookingsReport>(reportPath(target, "json", filters))
}

// Export xlsx ou pdf du relevé : fichier binaire relayé par /api/proxy (Content-Disposition compris).
// Bypass apiFetch : pas de Content-Type JSON imposé, corps lu en Blob. Nom repris de l'en-tête.
export async function downloadBookingsReport(
  target: ReportTarget,
  filters: ReportFilters,
  format: "xlsx" | "pdf",
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetchWithRefresh(`${PROXY_BASE}${reportPath(target, format, filters)}`, {}, undefined)
  if (!res.ok) {
    let message = res.statusText
    try {
      const body = (await res.json()) as { error?: string; message?: string }
      if (body.error) message = body.error
      else if (body.message) message = body.message
    } catch { /* ignore */ }
    throw new ApiError(res.status, message, parseRetryAfter(res.headers.get("retry-after")))
  }
  return {
    blob: await res.blob(),
    filename: reportFilename(res.headers.get("content-disposition"), filters, format),
  }
}

// POST /admin/companies — crée une entreprise. L'API ne lit que name (siret et contact_phone
// optionnels, non utilisés ici) : l'email du contact est celui de l'invitation.
export function createCompany(body: { name: string }): Promise<CreatedCompany> {
  return apiFetch<CreatedCompany>("/admin/companies", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// POST /admin/companies/{id}/invite — crée le compte du contact (inactif) et envoie le lien
// /accept-invitation. 409 email déjà utilisé (compte actif, autre rôle ou autre entreprise),
// 422 champ manquant ou trop long, 429 + Retry-After si ce même email non activé vient d'être invité.
export function inviteCompany(id: string, body: InviteCompanyBody): Promise<void> {
  return apiFetch<void>(`/admin/companies/${encodeURIComponent(id)}/invite`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// POST /admin/companies/{id}/resend-invitation — compte entreprise non activé : nouveau lien
// (l'ancien ne fonctionne plus). 409 si activé ou sans invitation, 429 + Retry-After (1 / 5 min, 5 / 24 h).
export function resendCompanyInvitation(id: string): Promise<void> {
  return apiFetch<void>(`/admin/companies/${encodeURIComponent(id)}/resend-invitation`, { method: "POST" })
}

// ── Admin — chauffeurs & partenaires ─────────────────────────────────────────

// GET /admin/drivers — liste des chauffeurs actifs
export function getAdminDrivers(): Promise<Driver[]> {
  return apiFetch<Driver[]>("/admin/drivers")
}

// POST /admin/drivers — crée un compte chauffeur CDI inactif et lui envoie une invitation par
// e-mail (201, sans mot de passe ; invitation_sent indique si le mail est parti)
export function createDriver(body: {
  email: string
  first_name: string
  last_name: string
  phone: string
}): Promise<DriverCreated> {
  return apiFetch<DriverCreated>("/admin/drivers", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// PUT /admin/drivers/{id} — met à jour les informations d'un chauffeur
export function updateDriver(
  id: string,
  body: { first_name: string; last_name: string; email: string; phone: string },
): Promise<Driver> {
  return apiFetch<Driver>(`/admin/drivers/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  })
}

// DELETE /admin/drivers/{id} — désactive un chauffeur (soft-delete)
export function deactivateDriver(id: string): Promise<void> {
  return apiFetch<void>(`/admin/drivers/${id}`, { method: "DELETE" })
}

// PUT /admin/bookings/{id}/assign — assigne un chauffeur à une course confirmée, ou change le
// chauffeur d'une course assignée. Retourne 409 si la course n'est ni confirmée ni assignée.
// Réponse : la course seule (sans client, paiement ni chauffeur) — ne pas l'écrire dans le
// cache de la liste admin, la recharger (refreshAfterAssign).
export function assignDriver(bookingId: string, driverId: string): Promise<Booking> {
  return apiFetch<Booking>(`/admin/bookings/${bookingId}/assign`, {
    method: "PUT",
    body: JSON.stringify({ driver_id: driverId }),
  })
}

// DELETE /admin/bookings/{id}/assign — retire le chauffeur d'une course assignée (204) : elle
// redevient confirmée sans chauffeur. 409 si la course n'est pas assignée.
export function unassignDriver(bookingId: string): Promise<void> {
  return apiFetch<void>(`/admin/bookings/${bookingId}/assign`, { method: "DELETE" })
}

// GET /admin/partners?status=xxx — candidatures partenaires (status optionnel)
export function getAdminPartners(status?: string): Promise<PartnerApplication[]> {
  const path = status
    ? `/admin/partners?status=${encodeURIComponent(status)}`
    : "/admin/partners"
  return apiFetch<PartnerApplication[]>(path)
}

// PUT /admin/partners/{id}/approve
export function approvePartner(id: string): Promise<PartnerApplication> {
  return apiFetch<PartnerApplication>(`/admin/partners/${id}/approve`, { method: "PUT" })
}

// PUT /admin/partners/{id}/reject
export function rejectPartner(id: string): Promise<PartnerApplication> {
  return apiFetch<PartnerApplication>(`/admin/partners/${id}/reject`, { method: "PUT" })
}

// GET /admin/drivers/invitations — chauffeurs invités qui n'ont pas encore activé leur compte
export function getDriverInvitations(): Promise<DriverInvitation[]> {
  return apiFetch<DriverInvitation[]>("/admin/drivers/invitations")
}

// POST /admin/drivers/{id}/resend-invitation — nouveau lien (l'ancien ne marche plus).
// 409 si le compte est actif ou désactivé, 429 + Retry-After (1 / 5 min, 5 / 24 h).
export function resendDriverInvitation(id: string): Promise<void> {
  return apiFetch<void>(`/admin/drivers/${encodeURIComponent(id)}/resend-invitation`, { method: "POST" })
}

// POST /admin/partners/{id}/resend-link — candidature pending : renvoie le mail avec le lien
// d'envoi des documents. 409 si déjà traitée, 429 + Retry-After (1 / 5 min, 5 / 24 h).
export function resendPartnerLink(id: string): Promise<void> {
  return apiFetch<void>(`/admin/partners/${encodeURIComponent(id)}/resend-link`, { method: "POST" })
}

// GET /admin/partners/{id}/documents/{doc_type}
// Retourne une URL signée valide 15 min pour consulter un document légal.
// Ne jamais stocker l'URL retournée — elle expire.
export async function getPartnerDocumentUrl(
  applicationId: string,
  docType: "kbis" | "licence_mere" | "rcp" | "urssaf",
): Promise<string> {
  const data = await apiFetch<{ url: string; expires_in: number }>(
    `/admin/partners/${applicationId}/documents/${docType}`,
  )
  return data.url
}

// ── Chauffeur ─────────────────────────────────────────────────────────────────

// GET /driver/bookings/mine — une page des courses assignées au chauffeur connecté
// (lib/driver-bookings.ts) ; sans curseur : la première page.
export function getDriverMyBookings(cursor?: DriverBookingsCursor | null): Promise<Booking[]> {
  return apiFetch<Booking[]>(driverBookingsPath(cursor))
}

// POST /driver/bookings/{id}/photos/{phase} — corps brut (le fichier lui-même), max 8 Mo.
// L'API exige Content-Type image/* et Content-Length (posé par le navigateur) : pas de multipart.
// Bypass apiFetch : Content-Type ne doit pas être forcé à application/json.
export async function uploadBookingPhoto(
  bookingId: string,
  phase: "before" | "after",
  file: File,
): Promise<void> {
  // File (Blob) : relu à chaque envoi, donc rejouable après renouvellement de session
  const res = await fetchWithRefresh(`${PROXY_BASE}/driver/bookings/${bookingId}/photos/${phase}`, {
    method: "POST",
    // Type vide (certains navigateurs mobiles) : image/jpeg, format de stockage de l'API
    headers: { "Content-Type": file.type || "image/jpeg" },
    body: file,
  }, file)
  if (!res.ok) {
    let message = res.statusText
    try {
      const body = (await res.json()) as { error?: string; message?: string }
      if (body.error) message = body.error
      else if (body.message) message = body.message
    } catch { /* ignore */ }
    throw new ApiError(res.status, message)
  }
}

// Réponse de GET …/photos : { before: [{ id, phase, url, uploaded_by, uploaded_at }], after: […] }
type BookingPhotoDTO = { url?: string | null }
type BookingPhotosDTO = {
  before?: BookingPhotoDTO[] | null
  after?: BookingPhotoDTO[] | null
}

// toBookingPhotos ne garde que les URLs signées, dans l'ordre renvoyé par l'API.
export function toBookingPhotos(raw: BookingPhotosDTO | null | undefined): BookingPhotos {
  const urls = (list?: BookingPhotoDTO[] | null): string[] =>
    (list ?? []).flatMap((p) => (typeof p?.url === "string" && p.url !== "" ? [p.url] : []))
  return { before: urls(raw?.before), after: urls(raw?.after) }
}

// GET /driver/bookings/{id}/photos — URLs signées 1h
export async function getDriverBookingPhotos(bookingId: string): Promise<BookingPhotos> {
  return toBookingPhotos(await apiFetch<BookingPhotosDTO>(`/driver/bookings/${bookingId}/photos`))
}

// POST /driver/bookings/{id}/complete — le chauffeur marque la course comme terminée (204)
export function completeBooking(id: string): Promise<void> {
  return apiFetch<void>(`/driver/bookings/${id}/complete`, { method: "POST" })
}

// GET /admin/bookings/{id}/photos — URLs signées 15 min
export async function getAdminBookingPhotos(bookingId: string): Promise<BookingPhotos> {
  return toBookingPhotos(await apiFetch<BookingPhotosDTO>(`/admin/bookings/${bookingId}/photos`))
}

// Photos d'une course du relevé : `photos.admin_url` (chemin de l'API admin, ex. /admin/bookings/{id}/photos,
// validé par photosApiPath). Même réponse que GET /admin/bookings/{id}/photos : URLs signées 15 min.
export async function getReportPhotos(adminPath: string): Promise<BookingPhotos> {
  return toBookingPhotos(await apiFetch<BookingPhotosDTO>(adminPath))
}

// ── Auth (via Route Handler Next.js) ─────────────────────────────────────────

// Passe par /api/auth/login (Route Handler).
// Le serveur pose les cookies httpOnly et retourne 200 JSON { redirect_to: "/path" }.
// On évite le 302 qui ferait suivre fetch() vers l'origine interne du conteneur.
export async function login(
  email: string,
  password: string,
  redirectTo?: string,
): Promise<{ redirect_to: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, ...(redirectTo ? { redirect: redirectTo } : {}) }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(res.status, body.error ?? "Identifiants invalides")
  }
  return res.json() as Promise<{ redirect_to: string }>
}

export async function logout(): Promise<void> {
  // access_token est httpOnly — seul le Route Handler peut l'effacer côté serveur.
  // user_role est effacé par le même Route Handler.
  await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => {})
}

// Réponse 201 : email_verified vaut false pour un nouveau client (absent avant l'API de vérification)
export function register(body: RegisterBody): Promise<{ email_verified?: boolean }> {
  return apiFetch<{ email_verified?: boolean }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// POST /auth/accept-invitation — public, active un compte B2B depuis un token d'invitation
export function acceptInvitation(body: AcceptInvitationBody): Promise<void> {
  return apiFetch<void>("/auth/accept-invitation", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// GET /auth/verify-email?token=… — public ; via le proxy (même origine, pas de CSP à ouvrir).
// 200 { status: "verified" }, 400 jeton absent, 422 jeton invalide, expiré ou déjà utilisé.
export function verifyEmail(token: string): Promise<{ status: string }> {
  return apiFetch<{ status: string }>(
    `/auth/verify-email?token=${encodeURIComponent(token)}`,
    { cache: "no-store" },
  )
}

// POST /auth/resend-verification — protégé JWT. 200 { status: "sent" }, 429 avec Retry-After.
export function resendVerification(): Promise<{ status: string }> {
  return apiFetch<{ status: string }>("/auth/resend-verification", {
    method: "POST",
  })
}

// ── Mot de passe ──────────────────────────────────────────────────────────────

// POST /auth/forgot-password — public, via le proxy (IP du visiteur pour la limite de la gateway).
// 202 que le compte existe ou non ; 422 email mal formé ; 429 limite (Retry-After).
export async function requestPasswordReset(email: string): Promise<void> {
  // Réponse 202 sans contenu utile : non lue
  await apiResponse("/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
    cache: "no-store",
  })
}

// POST /auth/reset-password — public, via le proxy. Jeton dans le corps, jamais dans l'URL.
// 200 ; 422 jeton invalide, expiré ou déjà utilisé, ou mot de passe hors règles ; 429.
export async function resetPassword(body: ResetPasswordBody): Promise<void> {
  await apiResponse("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  })
}

// POST /api/auth/change-password (Route Handler : il repose les cookies de la nouvelle session,
// les autres sessions du compte étant révoquées). 401 → un renouvellement puis un rejeu, comme
// les autres appels ; 403 ancien mot de passe faux ; 409 ; 422 ; 429.
// Résultat : relogin = true si le mot de passe est changé mais qu'aucune nouvelle session n'a été
// ouverte (cookies effacés) : renvoyer vers la connexion.
export async function changePassword(body: ChangePasswordBody): Promise<{ relogin: boolean }> {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
  }
  const res = await fetchWithRefresh("/api/auth/change-password", init, init.body)
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(res.status, data.error ?? res.statusText, parseRetryAfter(res.headers.get("retry-after")))
  }
  const data = (await res.json().catch(() => null)) as { relogin?: unknown } | null
  return { relogin: data?.relogin === true }
}

// ── Partenaires ───────────────────────────────────────────────────────────────

// POST /partners — public — retourne l'application créée (id nécessaire pour les uploads)
// et le jeton du lien d'envoi (upload_token, absent d'une API antérieure au jeton).
export function registerPartner(body: PartnerApplyBody): Promise<PartnerApplication & { upload_token?: string }> {
  return apiFetch<PartnerApplication & { upload_token?: string }>("/partners", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// En-têtes de l'upload : le jeton du lien seulement s'il est connu. Sans jeton, l'en-tête est
// omis (une API antérieure au jeton accepte alors l'upload ; l'API actuelle répond 401).
export function partnerUploadHeaders(contentType: string, uploadToken: string | null): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": contentType }
  if (uploadToken) headers["X-Upload-Token"] = uploadToken
  return headers
}

// POST /partners/{id}/documents/{doc_type}
// Appel direct (pas via proxy) — l'applicant n'est pas authentifié. Jeton du lien dans l'en-tête
// X-Upload-Token (autorisé par le CORS de la gateway), jamais dans l'URL.
// Le backend accepte le corps brut ; Content-Length est posé automatiquement par le navigateur.
export async function uploadPartnerDocument(
  partnerId: string,
  docType: "kbis" | "licence_mere" | "rcp" | "urssaf",
  file: File,
  uploadToken: string | null,
): Promise<void> {
  const res = await fetch(
    `${PUBLIC_API_URL}/partners/${partnerId}/documents/${docType}`,
    {
      method: "POST",
      headers: partnerUploadHeaders(file.type, uploadToken),
      body: file,
    },
  )
  if (!res.ok) {
    let message = res.statusText
    try {
      const body = (await res.json()) as { error?: string; message?: string }
      if (body.error) message = body.error
      else if (body.message) message = body.message
    } catch {
      // ignore parse error
    }
    throw new ApiError(res.status, message)
  }
}

// ── Contact ───────────────────────────────────────────────────────────────────

// POST /contact — public
export function sendContact(body: {
  email: string
  subject: string
  message: string
}): Promise<void> {
  return apiFetch<void>("/contact", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

// ── Paiement ──────────────────────────────────────────────────────────────────

export function createPaymentIntent(bookingId: string): Promise<PaymentIntent> {
  return apiFetch<PaymentIntent>("/payments/intent", {
    method: "POST",
    body: JSON.stringify({ booking_id: bookingId }),
  })
}

export function createSetupIntent(bookingId: string): Promise<SetupIntentResponse> {
  return apiFetch<SetupIntentResponse>("/payments/setup-intent", {
    method: "POST",
    body: JSON.stringify({ booking_id: bookingId }),
  })
}

// POST /payments/confirm-setup
// 204 → carte enregistrée, débit lancé ; 202 → un débit est déjà en cours (ne pas relancer).
// Erreurs : 404 réservation introuvable ou d'un autre client, 409 réservation non payable.
export async function confirmSetupIntent(
  bookingId: string,
  paymentMethodId: string,
): Promise<ConfirmSetupResult> {
  const res = await apiResponse("/payments/confirm-setup", {
    method: "POST",
    body: JSON.stringify({ booking_id: bookingId, payment_method_id: paymentMethodId }),
  })
  return { processing: res.status === 202 }
}

// ── Tarification (admin) ──────────────────────────────────────────────────────

export function getPricingConfig(): Promise<PricingConfig[]> {
  return apiFetch<PricingConfig[]>("/admin/pricing")
}

export function updatePricing(id: string, body: Partial<PricingConfig>): Promise<PricingConfig> {
  return apiFetch<PricingConfig>(`/admin/pricing/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  })
}

// GET /admin/truck-surcharge — liste des 3 surcharges (6m3 / 12m3 / 20m3)
export function getTruckSurcharges(): Promise<TruckSurcharge[]> {
  return apiFetch<TruckSurcharge[]>("/admin/truck-surcharge")
}

// PUT /admin/truck-surcharge/{truck_type} — met à jour la surcharge HT d'un type
export function updateTruckSurcharge(
  truckType: TruckType,
  surchargeHt: number,
): Promise<TruckSurcharge> {
  return apiFetch<TruckSurcharge>(`/admin/truck-surcharge/${truckType}`, {
    method: "PUT",
    body: JSON.stringify({ surcharge_ht: surchargeHt }),
  })
}

// GET /admin/helpers-surcharge — liste des 2 configs (1 / 2 manutentionnaires)
export function getHelpersSurcharges(): Promise<HelpersSurcharge[]> {
  return apiFetch<HelpersSurcharge[]>("/admin/helpers-surcharge")
}

// PUT /admin/helpers-surcharge/{helpers_count} — met à jour le % de surcharge
export function updateHelpersSurcharge(
  helpersCount: number,
  surchargePct: number,
): Promise<HelpersSurcharge> {
  return apiFetch<HelpersSurcharge>(`/admin/helpers-surcharge/${helpersCount}`, {
    method: "PUT",
    body: JSON.stringify({ surcharge_pct: surchargePct }),
  })
}
