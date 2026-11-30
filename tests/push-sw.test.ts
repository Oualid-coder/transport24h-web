// Service worker de l'admin (public/sw.js) exécuté dans un bac à sable node : affichage des
// notifications push et ouverture au toucher (chemins /admin/ du site seulement).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"

const ORIGIN = "https://transport24h.fr"
const SOURCE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")

type Listener = (event: FakeEvent) => void
interface FakeEvent {
  data?: unknown
  notification?: { data: unknown; close: () => void }
  waitUntil: (p: Promise<unknown>) => void
}
interface FakeClient {
  url: string
  focus: () => Promise<FakeClient>
  navigate: (url: string) => Promise<FakeClient>
}

function loadWorker(windows: string[] = [], options: { navigateFails?: boolean } = {}) {
  const listeners: Record<string, Listener> = {}
  const shown: { title: string; options: Record<string, unknown> }[] = []
  const log: string[] = []
  const clients: FakeClient[] = windows.map((url) => {
    const c: FakeClient = {
      url,
      focus: async () => {
        log.push(`focus ${url}`)
        return c
      },
      navigate: async (to) => {
        if (options.navigateFails) throw new TypeError("non contrôlé")
        log.push(`navigate ${url} → ${to}`)
        return c
      },
    }
    return c
  })
  const self = {
    location: new URL(ORIGIN + "/sw.js"),
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn
    },
    skipWaiting: () => undefined,
    registration: {
      showNotification: async (title: string, opts: Record<string, unknown>) => {
        shown.push({ title, options: opts })
      },
    },
    clients: {
      claim: async () => undefined,
      matchAll: async () => clients,
      openWindow: async (url: string) => {
        log.push(`open ${url}`)
        return null
      },
    },
  }
  vm.runInNewContext(SOURCE, { self, URL, console })
  async function dispatch(type: string, event: Omit<FakeEvent, "waitUntil">) {
    const pending: Promise<unknown>[] = []
    listeners[type]({ ...event, waitUntil: (p) => pending.push(p) })
    await Promise.all(pending)
  }
  return { listeners, shown, log, dispatch }
}

const pushData = (value: unknown) => ({
  json: () => (typeof value === "string" ? JSON.parse(value) : value),
  text: () => (typeof value === "string" ? value : JSON.stringify(value)),
})

test("aucun cache ni interception réseau : seulement install, activate, push, notificationclick", () => {
  const w = loadWorker()
  assert.deepEqual(Object.keys(w.listeners).sort(), ["activate", "install", "notificationclick", "push"])
  assert.doesNotMatch(SOURCE, /caches\.|addEventListener\("fetch"/)
})

test("push : titre, texte, icône, data.url et tag = type (contrat de l'API)", async () => {
  const w = loadWorker()
  await w.dispatch("push", {
    data: pushData({ type: "booking_new", title: "Nouvelle course", body: "Course #A1B2C3D4 — 120,00 € TTC", url: "/admin/dashboard?tab=new" }),
  })
  assert.equal(w.shown.length, 1)
  assert.equal(w.shown[0].title, "Nouvelle course")
  assert.equal(w.shown[0].options.body, "Course #A1B2C3D4 — 120,00 € TTC")
  assert.equal(w.shown[0].options.icon, "/icons/icon-192.png")
  // Pas de badge : l'icône opaque deviendrait un carré blanc (masque de Chrome Android)
  assert.equal(w.shown[0].options.badge, undefined)
  assert.equal(w.shown[0].options.tag, "booking_new")
  assert.deepEqual({ ...(w.shown[0].options.data as object) }, { url: "/admin/dashboard?tab=new" })
})

test("push : charge vide ou illisible → notification générique quand même (userVisibleOnly)", async () => {
  const w = loadWorker()
  await w.dispatch("push", { data: null })
  await w.dispatch("push", { data: pushData("pas du json") })
  assert.equal(w.shown.length, 2)
  assert.equal(w.shown[0].title, "Transport24h")
  assert.equal((w.shown[0].options.data as { url: string }).url, "/admin/dashboard")
  assert.equal(w.shown[0].options.tag, undefined)
  assert.equal(w.shown[1].options.body, "pas du json")
})

test("push : URL hors admin ou d'une autre origine → /admin/dashboard", async () => {
  const refused = [
    "https://evil.example/admin/x",
    "//evil.example/admin/x",
    "/\\evil.example/admin",
    "\\\\evil.example",
    "javascript:alert(1)",
    "data:text/html,x",
    "admin/dashboard",
    "/login",
    "/admin",
    "/admin/../login",
    "/admin/%2e%2e/login",
    "/\t/evil.example/admin/",
    `${ORIGIN}/admin/dashboard`,
    42,
    null,
  ]
  for (const url of refused) {
    const w = loadWorker()
    await w.dispatch("push", { data: pushData({ title: "t", body: "b", url }) })
    const target = (w.shown[0].options.data as { url: string }).url
    assert.equal(target, "/admin/dashboard", String(url))
  }
})

test("clic : onglet déjà sur l'URL → mis au premier plan, rien d'ouvert", async () => {
  const w = loadWorker([`${ORIGIN}/admin/partners`, `${ORIGIN}/admin/dashboard`])
  let closed = false
  await w.dispatch("notificationclick", {
    notification: { data: { url: "/admin/dashboard" }, close: () => (closed = true) },
  })
  assert.equal(closed, true)
  assert.deepEqual(w.log, [`focus ${ORIGIN}/admin/dashboard`])
})

test("clic : autre onglet du site → focus puis navigation ; sinon nouvelle fenêtre", async () => {
  const w = loadWorker([`${ORIGIN}/admin/partners`])
  await w.dispatch("notificationclick", { notification: { data: { url: "/admin/dashboard" }, close: () => {} } })
  assert.deepEqual(w.log, [`focus ${ORIGIN}/admin/partners`, `navigate ${ORIGIN}/admin/partners → ${ORIGIN}/admin/dashboard`])

  const none = loadWorker([])
  await none.dispatch("notificationclick", { notification: { data: { url: "/admin/partners" }, close: () => {} } })
  assert.deepEqual(none.log, [`open ${ORIGIN}/admin/partners`])

  // navigate refusé (onglet non contrôlé par le service worker) → nouvelle fenêtre
  const uncontrolled = loadWorker([`${ORIGIN}/cgv`], { navigateFails: true })
  await uncontrolled.dispatch("notificationclick", { notification: { data: { url: "/admin/dashboard" }, close: () => {} } })
  assert.deepEqual(uncontrolled.log, [`focus ${ORIGIN}/cgv`, `open ${ORIGIN}/admin/dashboard`])
})

test("clic : data.url falsifiée (autre origine, schéma) → /admin/dashboard du site, jamais ailleurs", async () => {
  for (const url of ["https://evil.example/", "//evil.example", "javascript:alert(1)", undefined]) {
    const w = loadWorker([])
    await w.dispatch("notificationclick", { notification: { data: url === undefined ? null : { url }, close: () => {} } })
    assert.deepEqual(w.log, [`open ${ORIGIN}/admin/dashboard`], String(url))
  }
})
