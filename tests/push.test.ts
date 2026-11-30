// Notifications push de l'admin : logique pure (lib/push.ts) et manifeste.
import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../lib/api"
import {
  PUSH_GONE_MESSAGE,
  PUSH_NOT_REGISTERED_MESSAGE,
  PUSH_SEND_FAILED_MESSAGE,
  PUSH_STATE_TEXT,
  base64UrlToUint8Array,
  buildSubscriptionBody,
  deviceLabel,
  isIosDevice,
  needsResubscribe,
  parsePushConfig,
  parsePushDevice,
  parsePushTestResult,
  pushErrorMessage,
  pushState,
  pushTestErrorMessage,
  sameKey,
  selectedEvents,
  vapidKeyBytes,
  type PushEnvironment,
} from "../lib/push"
import { GET as manifestGET } from "../app/admin.webmanifest/route"

// Clé publique P-256 non compressée (65 octets, 0x04 en tête), encodée en base64url sans « = ».
const KEY_BYTES = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : (i * 37) % 256))
const KEY = Buffer.from(KEY_BYTES).toString("base64url")

test("base64url → octets : alphabet URL, avec ou sans remplissage, refus du reste", () => {
  assert.deepEqual(base64UrlToUint8Array("-_8"), new Uint8Array([0xfb, 0xff]))
  assert.deepEqual(base64UrlToUint8Array("AQID"), new Uint8Array([1, 2, 3]))
  assert.deepEqual(base64UrlToUint8Array("AQI"), new Uint8Array([1, 2]))
  assert.deepEqual(base64UrlToUint8Array("AQI="), new Uint8Array([1, 2]))
  assert.deepEqual(base64UrlToUint8Array("AQ"), new Uint8Array([1]))
  assert.deepEqual(base64UrlToUint8Array(""), new Uint8Array([]))
  assert.deepEqual(base64UrlToUint8Array(KEY), KEY_BYTES)
  for (const bad of ["+/8", "a b", "AQ==x", "A", "AQIDB", "é"]) assert.equal(base64UrlToUint8Array(bad), null, bad)
})

test("clé VAPID : 65 octets commençant par 0x04, sinon null", () => {
  assert.deepEqual(vapidKeyBytes(KEY), KEY_BYTES)
  assert.equal(vapidKeyBytes(Buffer.from(KEY_BYTES.slice(0, 64)).toString("base64url")), null)
  const compressed = KEY_BYTES.slice()
  compressed[0] = 2
  assert.equal(vapidKeyBytes(Buffer.from(compressed).toString("base64url")), null)
  assert.equal(vapidKeyBytes(""), null)
})

test("sameKey : compare l'ArrayBuffer de l'abonnement à la clé du serveur", () => {
  assert.equal(sameKey(KEY_BYTES.slice().buffer, KEY_BYTES), true)
  const other = KEY_BYTES.slice()
  other[64] ^= 1
  assert.equal(sameKey(other.buffer, KEY_BYTES), false)
  assert.equal(sameKey(null, KEY_BYTES), false)
  assert.equal(sameKey(new Uint8Array(3), KEY_BYTES), false)
})

const EVENTS = [
  { code: "booking_new", label: "Nouvelle course" },
  { code: "payment_failed", label: "Paiement échoué ou incertain" },
  { code: "coherence_alert", label: "Alerte de cohérence" },
]

test("configuration : contrat GET /admin/push/vapid-public-key", () => {
  assert.deepEqual(parsePushConfig({ enabled: true, public_key: KEY, events: EVENTS }), {
    enabled: true,
    publicKey: KEY,
    events: EVENTS,
  })
  // Push désactivée côté serveur : liste gardée, pas de clé
  assert.deepEqual(parsePushConfig({ enabled: false, public_key: "", events: EVENTS }), {
    enabled: false,
    publicKey: "",
    events: EVENTS,
  })
  // enabled avec une clé illisible → traité comme désactivé (aucun abonnement possible)
  assert.equal(parsePushConfig({ enabled: true, public_key: "abc", events: EVENTS })?.enabled, false)
  // doublon ignoré, ordre de l'API gardé
  assert.deepEqual(parsePushConfig({ enabled: true, public_key: KEY, events: [...EVENTS, EVENTS[0]] })?.events, EVENTS)
  for (const bad of [
    null,
    {},
    { enabled: "true", public_key: KEY, events: EVENTS },
    { enabled: true, public_key: KEY },
    { enabled: true, public_key: KEY, events: [{ code: "Booking New", label: "x" }] },
    { enabled: true, public_key: KEY, events: [{ code: "booking_new", label: "" }] },
  ]) {
    assert.equal(parsePushConfig(bad), null, JSON.stringify(bad))
  }
})

const DEVICE = {
  id: "6f1c2b3a-1234-4abc-8def-0123456789ab",
  endpoint_host: "fcm.googleapis.com",
  device_label: "Android · Chrome",
  events: ["booking_new"],
  active: true,
  failure_count: 0,
  created_at: "2026-11-30T10:00:00Z",
  updated_at: "2026-11-30T10:00:00Z",
  last_success_at: null,
  last_failure_at: null,
  disabled_at: null,
}

test("abonnement : objet de l'API et réponse du test", () => {
  assert.deepEqual(parsePushDevice(DEVICE), { id: DEVICE.id, events: ["booking_new"], active: true })
  assert.equal(parsePushDevice({ ...DEVICE, id: "12" }), null)
  assert.equal(parsePushDevice({ ...DEVICE, events: null }), null)
  assert.deepEqual(parsePushTestResult({ status: "sent", subscription: DEVICE })?.id, DEVICE.id)
  assert.equal(parsePushTestResult({ status: "queued", subscription: DEVICE }), null)
  assert.equal(parsePushTestResult(DEVICE), null)
})

test("événements choisis : codes proposés par l'API seulement, dans son ordre, sans doublon", () => {
  assert.deepEqual(selectedEvents(["coherence_alert", "inconnu", "booking_new", "booking_new"], EVENTS), [
    "booking_new",
    "coherence_alert",
  ])
  assert.deepEqual(selectedEvents([], EVENTS), [])
})

const SUB_JSON = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  expirationTime: null,
  keys: { p256dh: KEY, auth: "AAECAwQFBgcICQoLDA0ODw" },
}

test("corps POST /admin/push/subscriptions : depuis PushSubscription.toJSON()", () => {
  // Resynchronisation à l'ouverture : ni événements ni libellé (inchangés côté API)
  assert.deepEqual(buildSubscriptionBody(SUB_JSON), { endpoint: SUB_JSON.endpoint, keys: SUB_JSON.keys })
  // Activation : événements et libellé (borné à 100 caractères, vide → absent)
  assert.deepEqual(
    buildSubscriptionBody(SUB_JSON, { events: ["booking_new", "booking_new"], deviceLabel: "  iPhone · Safari " }),
    { endpoint: SUB_JSON.endpoint, keys: SUB_JSON.keys, device_label: "iPhone · Safari", events: ["booking_new"] },
  )
  assert.equal(buildSubscriptionBody(SUB_JSON, { deviceLabel: "é".repeat(150) })?.device_label, "é".repeat(100))
  assert.equal(buildSubscriptionBody(SUB_JSON, { deviceLabel: "  " })?.device_label, undefined)
  assert.deepEqual(buildSubscriptionBody(SUB_JSON, { events: [] })?.events, [])
  // Abonnement incomplet ou non HTTPS : rien n'est envoyé
  assert.equal(buildSubscriptionBody({ endpoint: SUB_JSON.endpoint }), null)
  assert.equal(buildSubscriptionBody({ ...SUB_JSON, endpoint: "http://push.example/x" }), null)
  assert.equal(buildSubscriptionBody(null), null)
})

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  ipadOs: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0",
}

test("appareil : iOS détecté (iPadOS se dit Mac mais tactile) et libellé lisible", () => {
  assert.equal(isIosDevice(UA.iphone), true)
  assert.equal(isIosDevice(UA.ipadOs, 5), true)
  assert.equal(isIosDevice(UA.ipadOs, 0), false)
  assert.equal(isIosDevice(UA.android, 5), false)
  assert.equal(deviceLabel(UA.iphone), "iPhone · Safari")
  assert.equal(deviceLabel(UA.ipadOs, 5), "iPad · Safari")
  assert.equal(deviceLabel(UA.ipadOs), "Mac · Safari")
  assert.equal(deviceLabel(UA.android), "Android · Chrome")
  assert.equal(deviceLabel(UA.windowsEdge), "Windows · Edge")
  assert.equal(deviceLabel(UA.macFirefox), "Mac · Firefox")
  assert.equal(deviceLabel(""), "Navigateur")
})

const CAPABLE: PushEnvironment = {
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  isIos: false,
  isStandalone: false,
  permission: "default",
}

test("état sur cet appareil", () => {
  // iPhone dans Safari (pas d'API push hors écran d'accueil) → installer d'abord
  const iosSafari = { ...CAPABLE, isIos: true, hasPushManager: false, hasNotification: false }
  assert.equal(pushState(iosSafari, true, false), "ios-install")
  // iPhone, app de l'écran d'accueil mais iOS < 16.4 (aucune API) → non pris en charge
  assert.equal(pushState({ ...iosSafari, isStandalone: true }, true, false), "unsupported")
  // iPhone installé, iOS 16.4+ → comme les autres
  assert.equal(pushState({ ...CAPABLE, isIos: true, isStandalone: true }, true, false), "disabled")
  assert.equal(pushState({ ...CAPABLE, hasServiceWorker: false }, true, false), "unsupported")
  assert.equal(pushState({ ...CAPABLE, hasPushManager: false }, true, false), "unsupported")
  assert.equal(pushState(CAPABLE, false, false), "server-off")
  assert.equal(pushState({ ...CAPABLE, permission: "denied" }, true, false), "denied")
  assert.equal(pushState(CAPABLE, true, false), "disabled")
  assert.equal(pushState({ ...CAPABLE, permission: "granted" }, true, false), "disabled")
  assert.equal(pushState({ ...CAPABLE, permission: "granted" }, true, true), "enabled")
  // enregistré mais permission retirée depuis → plus activé
  assert.equal(pushState({ ...CAPABLE, permission: "default" }, true, true), "disabled")
  assert.equal(pushState({ ...CAPABLE, permission: "denied" }, true, true), "denied")
})

test("textes : nom de l'app installée (T24h Admin), iOS 16.4 pour les iPhone non pris en charge", () => {
  assert.match(PUSH_STATE_TEXT["ios-install"].help, /Ouvrez ensuite T24h Admin/)
  assert.match(PUSH_STATE_TEXT.denied.help, /Notifications → T24h Admin/)
  assert.match(PUSH_STATE_TEXT.unsupported.help, /iOS 16\.4 ou plus récent/)
  for (const t of Object.values(PUSH_STATE_TEXT)) assert.doesNotMatch(t.help, /Transport24h/)
})

test("messages d'erreur : 404 / 410 / 502 du test, sinon errorMessage", () => {
  assert.equal(pushErrorMessage(new ApiError(404, "abonnement introuvable")), PUSH_NOT_REGISTERED_MESSAGE)
  assert.equal(pushErrorMessage(new ApiError(409, "trop d'appareils (20 au plus)")), "Trop d'appareils (20 au plus)")
  assert.equal(pushErrorMessage(new ApiError(503, "push désactivée")), "Service momentanément indisponible, réessayez.")
  assert.equal(pushErrorMessage(new ApiError(429, "x", 12)), "Trop de demandes en ce moment, réessayez dans 12 s.")
  assert.equal(pushErrorMessage(new ApiError(500, "pq: boom")), "Action impossible pour le moment, réessayez.")
  assert.equal(pushTestErrorMessage(new ApiError(410, "abonnement expiré")), PUSH_GONE_MESSAGE)
  assert.equal(pushTestErrorMessage(new ApiError(502, "service push injoignable")), PUSH_SEND_FAILED_MESSAGE)
  assert.equal(pushTestErrorMessage(new ApiError(404, "x")), PUSH_NOT_REGISTERED_MESSAGE)
  assert.equal(needsResubscribe(new ApiError(410, "x")), true)
  assert.equal(needsResubscribe(new ApiError(404, "x")), true)
  assert.equal(needsResubscribe(new ApiError(502, "x")), false)
  assert.equal(needsResubscribe(new Error("x")), false)
})

test("manifeste de l'admin : installable, ouvre le tableau de bord, icônes 192 et 512", async () => {
  const res = manifestGET()
  assert.match(res.headers.get("content-type") ?? "", /^application\/manifest\+json/)
  const m = await res.json()
  assert.equal(m.start_url, "/admin/dashboard")
  assert.equal(m.display, "standalone")
  assert.ok(m.name && m.short_name && m.theme_color && m.background_color)
  assert.deepEqual(
    m.icons.map((i: { src: string; sizes: string; type: string }) => [i.src, i.sizes, i.type]),
    [
      ["/icons/icon-192.png", "192x192", "image/png"],
      ["/icons/icon-512.png", "512x512", "image/png"],
    ],
  )
})
