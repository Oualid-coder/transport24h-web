"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, Bell, BellOff, CheckCircle2, Loader2, Send, Smartphone } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  ApiError,
  deletePushDevice,
  getPushConfig,
  registerPushDevice,
  sendPushTest,
  updatePushEvents,
} from "@/lib/api"
import {
  PUSH_DISABLED_MESSAGE,
  PUSH_ENABLED_MESSAGE,
  PUSH_EVENTS_SAVED_MESSAGE,
  PUSH_LOAD_FALLBACK_MESSAGE,
  PUSH_NO_EVENT_MESSAGE,
  PUSH_PERMISSION_DENIED_MESSAGE,
  PUSH_STATE_TEXT,
  PUSH_SUBSCRIBE_FAILED_MESSAGE,
  PUSH_SW_SCOPE,
  PUSH_SW_URL,
  PUSH_TEST_SENT_MESSAGE,
  buildSubscriptionBody,
  deviceLabel,
  isIosDevice,
  needsResubscribe,
  pushErrorMessage,
  pushState,
  pushTestErrorMessage,
  sameKey,
  selectedEvents,
  vapidKeyBytes,
  type PushDevice,
  type PushEnvironment,
} from "@/lib/push"
import { errorMessage } from "@/lib/error-message"

const CONFIG_QUERY_KEY = ["admin-push-config"] as const
const deviceQueryKey = (publicKey: string) => ["admin-push-device", publicKey] as const

// ── Environnement du navigateur (lu après hydratation, relu au retour sur l'onglet) ──

let cachedEnv: PushEnvironment | null = null

function readEnvironment(): PushEnvironment {
  const nav = window.navigator as Navigator & { standalone?: boolean }
  const hasNotification = "Notification" in window
  const env: PushEnvironment = {
    hasServiceWorker: "serviceWorker" in nav,
    hasPushManager: "PushManager" in window,
    hasNotification,
    isIos: isIosDevice(nav.userAgent, nav.maxTouchPoints),
    isStandalone: nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches,
    permission: hasNotification ? Notification.permission : null,
  }
  // Même objet tant que rien ne change (exigence de useSyncExternalStore).
  if (cachedEnv && (Object.keys(env) as (keyof PushEnvironment)[]).every((k) => env[k] === cachedEnv?.[k])) {
    return cachedEnv
  }
  cachedEnv = env
  return env
}

// Permission modifiée dans les réglages pendant que la page est ouverte : relue au retour.
function subscribeEnvironment(onChange: () => void): () => void {
  window.addEventListener("focus", onChange)
  document.addEventListener("visibilitychange", onChange)
  return () => {
    window.removeEventListener("focus", onChange)
    document.removeEventListener("visibilitychange", onChange)
  }
}

// ── Service worker et abonnement du navigateur ───────────────────────────────

// pushManager.subscribe exige un service worker actif.
function activeRegistration(reg: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  const worker = reg.installing ?? reg.waiting
  if (reg.active || !worker) return Promise.resolve(reg)
  return new Promise((resolve, reject) => {
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated") resolve(reg)
      else if (worker.state === "redundant") reject(new Error("service worker rejeté"))
    })
  })
}

// Enregistrement du service worker (portée /admin/), une promesse par chargement de page.
let swRegistration: Promise<ServiceWorkerRegistration> | null = null
function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  swRegistration ??= navigator.serviceWorker.register(PUSH_SW_URL, { scope: PUSH_SW_SCOPE, updateViaCache: "none" })
  swRegistration.catch(() => {
    swRegistration = null // nouvel essai au prochain clic
  })
  return swRegistration
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration(PUSH_SW_SCOPE)
  return (await reg?.pushManager.getSubscription()) ?? null
}

// Ouverture de l'écran : abonnement du navigateur présent (même clé VAPID) → réenregistré auprès de
// l'API (contrat : idempotent, renvoie l'id de cet appareil, événements et libellé inchangés).
async function syncThisDevice(publicKey: string): Promise<PushDevice | null> {
  const key = vapidKeyBytes(publicKey)
  const sub = await currentSubscription()
  if (!key || !sub || !sameKey(sub.options.applicationServerKey, key)) return null
  const body = buildSubscriptionBody(sub.toJSON())
  return body ? registerPushDevice(body) : null
}

type Notice = { kind: "success" | "error"; message: string } | null
type Busy = "enable" | "save" | "test" | "disable" | null

export function PushSettings() {
  const queryClient = useQueryClient()
  const env = useSyncExternalStore(subscribeEnvironment, readEnvironment, () => null)
  // Relue à chaque rendu (getSnapshot) et au retour sur l'onglet : jamais de copie locale figée.
  const effectivePermission = env?.permission ?? null

  // Verrou synchrone : un double clic n'envoie qu'une action.
  const busyRef = useRef(false)
  const [busy, setBusy] = useState<Busy>(null)

  const config = useQuery({ queryKey: CONFIG_QUERY_KEY, queryFn: getPushConfig, enabled: env !== null })
  const publicKey = config.data?.enabled ? config.data.publicKey : ""
  const canSync =
    env !== null && env.hasServiceWorker && env.hasPushManager && publicKey !== "" && effectivePermission === "granted"
  const device = useQuery({
    queryKey: deviceQueryKey(publicKey),
    queryFn: () => syncThisDevice(publicKey),
    // Pas pendant « Activer » : l'autorisation vient d'être accordée et l'activation enregistre
    // elle-même l'appareil (sinon second POST concurrent, et un résultat null pourrait l'écraser).
    enabled: canSync && busy !== "enable",
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  const registered = canSync ? (device.data ?? null) : null

  // iOS : service worker enregistré dès l'ouverture de l'écran, pour qu'au toucher « Activer » il ne
  // reste que la demande d'autorisation puis l'abonnement (pas d'attente d'installation au clic).
  const pushPossible = env !== null && env.hasServiceWorker && env.hasPushManager && env.hasNotification && publicKey !== ""
  useEffect(() => {
    if (pushPossible) registerServiceWorker().catch(() => undefined)
  }, [pushPossible])

  // Cases : toutes cochées par défaut ; sinon les choix enregistrés de cet appareil.
  const [draft, setDraft] = useState<string[] | null>(null)
  const options = config.data?.events ?? []
  const checked = draft ?? (registered ? registered.events : options.map((o) => o.code))

  const [notice, setNotice] = useState<Notice>(null)

  const setRegistered = (d: PushDevice | null) => queryClient.setQueryData(deviceQueryKey(publicKey), d)

  async function run(kind: Exclude<Busy, null>, action: () => Promise<void>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(kind)
    setNotice(null)
    try {
      await action()
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  const handleEnable = () =>
    run("enable", async () => {
      const events = selectedEvents(checked, options)
      const key = vapidKeyBytes(publicKey)
      if (events.length === 0 || !key) return setNotice({ kind: "error", message: PUSH_NO_EVENT_MESSAGE })
      // iOS : la demande d'autorisation doit partir directement du toucher, avant toute autre attente.
      const result = Notification.permission === "granted" ? "granted" : await Notification.requestPermission()
      if (result !== "granted") return setNotice({ kind: "error", message: PUSH_PERMISSION_DENIED_MESSAGE })
      let body
      let sub: PushSubscription | null = null
      try {
        const reg = await activeRegistration(await registerServiceWorker())
        sub = await reg.pushManager.getSubscription()
        // Abonnement créé avec une ancienne clé VAPID : à refaire.
        if (sub && !sameKey(sub.options.applicationServerKey, key)) {
          await sub.unsubscribe()
          sub = null
        }
        // Copie dans un ArrayBuffer propre (type BufferSource attendu par subscribe).
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key.slice().buffer })
        body = buildSubscriptionBody(sub.toJSON(), {
          events,
          deviceLabel: deviceLabel(navigator.userAgent, navigator.maxTouchPoints),
        })
      } catch {
        return setNotice({ kind: "error", message: PUSH_SUBSCRIBE_FAILED_MESSAGE })
      }
      if (!body) return setNotice({ kind: "error", message: PUSH_SUBSCRIBE_FAILED_MESSAGE })
      try {
        setRegistered(await registerPushDevice(body))
        setDraft(null)
        setNotice({ kind: "success", message: PUSH_ENABLED_MESSAGE })
      } catch (err) {
        // Appareil refusé par l'API (409, 503…) : abonnement du navigateur retiré, sinon la
        // resynchronisation de l'écran le renverrait aussitôt, et en boucle à chaque ouverture.
        await sub?.unsubscribe().catch(() => undefined)
        setNotice({ kind: "error", message: pushErrorMessage(err) })
      }
    })

  const handleSave = () =>
    run("save", async () => {
      if (!registered) return
      const events = selectedEvents(checked, options)
      if (events.length === 0) return setNotice({ kind: "error", message: PUSH_NO_EVENT_MESSAGE })
      try {
        setRegistered(await updatePushEvents(registered.id, events))
        setDraft(null)
        setNotice({ kind: "success", message: PUSH_EVENTS_SAVED_MESSAGE })
      } catch (err) {
        if (needsResubscribe(err)) setRegistered(null)
        setNotice({ kind: "error", message: pushErrorMessage(err) })
      }
    })

  const handleTest = () =>
    run("test", async () => {
      if (!registered) return
      try {
        setRegistered(await sendPushTest(registered.id))
        setNotice({ kind: "success", message: PUSH_TEST_SENT_MESSAGE })
      } catch (err) {
        // 410 : l'API a supprimé l'abonnement (mort chez le service push) → abonnement local retiré aussi.
        if (err instanceof ApiError && err.status === 410) {
          await currentSubscription()
            .then((sub) => sub?.unsubscribe())
            .catch(() => undefined)
        }
        if (needsResubscribe(err)) setRegistered(null)
        setNotice({ kind: "error", message: pushTestErrorMessage(err) })
      }
    })

  const handleDisable = () =>
    run("disable", async () => {
      if (!registered) return
      try {
        await deletePushDevice(registered.id)
      } catch (err) {
        // 404 : déjà retiré côté API (autre onglet, autre session) → on termine côté navigateur.
        if (!(err instanceof ApiError && err.status === 404)) {
          return setNotice({ kind: "error", message: pushErrorMessage(err) })
        }
      }
      // Sans désabonnement du navigateur, la réouverture de l'écran réenregistrerait l'appareil.
      try {
        await (await currentSubscription())?.unsubscribe()
      } catch {
        // l'appareil est déjà retiré côté API : plus aucun envoi
      }
      setRegistered(null)
      setDraft(null)
      setNotice({ kind: "success", message: PUSH_DISABLED_MESSAGE })
    })

  // ── Rendu ──

  if (env === null || config.isPending) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" /> Chargement…
      </p>
    )
  }

  if (config.isError) {
    return (
      <LoadFailure
        message={errorMessage(config.error, PUSH_LOAD_FALLBACK_MESSAGE)}
        onRetry={() => void config.refetch()}
      />
    )
  }

  const state = pushState(
    { ...env, permission: effectivePermission },
    config.data.enabled,
    registered !== null,
  )
  const checking = canSync && device.isPending
  const text = PUSH_STATE_TEXT[state]
  const choosing = state === "disabled" || state === "enabled"
  const saved = registered ? selectedEvents(registered.events, options) : []
  const changed = registered !== null && selectedEvents(checked, options).join() !== saved.join()
  const toggle = (code: string, on: boolean) =>
    setDraft(on ? [...checked.filter((c) => c !== code), code] : checked.filter((c) => c !== code))

  return (
    <div className="max-w-2xl space-y-6">
      <section aria-labelledby="push-state-title" className="rounded-lg border border-border/60 bg-card p-4 sm:p-5">
        <div className="flex items-start gap-3">
          {state === "enabled" ? (
            <Bell className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
          ) : state === "ios-install" ? (
            <Smartphone className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <BellOff className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Sur cet appareil</p>
            <h2 id="push-state-title" className="text-lg font-semibold" data-push-state={checking ? "checking" : state}>
              {checking ? "Vérification…" : text.title}
            </h2>
            {!checking && <p className="text-sm text-muted-foreground">{text.help}</p>}
          </div>
        </div>
      </section>

      {device.isError && canSync && (
        <LoadFailure message={pushErrorMessage(device.error)} onRetry={() => void device.refetch()} />
      )}

      {choosing && !checking && !device.isError && (
        <fieldset className="space-y-2" disabled={busy !== null}>
          <legend className="mb-2 text-sm font-semibold">Événements à recevoir</legend>
          {options.map((o) => (
            <label
              key={o.code}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border/60 px-3 py-2 text-sm"
            >
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-primary"
                checked={checked.includes(o.code)}
                onChange={(e) => toggle(o.code, e.target.checked)}
              />
              <span className="min-w-0">{o.label}</span>
            </label>
          ))}
        </fieldset>
      )}

      {choosing && !checking && !device.isError && (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {state === "disabled" && (
            <Button className="min-h-11" onClick={handleEnable} disabled={busy !== null}>
              {busy === "enable" ? <Loader2 className="animate-spin" /> : <Bell />}
              Activer
            </Button>
          )}
          {state === "enabled" && (
            <>
              {changed && (
                <Button className="min-h-11" onClick={handleSave} disabled={busy !== null}>
                  {busy === "save" && <Loader2 className="animate-spin" />}
                  Enregistrer les choix
                </Button>
              )}
              <Button className="min-h-11" variant="outline" onClick={handleTest} disabled={busy !== null}>
                {busy === "test" ? <Loader2 className="animate-spin" /> : <Send />}
                Envoyer une notification de test
              </Button>
              <Button className="min-h-11" variant="destructive" onClick={handleDisable} disabled={busy !== null}>
                {busy === "disable" ? <Loader2 className="animate-spin" /> : <BellOff />}
                Désactiver sur cet appareil
              </Button>
            </>
          )}
        </div>
      )}

      {notice?.kind === "success" && (
        <p role="status" className="flex items-start gap-2 text-sm text-primary">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {notice.message}
        </p>
      )}
      {notice?.kind === "error" && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {notice.message}
        </p>
      )}
    </div>
  )
}

function LoadFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/30 p-4 text-sm sm:flex-row sm:items-center">
      <p className="flex flex-1 items-start gap-2 text-destructive">
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {message}
      </p>
      <Button className="min-h-11" variant="outline" onClick={onRetry}>
        Réessayer
      </Button>
    </div>
  )
}
