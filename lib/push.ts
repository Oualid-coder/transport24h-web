// Notifications push de l'admin (Web Push) : logique pure, testée en node (tests/push.test.ts).
// Le service worker (public/sw.js) affiche les notifications ; l'écran /admin/notifications
// (components/admin/PushSettings.tsx) gère l'abonnement de CET appareil.
// Contrat API : routes /admin/push/* (service booking, sujet 71).
import * as z from "@/lib/zod"
import { ApiError } from "@/lib/api"
import { errorMessage } from "@/lib/error-message"

// Portée du service worker : l'administration seulement (aucune page publique contrôlée).
export const PUSH_SW_URL = "/sw.js"
export const PUSH_SW_SCOPE = "/admin/"

// Bornes du contrat (POST /admin/push/subscriptions).
export const DEVICE_LABEL_MAX = 100

// ── Clé publique VAPID ────────────────────────────────────────────────────────

// base64url (RFC 4648 §5, avec ou sans « = ») → octets. null si la chaîne n'est pas du base64url.
export function base64UrlToUint8Array(value: string): Uint8Array | null {
  const s = value.trim()
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null
  const raw = s.replace(/=+$/, "")
  if (raw.length % 4 === 1) return null
  const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (raw.length % 4)) % 4)
  let bin: string
  try {
    bin = atob(b64)
  } catch {
    return null
  }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// Clé publique VAPID : point P-256 non compressé (65 octets, premier octet 0x04). null sinon :
// pushManager.subscribe refuserait la clé avec une erreur peu lisible.
export function vapidKeyBytes(publicKey: string): Uint8Array | null {
  const bytes = base64UrlToUint8Array(publicKey)
  if (!bytes || bytes.length !== 65 || bytes[0] !== 0x04) return null
  return bytes
}

// Même clé ? Un abonnement existant créé avec une autre clé VAPID doit être refait
// (pushManager.subscribe lèverait InvalidStateError).
export function sameKey(a: ArrayBuffer | Uint8Array | null | undefined, b: Uint8Array): boolean {
  if (!a) return false
  const x = a instanceof Uint8Array ? a : new Uint8Array(a)
  return x.length === b.length && x.every((v, i) => v === b[i])
}

// ── Réponses de l'API ─────────────────────────────────────────────────────────

export interface PushEventOption {
  code: string
  label: string
}

export interface PushConfig {
  // false : push désactivée côté serveur (clé privée absente ou invalide) → pas d'activation.
  enabled: boolean
  publicKey: string
  // Liste des événements, dans l'ordre de l'API (jamais codée en dur côté web).
  events: PushEventOption[]
}

const eventSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  label: z.string().trim().min(1).max(100),
})

const configSchema = z.object({
  enabled: z.boolean(),
  public_key: z.string().max(200),
  events: z.array(eventSchema).max(50),
})

// GET /admin/push/vapid-public-key ; null si la réponse sort du contrat. « enabled » avec une clé
// illisible est traité comme désactivé (aucun abonnement possible avec cette clé).
export function parsePushConfig(json: unknown): PushConfig | null {
  const parsed = configSchema.safeParse(json)
  if (!parsed.success) return null
  const seen = new Set<string>()
  const events = parsed.data.events.filter((e) => !seen.has(e.code) && seen.add(e.code))
  const enabled = parsed.data.enabled && vapidKeyBytes(parsed.data.public_key) !== null
  return { enabled, publicKey: enabled ? parsed.data.public_key : "", events }
}

export interface PushDevice {
  id: string
  events: string[]
  active: boolean
}

const deviceSchema = z.object({
  id: z.string().uuid(),
  events: z.array(z.string().max(64)).max(50),
  active: z.boolean(),
})

// Objet Abonnement (POST /admin/push/subscriptions, PUT …/events, test) ; null hors contrat.
export function parsePushDevice(json: unknown): PushDevice | null {
  const parsed = deviceSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}

// Réponse du test : { status: "sent", subscription: Abonnement }.
export function parsePushTestResult(json: unknown): PushDevice | null {
  const parsed = z.object({ status: z.literal("sent"), subscription: deviceSchema }).safeParse(json)
  return parsed.success ? parsed.data.subscription : null
}

// Codes choisis, limités à ceux proposés par l'API, dans son ordre, sans doublon.
export function selectedEvents(codes: readonly string[], options: readonly PushEventOption[]): string[] {
  const wanted = new Set(codes)
  return options.filter((o) => wanted.has(o.code)).map((o) => o.code)
}

// ── Corps envoyés ─────────────────────────────────────────────────────────────

export interface PushSubscriptionBody {
  endpoint: string
  keys: { p256dh: string; auth: string }
  device_label?: string
  events?: string[]
}

const subscriptionJsonSchema = z.object({
  endpoint: z.string().max(2048).startsWith("https://"),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
})

// Corps de POST /admin/push/subscriptions à partir de PushSubscription.toJSON() (expirationTime
// non envoyé). events / deviceLabel absents : inchangés pour un appareil connu (resynchronisation
// à l'ouverture de l'écran). null si l'abonnement du navigateur est incomplet.
export function buildSubscriptionBody(
  json: unknown,
  options: { events?: readonly string[]; deviceLabel?: string } = {},
): PushSubscriptionBody | null {
  const parsed = subscriptionJsonSchema.safeParse(json)
  if (!parsed.success) return null
  const body: PushSubscriptionBody = {
    endpoint: parsed.data.endpoint,
    keys: { p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth },
  }
  if (options.deviceLabel !== undefined) {
    const label = [...options.deviceLabel.trim()].slice(0, DEVICE_LABEL_MAX).join("")
    if (label) body.device_label = label
  }
  if (options.events !== undefined) body.events = [...new Set(options.events)]
  return body
}

// Nom lisible de l'appareil (liste des appareils côté API) : système puis navigateur, sans version.
export function deviceLabel(userAgent: string, maxTouchPoints = 0): string {
  const ua = userAgent
  let os = ""
  if (/iPhone/.test(ua)) os = "iPhone"
  else if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) os = "iPad"
  else if (/Android/.test(ua)) os = "Android"
  else if (/Macintosh|Mac OS X/.test(ua)) os = "Mac"
  else if (/Windows/.test(ua)) os = "Windows"
  else if (/Linux/.test(ua)) os = "Linux"
  let browser = ""
  if (/Edg\//.test(ua)) browser = "Edge"
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = "Firefox"
  else if (/Chrome\/|CriOS\//.test(ua)) browser = "Chrome"
  else if (/Safari\//.test(ua)) browser = "Safari"
  return [os, browser].filter(Boolean).join(" · ") || "Navigateur"
}

// ── État sur cet appareil ─────────────────────────────────────────────────────

export type PushState =
  | "unsupported" // navigateur sans service worker, Push API ou Notification
  | "ios-install" // iPhone/iPad dans Safari : la push n'existe que pour l'app ajoutée à l'écran d'accueil
  | "server-off" // push désactivée côté serveur (GET vapid-public-key : enabled = false)
  | "denied" // permission refusée : seul le réglage du navigateur peut la rendre
  | "disabled" // possible, pas (ou plus) abonné
  | "enabled" // abonné sur cet appareil ET enregistré par l'API

export interface PushEnvironment {
  hasServiceWorker: boolean
  hasPushManager: boolean
  hasNotification: boolean
  isIos: boolean
  isStandalone: boolean
  permission: NotificationPermission | null
}

// iPhone, iPod, iPad (iPadOS se présente comme un Mac, mais tactile).
export function isIosDevice(userAgent: string, maxTouchPoints = 0): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

// État de la push sur cet appareil. registered : abonnement du navigateur présent ET enregistré par
// l'API (id reçu). iOS hors écran d'accueil : Safari n'expose pas PushManager, on explique comment
// installer l'app plutôt que « non pris en charge ».
export function pushState(env: PushEnvironment, serverEnabled: boolean, registered: boolean): PushState {
  const capable = env.hasServiceWorker && env.hasPushManager && env.hasNotification
  if (env.isIos && !env.isStandalone && !capable) return "ios-install"
  if (!capable) return "unsupported"
  if (!serverEnabled) return "server-off"
  if (env.permission === "denied") return "denied"
  if (registered && env.permission === "granted") return "enabled"
  return "disabled"
}

export const PUSH_STATE_TEXT: Record<PushState, { title: string; help: string }> = {
  unsupported: {
    title: "Non pris en charge",
    help: "Ce navigateur ne reçoit pas les notifications push. Utilisez Chrome, Edge, Firefox ou Safari à jour, ou, sur iPhone, l'app ajoutée à l'écran d'accueil avec iOS 16.4 ou plus récent (à mettre à jour dans Réglages → Général → Mise à jour logicielle).",
  },
  "ios-install": {
    title: "À installer d'abord sur l'écran d'accueil",
    help: "Sur iPhone (iOS 16.4 ou plus récent), les notifications ne marchent que depuis l'app ajoutée à l'écran d'accueil : dans Safari, touchez Partager, puis « Sur l'écran d'accueil ». Ouvrez ensuite T24h Admin depuis la nouvelle icône, connectez-vous et revenez sur cette page.",
  },
  "server-off": {
    title: "Indisponibles",
    help: "Les notifications push ne sont pas activées sur le serveur pour le moment.",
  },
  denied: {
    title: "Refusées",
    help: "Les notifications ont été refusées pour ce site. Autorisez-les dans les réglages du navigateur (sur iPhone : Réglages → Notifications → T24h Admin), puis rechargez cette page.",
  },
  disabled: {
    title: "Désactivées sur cet appareil",
    help: "Choisissez les événements à recevoir, puis touchez « Activer ». Le navigateur vous demandera l'autorisation.",
  },
  enabled: {
    title: "Activées sur cet appareil",
    help: "Cet appareil reçoit les événements cochés. Chaque appareil se règle séparément.",
  },
}

// ── Messages ──────────────────────────────────────────────────────────────────

export const PUSH_FALLBACK_MESSAGE = "Action impossible pour le moment, réessayez."
export const PUSH_LOAD_FALLBACK_MESSAGE = "Réglages des notifications indisponibles, réessayez."
export const PUSH_PERMISSION_DENIED_MESSAGE =
  "Autorisation refusée : les notifications restent désactivées sur cet appareil."
export const PUSH_NO_EVENT_MESSAGE = "Cochez au moins un événement (pour ne plus rien recevoir, désactivez cet appareil)."
export const PUSH_TEST_SENT_MESSAGE = "Notification de test envoyée : elle doit arriver dans quelques secondes."
export const PUSH_EVENTS_SAVED_MESSAGE = "Choix enregistrés."
export const PUSH_ENABLED_MESSAGE = "Notifications activées sur cet appareil."
export const PUSH_DISABLED_MESSAGE = "Notifications désactivées sur cet appareil."
export const PUSH_NOT_REGISTERED_MESSAGE =
  "Cet appareil n'est plus enregistré : touchez « Activer » pour le réenregistrer."
export const PUSH_GONE_MESSAGE =
  "L'abonnement de cet appareil n'existe plus chez le service de notification : touchez « Activer » pour le refaire."
export const PUSH_SEND_FAILED_MESSAGE =
  "Le service de notification n'a pas accepté l'envoi ou ne répond pas. Réessayez dans quelques minutes."
export const PUSH_SUBSCRIBE_FAILED_MESSAGE =
  "Le navigateur n'a pas pu s'abonner aux notifications. Réessayez ; si cela persiste, rechargez la page."

// Erreur d'un appel API de l'écran. 404 : appareil inconnu (supprimé ailleurs) ; sinon errorMessage
// (429, 503, messages métier 409/422 : plus de 20 appareils, événement inconnu…).
export function pushErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return PUSH_NOT_REGISTERED_MESSAGE
  return errorMessage(err, PUSH_FALLBACK_MESSAGE)
}

// Erreur du test : 410 → abonnement supprimé par l'API (à refaire) ; 502 → service push injoignable
// ou refus (aussi « Backend inaccessible » du proxy : même conduite, réessayer plus tard).
export function pushTestErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 410) return PUSH_GONE_MESSAGE
  if (err instanceof ApiError && err.status === 502) return PUSH_SEND_FAILED_MESSAGE
  return pushErrorMessage(err)
}

// Erreurs après lesquelles l'abonnement de cet appareil est à refaire (« Activer »).
export function needsResubscribe(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 410)
}
