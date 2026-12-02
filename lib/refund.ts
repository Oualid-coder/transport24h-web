import { ApiError } from "@/lib/api"
import { isChargeInProgress } from "@/lib/booking-status"
import { errorMessage, transientErrorMessage } from "@/lib/error-message"
import { formatCents, parseFrenchPrice } from "@/lib/price-adjustment"
import type { BookingWithClient } from "@/lib/types"

// Remboursement admin d'une course payée (POST /admin/bookings/{id}/refund, montant en centimes).
// Le plafond est le montant réellement encaissé moins les remboursements déjà faits (refundable_cents de
// l'API, même règle que ReserveRefund), jamais le prix TTC affiché : le prix a pu changer après le paiement.

type RefundFields = Pick<
  BookingWithClient,
  "price_ttc" | "charged_amount_cents" | "total_refunded_cents" | "refundable_cents"
>

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0

// Plafond en centimes. Champ absent (API antérieure) : prix TTC, comme avant. Champ présent mais hors
// contrat (null, négatif, décimal) : 0, on ne propose rien plutôt que de deviner un montant.
export function refundCapCents(b: Pick<RefundFields, "price_ttc" | "refundable_cents">): number {
  if (b.refundable_cents === undefined) return Math.round(b.price_ttc * 100)
  return isCents(b.refundable_cents) ? b.refundable_cents : 0
}

// Bouton « Rembourser » : course payée, hors validation et débit en cours, et encore un montant remboursable.
export function canRefund(
  b: Pick<BookingWithClient, "payment_status" | "status" | "price_ttc" | "refundable_cents">,
): boolean {
  return (
    b.payment_status === "paid" &&
    b.status !== "pending_review" &&
    !isChargeInProgress(b.status) &&
    refundCapCents(b) > 0
  )
}

export interface RefundSummary {
  charged: string
  refunded: string
  refundable: string
}

// Montants réels à afficher sur la carte quand l'encaissé diffère du prix TTC affiché ou qu'un remboursement
// a déjà eu lieu ; null sinon (course non payée, B2B, API antérieure, rien de particulier).
export function refundSummary(b: RefundFields): RefundSummary | null {
  const charged = b.charged_amount_cents
  if (!isCents(charged) || b.refundable_cents === undefined) return null
  const refunded = isCents(b.total_refunded_cents) ? b.total_refunded_cents : 0
  if (charged === Math.round(b.price_ttc * 100) && refunded === 0) return null
  return {
    charged: formatCents(charged),
    refunded: formatCents(refunded),
    refundable: formatCents(refundCapCents(b)),
  }
}

// Valeur initiale du champ montant : « 21.60 » (format d'un <input type="number">).
export function refundInputValue(cents: number): string {
  return (cents / 100).toFixed(2)
}

// Saisie → centimes entiers ; null si invalide, nulle ou à plus de deux décimales.
export function parseRefundCents(input: string): number | null {
  const euros = parseFrenchPrice(input)
  return euros === null ? null : Math.round(euros * 100)
}

// Premier problème de saisie, null si le remboursement peut être envoyé.
export function refundFormError(input: string, reason: string, capCents: number): string | null {
  const cents = parseRefundCents(input)
  if (cents === null) return "Montant invalide."
  if (cents > capCents) return `Le montant ne peut pas dépasser ${formatCents(capCents)}.`
  if (!reason.trim()) return "Le motif est requis."
  return null
}

// Liste admin en cache après un remboursement réussi : déduit le montant envoyé de la course concernée,
// sans attendre le rechargement (qui peut échouer). Champs absents (API antérieure) : inchangée.
export function applyRefundToList<T extends { bookings: BookingWithClient[] }>(
  data: T | undefined,
  bookingId: string,
  cents: number,
): T | undefined {
  if (!data) return data
  return {
    ...data,
    bookings: data.bookings.map((b) =>
      b.id !== bookingId || b.refundable_cents === undefined
        ? b
        : {
            ...b,
            total_refunded_cents: (b.total_refunded_cents ?? 0) + cents,
            refundable_cents: Math.max(0, (isCents(b.refundable_cents) ? b.refundable_cents : 0) - cents),
          },
    ),
  }
}

// 422 de POST /admin/bookings/{id}/refund quand le montant dépasse le remboursable du serveur (encaissé moins
// déjà remboursé) : le plafond affiché était périmé (course déjà remboursée entre-temps, autre onglet…).
export const REFUNDABLE_CHANGED_MESSAGE =
  "Le montant remboursable de cette course a changé (par exemple, elle a déjà été remboursée) : rien n'a été " +
  "remboursé. Vérifiez les montants de la course (encaissé, déjà remboursé) avant tout nouveau remboursement."

// Minuscules sans accents ni espaces multiples
const normalize = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").toLowerCase()

// Reconnu au statut ET au texte de l'API : « Montant supérieur au remboursable de cette course… »
// (msgAdminRefundExceedsRefundable) ou, API antérieure, « remboursement supérieur au net encaissé ».
// Si l'API change ces messages : mettre à jour ici et tests/refund-changed.test.ts.
export function isRefundableChangedError(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 422) return false
  const msg = normalize(err.message)
  return msg.includes("superieur au remboursable") || msg.includes("superieur au net encaisse")
}

// ── Clé de requête (request_id, A105) ─────────────────────────────────────────────────────────────
// Une clé par intention de remboursement : l'API dérive de request_id la clé du remboursement Stripe,
// et un second envoi de la même clé ne rembourse jamais une seconde fois (il reçoit la même réponse).
// La clé est gardée pour tout nouvel essai après une réponse incertaine (réseau, délai dépassé, 5xx,
// 429, 401) avec exactement le même montant et le même motif ; elle n'est renouvelée que pour un
// nouveau remboursement voulu par l'admin (après un succès, ou un refus qui prouve que rien n'est parti).

// uncertain : le remboursement a pu partir → seul « Relancer la même demande » (même clé, montant et
// motif figés) est proposé.
// definitive : refus avant tout remboursement (saisie, course non payée…) → formulaire modifiable.
// stopped : plus aucun envoi depuis cette fenêtre (remboursement déjà parti, à vérifier, ou bloqué).
// refundableChanged : 422 « supérieur au remboursable » (voir isRefundableChangedError).
export type RefundFailureKind = "uncertain" | "definitive" | "stopped" | "refundableChanged"

export interface RefundFailure {
  kind: RefundFailureKind
  message: string
  // Compatibilité : vrai seulement pour kind === "refundableChanged"
  refundableChanged: boolean
  // La clé (et la demande figée) doit être gardée pour la prochaine ouverture de la fenêtre
  keepRequest: boolean
}

export const REFUND_UNCERTAIN_MESSAGE =
  "Pas de réponse sûre du serveur : le remboursement a peut-être été effectué. Relancez la même " +
  "demande : elle ne peut pas rembourser une seconde fois."
export const REFUND_STRIPE_ERROR_MESSAGE =
  "Le remboursement n'a pas abouti ou son issue n'est pas connue (erreur Stripe). Vous pouvez relancer " +
  "la même demande : elle ne peut pas rembourser une seconde fois. Si l'erreur se répète, vérifiez la " +
  "course dans Stripe et la page « Avoirs à émettre » avant toute autre action."

// 409 de POST /admin/bookings/{id}/refund (refundErrorResponse de l'API, lots 13 et 14), reconnus au
// texte normalisé. Si l'API change ces messages : mettre à jour ici et tests/refund-request.test.ts.
export const REFUND_PENDING_MESSAGE =
  "Remboursement créé chez Stripe mais pas encore confirmé : il est parti, ne le refaites pas. L'avoir " +
  "sera émis quand Stripe le confirmera ; une alerte suivra s'il échoue."
export const REFUND_JUST_DONE_MESSAGE =
  "Cette demande a abouti pendant l'envoi. Relancez la même demande pour afficher son résultat : elle " +
  "ne remboursera pas une seconde fois."
export const REFUND_CHARGE_IN_PROGRESS_MESSAGE =
  "Débit en cours sur cette course : ce remboursement n'a pas été fait. Attendez la fin du débit (la " +
  "course ne sera plus « Débit en cours ») avant de rembourser."
export const REFUND_REQUEST_IN_PROGRESS_MESSAGE =
  "Cette demande est encore en cours de traitement. Attendez quelques instants, puis relancez la même " +
  "demande pour connaître son résultat : elle ne remboursera pas une seconde fois."
export const REFUND_REQUEST_CONFLICT_MESSAGE =
  "Cette demande a déjà servi à un autre remboursement (autre montant ou résultat partiel) : elle n'a " +
  "rien remboursé de plus. Vérifiez les montants de la course et la page « Avoirs à émettre » avant " +
  "tout nouveau remboursement."
export const REFUND_PI_MISSING_MESSAGE =
  "Le paiement Stripe de cette course n'est pas rattaché (PaymentIntent introuvable) : rien n'a été " +
  "remboursé. À vérifier dans Stripe."
export const REFUND_UNDER_REVIEW_MESSAGE =
  "Un remboursement de cette course est en cours de vérification dans Stripe : aucun autre remboursement " +
  "n'est possible tant que son issue n'est pas connue. Ne refaites pas ce remboursement ; suivez-le dans " +
  "« Avoirs à émettre »."
// Ajouté quand une demande précédente de cette fenêtre est restée sans réponse sûre
const KEPT_REQUEST_NOTE =
  " Un envoi précédent de cette demande est resté sans réponse sûre : elle reste affichée à la prochaine " +
  "ouverture, à vérifier dans Stripe."
// 409 « débit en cours » sur une relance : l'API teste le débit avant l'état de la clé, ce refus ne dit
// rien de l'envoi précédent.
export const REFUND_CHARGE_IN_PROGRESS_RETRY_MESSAGE =
  "Cette relance n'a pas été traitée (débit en cours) ; l'envoi précédent de cette demande reste à " +
  "vérifier dans Stripe."
// Abandon d'une demande gardée : seulement après vérification dans Stripe (confirmation explicite).
export const REFUND_ABANDON_CONFIRM_LABEL =
  "J'ai vérifié dans Stripe qu'aucun remboursement n'est parti pour cette demande, ou que celui qui est " +
  "parti a son avoir (« Avoirs à émettre »)."

// keep : demande gardée même au premier envoi (remboursement parti chez Stripe : la réouverture la montre
// en lecture seule, sans bouton d'envoi). retryMessage : message propre à une relance.
const CONFLICTS: {
  match: RegExp
  kind: "uncertain" | "stopped"
  message: string
  forget?: boolean
  keep?: boolean
  retryMessage?: string
}[] = [
  { match: /cree chez stripe mais pas encore abouti/, kind: "stopped", message: REFUND_PENDING_MESSAGE, keep: true },
  { match: /operation concurrente/, kind: "uncertain", message: REFUND_JUST_DONE_MESSAGE },
  {
    match: /debit en cours/,
    kind: "stopped",
    message: REFUND_CHARGE_IN_PROGRESS_MESSAGE,
    retryMessage: REFUND_CHARGE_IN_PROGRESS_RETRY_MESSAGE,
  },
  { match: /deja en cours de traitement/, kind: "uncertain", message: REFUND_REQUEST_IN_PROGRESS_MESSAGE },
  {
    match: /deja ete utilisee pour un autre remboursement/,
    kind: "stopped",
    message: REFUND_REQUEST_CONFLICT_MESSAGE,
    forget: true,
  },
  { match: /paymentintent introuvable|n'est pas rattache/, kind: "stopped", message: REFUND_PI_MISSING_MESSAGE },
  { match: /en cours de verification dans stripe/, kind: "stopped", message: REFUND_UNDER_REVIEW_MESSAGE },
]

// Échec d'un remboursement. `retrying` : un envoi précédent de la même demande (même request_id) est
// resté sans réponse sûre ; tant qu'un refus ne prouve pas que rien n'est parti sous cette clé, elle
// est gardée (keepRequest) pour la prochaine ouverture.
export function refundFailure(err: unknown, retrying = false): RefundFailure {
  const result = (kind: RefundFailureKind, message: string, forget = false, keep = false, retryMessage?: string): RefundFailure => {
    const keepRequest = kind === "uncertain" || keep || (retrying && !forget && kind !== "refundableChanged")
    if (retrying && retryMessage) return { kind, message: retryMessage, refundableChanged: false, keepRequest }
    const note = retrying && keepRequest && kind !== "uncertain" ? KEPT_REQUEST_NOTE : ""
    return { kind, message: message + note, refundableChanged: kind === "refundableChanged", keepRequest }
  }
  // 422 « supérieur au remboursable » : l'API l'oppose après avoir vérifié que rien n'est parti sous
  // cette clé (sinon elle répondrait 200 ou 409) → la clé peut être abandonnée.
  if (isRefundableChangedError(err)) return result("refundableChanged", REFUNDABLE_CHANGED_MESSAGE, true)
  // Réseau, délai dépassé, réponse illisible : la requête a pu être traitée
  if (!(err instanceof ApiError)) return result("uncertain", REFUND_UNCERTAIN_MESSAGE)
  if (err.status === 409) {
    const msg = normalize(err.message)
    const known = CONFLICTS.find((c) => c.match.test(msg))
    if (known) return result(known.kind, known.message, known.forget, known.keep, known.retryMessage)
    return result("stopped", errorMessage(err, "Remboursement refusé : vérifiez la course avant toute nouvelle demande."))
  }
  if (err.status === 500) return result("uncertain", REFUND_STRIPE_ERROR_MESSAGE)
  if (err.status === 429) {
    return result("uncertain", `${transientErrorMessage(err) ?? ""} Relancez ensuite la même demande.`.trim())
  }
  if (err.status === 401 || err.status >= 500) return result("uncertain", REFUND_UNCERTAIN_MESSAGE)
  return result("definitive", errorMessage(err, "Erreur lors du remboursement."))
}

// ── Demande gardée entre deux ouvertures ──────────────────────────────────────────────────────────
// Après une réponse incertaine, la fenêtre peut être fermée : la demande (clé, montant, motif) est
// gardée en mémoire de l'onglet, par course, et reproposée telle quelle à la prochaine ouverture.
// Un rechargement de la page la perd : l'API refuse alors tout nouveau remboursement de la course
// tant que la demande précédente n'est pas tranchée (409 « en cours de vérification »).
export interface RefundRequest {
  requestId: string
  cents: number
  reason: string
  // Présent : demande arrêtée (parti chez Stripe, à vérifier…) ; la réouverture l'affiche en lecture
  // seule avec ce message, sans bouton d'envoi. Absent : relance de la même demande proposée.
  stopped?: string
}

// Demande à garder après un échec : arrêtée (message affiché à la réouverture) ou relançable.
export function requestToKeep(request: RefundRequest, failure: RefundFailure): RefundRequest {
  const { requestId, cents, reason } = request
  return failure.kind === "uncertain" ? { requestId, cents, reason } : { requestId, cents, reason, stopped: failure.message }
}

// Message de succès. Une relance peut rejouer une demande déjà aboutie (l'API répond pareil, sans
// rembourser ni écrire au client une seconde fois) : on n'affirme alors pas qu'un e-mail part.
export function refundSuccessMessage(cents: number, retried: boolean): string {
  if (retried) {
    return `Remboursement de ${formatCents(cents)} confirmé pour cette demande (par cet envoi ou par un envoi ` +
      "précédent) : il n'a été fait qu'une fois. Vérifiez l'avoir de la course ; l'e-mail au client part avec " +
      "le remboursement effectif."
  }
  return `Remboursement de ${formatCents(cents)} initié avec succès. Le client reçoit un e-mail de ` +
    "remboursement, puis son avoir. L'argent apparaît sur son moyen de paiement sous 5 à 10 jours ouvrés, " +
    "selon sa banque."
}

const keptRequests = new Map<string, RefundRequest>()

export function keptRefundRequest(bookingId: string): RefundRequest | null {
  return keptRequests.get(bookingId) ?? null
}

export function keepRefundRequest(bookingId: string, request: RefundRequest): void {
  keptRequests.set(bookingId, request)
}

export function forgetRefundRequest(bookingId: string): void {
  keptRequests.delete(bookingId)
}

// Corps de POST /admin/bookings/{id}/refund
export function refundBody(request: RefundRequest): { amount_cents: number; reason: string; request_id: string } {
  return { amount_cents: request.cents, reason: request.reason, request_id: request.requestId }
}
