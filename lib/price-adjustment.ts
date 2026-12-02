import { ApiError } from "@/lib/api"
import { errorMessage, looksTechnical, transientErrorMessage } from "@/lib/error-message"
import { isChargeInProgress } from "@/lib/booking-status"
import { priceChanged } from "@/lib/price"
import type {
  BookingWithClient,
  PriceAdjustment,
  PriceAdjustmentAgreementBody,
  PriceAdjustmentAgreementChannel,
  PriceAdjustmentBody,
  PriceAdjustmentCloseBody,
  PriceAdjustmentCloseOutcome,
  PriceAdjustmentPreview,
} from "@/lib/types"

// Ajustement du prix d'une course payée (admin). Hausse en deux temps (CGV : information préalable par e-mail,
// échange téléphonique, aucun complément débité sans l'accord du client) : 1) proposition, un e-mail annonce au
// client le nouveau montant et le motif, rien n'est débité ; 2) l'admin enregistre l'accord du client (date,
// canal, commentaire), puis le complément est débité sur la carte enregistrée ; ou il abandonne la proposition.
// Baisse : remboursée avec émission d'un avoir, sans accord à enregistrer.
// Contrat : POST /admin/bookings/{id}/price-adjustments, …/{adjustment_id}/agreement, …/{adjustment_id}/withdraw.

export const REASON_MAX_LENGTH = 500

// Course payée par carte (price_locked), hors compte entreprise, ni annulée ni en cours de débit.
export function canAdjustPrice(
  b: Pick<BookingWithClient, "price_locked" | "is_b2b" | "status">,
): boolean {
  return b.price_locked && !b.is_b2b && b.status !== "cancelled" && !isChargeInProgress(b.status)
}

// « 1 234,56 », « 120,5 », « 120.50 » → nombre ; null si invalide, nul ou plus de deux décimales.
export function parseFrenchPrice(input: string): number | null {
  const s = input.replace(/[\s\u00a0\u202f]/g, "").replace(",", ".")
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const n = Number(s)
  return n > 0 ? n : null
}

const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" })

// 1234 → « 12,34 € »
export function formatCents(cents: number): string {
  return euros.format(cents / 100)
}

// Longueur en caractères (et non en unités UTF-16) du motif nettoyé.
function reasonLength(reason: string): number {
  return [...reason.trim()].length
}

export interface AdjustmentForm {
  priceInput: string
  reason: string
  clientAgreed: boolean
  currentPriceHT: number
  // Hausse (aperçu) : proposée au client, sans case « accord » à ce stade. Inconnu (null) : case exigée.
  increase?: boolean | null
}

// Premier problème de saisie à afficher, null si le formulaire peut passer à la confirmation.
export function adjustmentFormError(f: AdjustmentForm): string | null {
  const price = parseFrenchPrice(f.priceInput)
  if (price === null) return "Nouveau prix HT invalide (ex. : 120,50)."
  if (!priceChanged(f.currentPriceHT, price)) return "Le nouveau prix est identique au prix actuel."
  if (reasonLength(f.reason) === 0) return "Le motif est requis."
  if (reasonLength(f.reason) > REASON_MAX_LENGTH)
    return `Le motif ne doit pas dépasser ${REASON_MAX_LENGTH} caractères.`
  if (!f.increase && !f.clientAgreed) return "Cochez « Le client a donné son accord » pour continuer."
  return null
}

// Corps envoyé. Hausse : proposition (propose_increase), jamais client_agreed (l'API refuserait une hausse
// sans proposition). Baisse : client_agreed (le corps n'est construit qu'une fois la case cochée).
export function buildAdjustmentBody(
  newPriceHT: number,
  reason: string,
  requestId: string,
  increase = false,
): PriceAdjustmentBody {
  return increase
    ? { new_price_ht: newPriceHT, reason: reason.trim(), propose_increase: true, request_id: requestId }
    : { new_price_ht: newPriceHT, reason: reason.trim(), client_agreed: true, request_id: requestId }
}

// Montant et sens répétés à l'étape de confirmation ; null si le prix ne change pas. Hausse : proposition.
export function confirmationQuestion(p: Pick<PriceAdjustmentPreview, "delta_cents">): string | null {
  if (p.delta_cents > 0)
    return `Proposer au client une hausse de ${formatCents(p.delta_cents)} ? Un e-mail lui annonce le nouveau montant et le motif ; rien n'est débité avant que vous enregistriez son accord.`
  if (p.delta_cents < 0) return `Rembourser ${formatCents(-p.delta_cents)} au client ?`
  return null
}

// Reprise d'une ligne « pending » de l'historique : la question reste celle du débit (accord déjà enregistré).
export function resumeQuestion(p: Pick<PriceAdjustmentPreview, "delta_cents">): string | null {
  if (p.delta_cents > 0) return `Débiter ${formatCents(p.delta_cents)} sur la carte du client ?`
  return confirmationQuestion(p)
}

export const UNCERTAIN_MESSAGE =
  "Résultat incertain : l'ajustement a peut-être été effectué. Cliquez sur « Réessayer » : " +
  "le nouvel essai ne débitera ni ne remboursera deux fois."

const DECLINED_MESSAGE =
  "Opération refusée par la banque : rien n'a été débité, remboursé ni émis, le prix est inchangé."
const FALLBACK = "L'ajustement n'a pas pu être effectué."
export const STOPPED_MESSAGE =
  "Opération arrêtée : vérifiez la course, l'historique et Stripe avant toute nouvelle action."

// uncertain : l'opération a pu avoir lieu (503, 500, réseau…) → même request_id, champs verrouillés, seul
// « Réessayer » est proposé (l'API est idempotente : un request_id terminé renvoie 200 avec son statut final).
// definitive : rien n'a été fait → nouvel request_id, champs modifiables.
// stopped : 409 « interrompu depuis plus de 23 h » ou conflit de paramètres sur le request_id (notamment la
// reprise par un autre admin que celui qui a lancé l'opération) → plus aucun envoi dans cette modale.
export type AdjustmentFailureKind = "uncertain" | "definitive" | "stopped"

// 409 de l'API qu'aucun nouvel essai ne peut lever : « Ajustement interrompu depuis plus de 23 h : à vérifier
// dans Stripe… » et « Cette demande a déjà été envoyée avec d'autres paramètres. » (l'API compare aussi l'admin).
function isFinalConflict(err: ApiError): boolean {
  return /interrompu depuis plus de|d[ée]j[àa] [ée]t[ée] envoy[ée]e avec d.autres param[èe]tres/i.test(err.message)
}

// Message de l'API s'il est présentable (phrase française), sinon le repli.
function apiMessage(err: ApiError, fallback: string): string {
  const msg = err.message.trim()
  if (!msg || looksTechnical(msg)) return fallback
  return msg.charAt(0).toUpperCase() + msg.slice(1)
}

// Erreur du POST. `retrying` : un essai précédent de la même opération a déjà eu un résultat incertain
// (un 409 « ajustement en cours » peut alors être ce même essai : on reste en attente du même request_id).
export function adjustmentFailure(
  err: unknown,
  retrying: boolean,
): { kind: AdjustmentFailureKind; message: string } {
  if (!(err instanceof ApiError)) return { kind: "uncertain", message: UNCERTAIN_MESSAGE }
  if (err.status === 402) return { kind: "definitive", message: apiMessage(err, DECLINED_MESSAGE) }
  // Proposition de hausse dont l'e-mail n'a pu partir : annulée par l'API, rien débité (nouvel essai = nouvelle demande).
  if (err.status === 503 && /proposition annul[ée]e/i.test(err.message))
    return { kind: "definitive", message: apiMessage(err, FALLBACK) }
  if (err.status === 500) return { kind: "uncertain", message: apiMessage(err, UNCERTAIN_MESSAGE) }
  if (err.status === 409 && isFinalConflict(err)) return { kind: "stopped", message: apiMessage(err, STOPPED_MESSAGE) }
  if (err.status === 429) return { kind: "uncertain", message: transientErrorMessage(err) ?? UNCERTAIN_MESSAGE }
  if (err.status === 401 || err.status >= 500) return { kind: "uncertain", message: UNCERTAIN_MESSAGE }
  if (err.status === 409 && retrying) return { kind: "uncertain", message: errorMessage(err, UNCERTAIN_MESSAGE) }
  return { kind: "definitive", message: errorMessage(err, FALLBACK) }
}

// request_id de la tentative suivante : conservé après un résultat incertain, neuf sinon (refus définitif,
// arrêt : la prochaine opération sera une nouvelle ouverture, après vérification).
export interface AttemptState {
  requestId: string
  locked: boolean
}

export function attemptAfterFailure(
  state: AttemptState,
  kind: AdjustmentFailureKind,
  newId: () => string,
): AttemptState {
  return kind === "uncertain" ? { requestId: state.requestId, locked: true } : { requestId: newId(), locked: false }
}

// À l'ouverture de la modale : une opération au résultat incertain se reprend avec le même request_id ;
// sinon (première ouverture, succès, refus définitif) nouvelle opération, nouvel request_id.
export function attemptOnOpen(state: AttemptState | null, newId: () => string): AttemptState {
  return state?.locked ? state : { requestId: newId(), locked: false }
}

// Reprise d'une ligne « pending » de l'historique : exactement ses paramètres et son request_id
// (l'API refuse en 409 un même request_id avec d'autres paramètres).
export function resumeBody(
  a: Pick<PriceAdjustment, "new_price_ht" | "reason" | "request_id">,
): PriceAdjustmentBody {
  return { new_price_ht: a.new_price_ht, reason: a.reason, client_agreed: true, request_id: a.request_id }
}

export type AdjustmentOutcome = "succeeded" | "pending" | "failed" | "awaiting"

// Statut renvoyé par un POST en 200 : « failed » est possible quand un request_id terminé est rejoué ;
// « awaiting_client » : hausse proposée, en attente de l'accord du client (rien débité).
// Tout statut inconnu est traité comme « pending » (jamais présenté comme un succès).
export function adjustmentOutcome(status: string): AdjustmentOutcome {
  if (status === "awaiting_client") return "awaiting"
  return status === "succeeded" || status === "failed" ? status : "pending"
}

export const STATUS_LABEL: Record<string, string> = {
  pending: "En cours",
  succeeded: "Effectué",
  failed: "Échoué",
  awaiting_client: "En attente de l'accord du client",
}

// ── Hausse : accord du client, abandon de la proposition ─────────────────────────────────────

export const AGREEMENT_CHANNEL_LABEL: Record<PriceAdjustmentAgreementChannel, string> = {
  phone: "Téléphone",
  email: "E-mail",
}

// Boutons « Enregistrer l'accord » et « Abandonner » : hausse proposée en attente d'accord.
export function isAwaitingAgreement(a: Pick<PriceAdjustment, "status">): boolean {
  return a.status === "awaiting_client"
}

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" })

// Valeur d'un <input type="datetime-local"> (heure locale du navigateur, à la minute).
export function toDateTimeLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export interface AgreementForm {
  agreedAt: string // valeur du champ datetime-local
  channel: PriceAdjustmentAgreementChannel | null
  comment: string
}

// Premier problème de saisie de l'accord, null si la confirmation peut s'afficher. Commentaire obligatoire :
// en cas de contestation, c'est lui qui décrit l'accord (montant accepté, échange).
export function agreementFormError(
  a: Pick<PriceAdjustment, "created_at" | "proposal_mail_sent_at">,
  f: AgreementForm,
  now: Date = new Date(),
): string | null {
  const at = new Date(f.agreedAt)
  if (!f.agreedAt || Number.isNaN(at.getTime())) return "Indiquez la date et l'heure de l'accord du client."
  if (at.getTime() > now.getTime()) return "La date de l'accord ne peut pas être dans le futur."
  const proposed = new Date(a.created_at)
  proposed.setSeconds(0, 0)
  if (at.getTime() < proposed.getTime()) return "La date de l'accord ne peut pas précéder la proposition de hausse."
  // Le client doit avoir été informé par écrit avant d'accepter (même règle que l'API, à la minute).
  if (a.proposal_mail_sent_at) {
    const sent = new Date(a.proposal_mail_sent_at)
    sent.setSeconds(0, 0)
    if (at.getTime() < sent.getTime())
      return "La date de l'accord ne peut pas précéder l'envoi de l'e-mail de proposition au client."
  }
  if (!f.channel) return "Indiquez comment le client a donné son accord (téléphone ou e-mail)."
  if (reasonLength(f.comment) === 0) return "Le commentaire est requis (ex. : appel du client, montant accepté)."
  if (reasonLength(f.comment) > REASON_MAX_LENGTH)
    return `Le commentaire ne doit pas dépasser ${REASON_MAX_LENGTH} caractères.`
  return null
}

export function buildAgreementBody(f: AgreementForm & { channel: PriceAdjustmentAgreementChannel }): PriceAdjustmentAgreementBody {
  return { agreed_at: new Date(f.agreedAt).toISOString(), channel: f.channel, comment: f.comment.trim() }
}

export const UNCERTAIN_AGREEMENT_MESSAGE =
  "Résultat incertain : le débit a peut-être été effectué. Cliquez sur « Réessayer » : le même accord est " +
  "renvoyé, aucun double débit n'est possible."

// Erreur de l'enregistrement de l'accord. uncertain : le débit a pu avoir lieu (5xx, réseau) → seul « Réessayer »
// avec le même accord (l'API le reconnaît, aucun double débit) ; sinon message de l'API, saisie modifiable.
export function agreementFailure(err: unknown): { kind: "uncertain" | "definitive"; message: string } {
  if (!(err instanceof ApiError) || err.status === 401 || err.status === 500 || err.status >= 502)
    return {
      kind: "uncertain",
      message:
        err instanceof ApiError && err.status === 500
          ? apiMessage(err, UNCERTAIN_AGREEMENT_MESSAGE)
          : UNCERTAIN_AGREEMENT_MESSAGE,
    }
  if (err.status === 402) return { kind: "definitive", message: apiMessage(err, DECLINED_MESSAGE) }
  if (err.status === 429) return { kind: "uncertain", message: transientErrorMessage(err) ?? UNCERTAIN_AGREEMENT_MESSAGE }
  return { kind: "definitive", message: errorMessage(err, "L'accord n'a pas pu être enregistré.") }
}

export function withdrawFormError(reason: string): string | null {
  if (reasonLength(reason) === 0) return "Le motif de l'abandon est requis (ex. : refus du client)."
  if (reasonLength(reason) > REASON_MAX_LENGTH) return `Le motif ne doit pas dépasser ${REASON_MAX_LENGTH} caractères.`
  return null
}

export function withdrawErrorMessage(err: unknown): string {
  return errorMessage(err, "L'abandon n'a pas pu être enregistré : rechargez l'historique avant de réessayer.")
}

// État de l'e-mail de proposition (historique).
function mailLine(a: Pick<PriceAdjustment, "proposal_mail_state" | "proposal_mail_sent_at" | "client_notified_at">): string {
  if (a.proposal_mail_sent_at) return `e-mail envoyé au client le ${dateTime(a.proposal_mail_sent_at)}`
  if (a.proposal_mail_state === "pending") return "e-mail au client en file d'envoi (pas encore parti)"
  if (a.proposal_mail_state === "failed" || (a.proposal_mail_state === undefined && !a.client_notified_at))
    return "e-mail au client NON envoyé"
  if (a.client_notified_at) return `e-mail au client parti (mis en file le ${dateTime(a.client_notified_at)})`
  return "e-mail au client NON envoyé"
}

// Trace d'une hausse proposée (historique) : complément, e-mail.
export function proposalSummary(
  a: Pick<
    PriceAdjustment,
    "delta_cents" | "status" | "proposal_mail_state" | "proposal_mail_sent_at" | "client_notified_at" | "client_agreed_at"
  >,
): string | null {
  if (a.delta_cents <= 0 || (a.status !== "awaiting_client" && !a.client_notified_at)) return null
  return `Proposé au client : complément de ${formatCents(a.delta_cents)} · ${mailLine(a)}`
}

// Trace de l'accord enregistré (historique).
export function agreementSummary(
  a: Pick<
    PriceAdjustment,
    | "client_agreed_at"
    | "client_agreement_channel"
    | "client_agreement_comment"
    | "client_agreement_recorded_at"
    | "client_agreement_recorded_by_name"
  >,
): string | null {
  if (!a.client_agreed_at) return null
  const channel = a.client_agreement_channel ? AGREEMENT_CHANNEL_LABEL[a.client_agreement_channel] ?? a.client_agreement_channel : ""
  const by = a.client_agreement_recorded_by_name ? ` par ${a.client_agreement_recorded_by_name}` : ""
  const when = a.client_agreement_recorded_at ? ` le ${dateTime(a.client_agreement_recorded_at)}` : ""
  return (
    `Accord du client le ${dateTime(a.client_agreed_at)}${channel ? ` (${channel.toLowerCase()})` : ""}` +
    ` · enregistré${by}${when}${a.client_agreement_comment ? ` · Commentaire : ${a.client_agreement_comment}` : ""}`
  )
}

// Trace d'un abandon (historique).
export function withdrawnSummary(a: Pick<PriceAdjustment, "withdrawn_at" | "withdrawn_by_name">): string | null {
  if (!a.withdrawn_at) return null
  return `Proposition abandonnée le ${dateTime(a.withdrawn_at)}${a.withdrawn_by_name ? ` par ${a.withdrawn_by_name}` : ""} : rien n'a été débité.`
}

// Baisse supérieure au remboursable (encaissé − déjà remboursé) : l'API la refuse (409), on le dit avant.
export function previewBlocker(
  p: Pick<PriceAdjustmentPreview, "delta_cents" | "refundable_cents">,
): string | null {
  if (p.delta_cents < 0 && -p.delta_cents > p.refundable_cents)
    return `Baisse impossible : au plus ${formatCents(p.refundable_cents)} peuvent encore être remboursés au client.`
  return null
}

// Message d'erreur de l'aperçu (409/422 : refus métier de l'API).
export function previewErrorMessage(err: unknown): string {
  return errorMessage(err, "Aperçu indisponible pour ce prix.")
}

// ── Clôture d'une ligne bloquée (reprise automatique expirée) ───────────────────────────────

// Bouton « Clore » : ligne en cours dont l'API annonce au moins une issue de clôture (champ absent :
// ancienne API, pas de bouton).
export function canClose(a: Pick<PriceAdjustment, "status" | "closable_outcomes">): boolean {
  return a.status === "pending" && (a.closable_outcomes?.length ?? 0) > 0
}

// « Reprendre » reste proposé sauf si la reprise est refusée par l'API (appel Stripe de plus de 23 h :
// la clôture « opération effectuée » n'est proposée que dans ce cas).
export function canResume(a: Pick<PriceAdjustment, "status" | "closable_outcomes">): boolean {
  return a.status === "pending" && !(a.closable_outcomes ?? []).includes("executed")
}

export const CLOSE_OUTCOME_LABEL: Record<PriceAdjustmentCloseOutcome, string> = {
  not_executed: "Aucun débit ni remboursement n'a eu lieu dans Stripe",
  executed: "L'opération a eu lieu dans Stripe",
  partial: "Le remboursement n'a eu lieu qu'en partie (certaines parts seulement)",
}

export interface CloseForm {
  outcome: PriceAdjustmentCloseOutcome | null
  reason: string
  stripeIds: string
  // Issue « partial » : une entrée par part (ordre de refund_parts), re_… ou "" (non exécutée)
  partIds?: string[]
}

// Clôture « opération effectuée » déjà enregistrée dont la suite (prix, documents) a échoué :
// n'importe quel admin la termine, sans nouvelle saisie d'identifiant.
export function isCloseFinish(a: Pick<PriceAdjustment, "closure_outcome">): boolean {
  return a.closure_outcome === "executed"
}

const reRefund = /^re_[A-Za-z0-9]{8,250}$/

// Montant remboursé déclaré dans une clôture partielle (parts avec un re_…).
export function partialRefundedCents(parts: PriceAdjustment["refund_parts"], partIds: string[] = []): number {
  return (parts ?? []).reduce((sum, p, i) => sum + (compactIds(partIds[i] ?? "") ? p.amount_cents : 0), 0)
}

const reIntent = /^pi_[A-Za-z0-9]{8,250}$/
const reRefunds = /^re_[A-Za-z0-9]{8,250}(,re_[A-Za-z0-9]{8,250})*$/

function compactIds(ids: string): string {
  return ids.replace(/\s+/g, "")
}

// Premier problème de saisie de la clôture, null si l'étape de confirmation peut s'afficher.
export function closeFormError(
  a: Pick<PriceAdjustment, "delta_cents" | "closable_outcomes" | "closure_outcome" | "refund_parts">,
  f: CloseForm,
): string | null {
  if (!f.outcome || !(a.closable_outcomes ?? []).includes(f.outcome)) return "Choisissez ce que vous avez constaté dans Stripe."
  if (f.outcome === "executed" && !isCloseFinish(a)) {
    const ids = compactIds(f.stripeIds)
    if (a.delta_cents > 0 && !reIntent.test(ids))
      return "Indiquez l'identifiant du paiement du complément dans Stripe (pi_…)."
    if (a.delta_cents < 0 && !reRefunds.test(ids))
      return "Indiquez l'identifiant du remboursement dans Stripe (re_…, plusieurs séparés par des virgules)."
    if (a.delta_cents < 0 && new Set(ids.split(",")).size !== ids.split(",").length)
      return "Le même remboursement est indiqué deux fois."
  }
  if (f.outcome === "partial") {
    const parts = a.refund_parts ?? []
    const ids = parts.map((_, i) => compactIds(f.partIds?.[i] ?? ""))
    const done = ids.filter((id) => id !== "")
    if (done.some((id) => !reRefund.test(id))) return "Identifiant de remboursement invalide (re_…)."
    if (done.length === 0 || done.length === parts.length)
      return "Issue partielle : au moins une part remboursée (re_…) et une part laissée vide (non exécutée)."
    if (new Set(done).size !== done.length) return "Le même remboursement est indiqué pour deux parts."
  }
  if (reasonLength(f.reason) === 0) return "Le motif est requis."
  if (reasonLength(f.reason) > REASON_MAX_LENGTH) return `Le motif ne doit pas dépasser ${REASON_MAX_LENGTH} caractères.`
  return null
}

// Corps envoyé après la seconde confirmation : stripe_ids seulement pour « opération effectuée ».
export function buildCloseBody(f: CloseForm & { outcome: PriceAdjustmentCloseOutcome }): PriceAdjustmentCloseBody {
  const body: PriceAdjustmentCloseBody = { outcome: f.outcome, reason: f.reason.trim(), confirmed_in_stripe: true }
  if (f.outcome === "executed") body.stripe_ids = compactIds(f.stripeIds)
  if (f.outcome === "partial") body.refund_parts = (f.partIds ?? []).map(compactIds)
  return body
}

// Question de la seconde étape : ce qui va se passer, sans ambiguïté.
export function closeConfirmationQuestion(
  a: Pick<PriceAdjustment, "delta_cents" | "refund_parts">,
  outcome: PriceAdjustmentCloseOutcome,
  partIds: string[] = [],
): string {
  const amount = formatCents(Math.abs(a.delta_cents))
  if (outcome === "partial")
    return `Confirmer que seuls ${formatCents(partialRefundedCents(a.refund_parts, partIds))} sur ${amount} ont été remboursés dans Stripe ? Un avoir de ce montant sera émis, le reste n'est pas remboursé et le prix reste inchangé.`
  if (outcome === "not_executed")
    return a.delta_cents > 0
      ? `Confirmer qu'aucun débit de ${amount} n'apparaît dans Stripe ? L'ajustement sera marqué échoué, le prix reste inchangé.`
      : `Confirmer qu'aucun remboursement de ${amount} n'apparaît dans Stripe ? L'ajustement sera marqué échoué, le prix reste inchangé.`
  return a.delta_cents > 0
    ? `Confirmer que le débit de ${amount} a eu lieu dans Stripe ? Le prix et les documents seront mis à jour, sans nouveau débit.`
    : `Confirmer que le remboursement de ${amount} a eu lieu dans Stripe ? Le prix et l'avoir seront mis à jour, sans nouveau remboursement.`
}

// Erreur de la clôture : 409/422 de l'API (phrase française) sinon repli. Rien n'est jamais retenté seul.
export function closeErrorMessage(err: unknown): string {
  return errorMessage(err, "La clôture n'a pas pu être enregistrée : rechargez l'historique avant de réessayer.")
}

// Trace d'une ligne close à la main (historique).
export function closureSummary(
  a: Pick<PriceAdjustment, "closure_outcome" | "closed_at" | "closure_reason">,
): string | null {
  if (!a.closure_outcome) return null
  const when = a.closed_at
    ? new Date(a.closed_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })
    : ""
  const what =
    a.closure_outcome === "executed"
      ? "opération constatée dans Stripe"
      : a.closure_outcome === "partial"
        ? "remboursement partiel constaté dans Stripe"
        : "aucune opération dans Stripe"
  return `Clos à la main${when ? ` le ${when}` : ""} : ${what}${a.closure_reason ? ` · Motif : ${a.closure_reason}` : ""}`
}
