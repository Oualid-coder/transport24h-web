// Service worker de l'administration (portée /admin/, enregistré par /admin/notifications).
// Rôle unique : afficher les notifications push et ouvrir la bonne page au toucher.
// Aucun cache : ni pages admin, ni données, ni hors-ligne (pas de gestionnaire « fetch »).
// Testé en node par tests/push-sw.test.ts.

const DEFAULT_TITLE = "Transport24h"
const DEFAULT_PATH = "/admin/dashboard"
const ICON = "/icons/icon-192.png"

self.addEventListener("install", () => {
  // Nouvelle version active sans attendre la fermeture des onglets (elle ne gère que la push).
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim())
})

// Texte court, sans caractère de contrôle ; repli si absent.
function cleanText(value, max, fallback) {
  if (typeof value !== "string") return fallback
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()
  return text ? text.slice(0, max) : fallback
}

// Chemin ouvert au toucher : chemin de l'admin de CE site seulement (« /admin/… », contrat API).
// Toute autre origine (URL absolue, « //hôte », « /\\hôte »), tout schéma (javascript:, data:…),
// tout chemin hors /admin/ → page par défaut. Contrôle fait sur l'URL analysée (« /admin/../x »
// devient « /x », refusé). Renvoie un chemin relatif à l'origine (chemin + requête + fragment).
function safePath(raw, origin) {
  if (typeof raw !== "string") return DEFAULT_PATH
  let url
  try {
    url = new URL(raw, origin)
  } catch {
    return DEFAULT_PATH
  }
  if (url.origin !== origin || !url.pathname.startsWith("/admin/")) return DEFAULT_PATH
  return url.pathname + url.search + url.hash
}

// Charge utile JSON envoyée par l'API : { type, title, body, url }. Illisible → notification générique.
function readPayload(data) {
  if (!data) return {}
  try {
    const json = data.json()
    return json && typeof json === "object" ? json : {}
  } catch {
    return { body: cleanText(data.text(), 200, "") }
  }
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event.data)
  const origin = self.location.origin
  const options = {
    body: cleanText(payload.body, 300, "Nouvel événement dans l'administration."),
    icon: ICON,
    data: { url: safePath(payload.url, origin) },
  }
  // Une notification par type (contrat API) : la suivante du même type remplace la précédente
  // et sonne quand même (renotify, ignoré par Safari).
  const tag = cleanText(payload.type, 64, "")
  if (tag) {
    options.tag = tag
    options.renotify = true
  }
  event.waitUntil(self.registration.showNotification(cleanText(payload.title, 100, DEFAULT_TITLE), options))
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const origin = self.location.origin
  // data.url revalidée : seul un chemin de ce site est ouvert.
  const data = event.notification.data
  const url = new URL(safePath(data ? data.url : null, origin), origin).href
  event.waitUntil(openOrFocus(url))
})

// Onglet déjà ouvert sur cette URL → mis au premier plan ; sinon un onglet du site est amené
// sur l'URL ; sinon nouvelle fenêtre.
async function openOrFocus(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
  const same = windows.find((c) => c.url === url)
  if (same) return same.focus()
  const ours = windows.find((c) => new URL(c.url).origin === self.location.origin && "navigate" in c)
  if (ours) {
    try {
      const focused = await ours.focus()
      return await focused.navigate(url)
    } catch {
      // navigate() refusé (onglet non contrôlé) : nouvelle fenêtre
    }
  }
  return self.clients.openWindow(url)
}
