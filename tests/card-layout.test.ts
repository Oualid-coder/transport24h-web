// Admin sur téléphone et tablette (sujet 72) : tableaux en cartes sous 1024 px, menu en tiroir. Lancer : npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { CARD_LAYOUT_QUERY, cardLayoutSnapshot, subscribeCardLayout } from "../lib/card-layout"

// Faux matchMedia : largeur réglable, écouteurs « change » comptés.
function fakeWindow(width: number) {
  const listeners = new Set<() => void>()
  const win = {
    width,
    queries: [] as string[],
    matchMedia(query: string) {
      win.queries.push(query)
      return {
        matches: win.width < 1024,
        addEventListener: (_: string, cb: () => void) => listeners.add(cb),
        removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
      } as unknown as MediaQueryList // contrat minimal de MediaQueryList pour le test
    },
    resize(w: number) {
      win.width = w
      for (const cb of listeners) cb()
    },
    listeners,
  }
  return win
}

test("seuil des cartes : même seuil que le tiroir du menu (lg = 64rem = 1024 px)", () => {
  assert.equal(CARD_LAYOUT_QUERY, "(width < 64rem)")
  const sidebar = readFileSync(new URL("../components/admin-sidebar.tsx", import.meta.url), "utf8")
  assert.match(sidebar, /matchMedia\("\(min-width: 64rem\)"\)/)
})

test("cartes sous 1024 px, tableau à partir de 1024 px", () => {
  for (const [width, cards] of [[360, true], [390, true], [768, true], [1023, true], [1024, false], [1440, false]] as const) {
    const win = fakeWindow(width)
    assert.equal(cardLayoutSnapshot(win), cards, `${width} px`)
    assert.deepEqual(win.queries, [CARD_LAYOUT_QUERY])
  }
})

test("changement de largeur : l'abonné est prévenu, puis désabonné", () => {
  const win = fakeWindow(1280)
  let calls = 0
  const unsubscribe = subscribeCardLayout(() => calls++, win)
  assert.equal(win.listeners.size, 1)
  win.resize(390)
  assert.equal(calls, 1)
  assert.equal(cardLayoutSnapshot(win), true)
  unsubscribe()
  assert.equal(win.listeners.size, 0)
  win.resize(1280)
  assert.equal(calls, 1)
})

// Les pages à tableaux rendent les cartes OU le tableau (un seul état par ligne, aucun id en double).
const TABLE_PAGES = [
  "app/(admin)/admin/companies/page.tsx",
  "app/(admin)/admin/credit-notes/page.tsx",
  "app/(admin)/admin/drivers/page.tsx",
  "app/(admin)/admin/pricing/page.tsx",
  "app/(admin)/admin/stripe-reconciliation/page.tsx",
  "components/BookingsReport.tsx",
]

test("pages admin à tableaux : rendu en cartes piloté par useCardLayout, détail repliable", () => {
  for (const file of TABLE_PAGES) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
    assert.match(src, /useCardLayout\(\)/, file)
    assert.match(src, /cards \?|cards && /, file)
    // Plus de largeur minimale forcée sous 1024 px : les cartes remplacent le défilement du tableau
    assert.doesNotMatch(src, /max-lg:min-w-\[/, file)
    if (!file.includes("pricing")) assert.match(src, /<CardDetails>|aria-expanded=\{open\}/, file)
  }
})

test("menu admin : liens dans un tableau, fermeture au changement de page", () => {
  const src = readFileSync(new URL("../components/admin-sidebar.tsx", import.meta.url), "utf8")
  assert.match(src, /const NAV_ITEMS = \[/)
  assert.match(src, /NAV_ITEMS\.map\(/)
  assert.match(src, /aria-expanded=\{open\}/)
  assert.match(src, /aria-controls="admin-sidebar"/)
  // Retour arrière du navigateur ou lien de la page : le tiroir se ferme (usePathname)
  assert.match(src, /usePathname\(\)/)
  assert.match(src, /if \(menuPath !== pathname\) \{\s*setMenuPath\(pathname\)\s*setOpen\(false\)/)
})

test("tarification : chaque champ a un libellé accessible (l'en-tête de colonne disparaît en carte)", () => {
  const src = readFileSync(new URL("../app/(admin)/admin/pricing/page.tsx", import.meta.url), "utf8")
  const inputs = src.match(/<Input\b[\s\S]*?\/>/g) ?? []
  assert.equal(inputs.length, 3)
  for (const input of inputs) assert.match(input, /aria-label=\{`[^`]+`\}/)
})

test("menu admin : tabulation confinée au tiroir, focus rendu au bouton à la fermeture", () => {
  const src = readFileSync(new URL("../components/admin-sidebar.tsx", import.meta.url), "utf8")
  assert.match(src, /e\.key === "Tab"/)
  assert.match(src, /active\.closest\("#admin-sidebar"\)\) menuButton\?\.focus\(\)/)
})

test("1024–1279 px : tableaux entreprises et chauffeurs défilent dans leur cadre, prix des cartes à la ligne", () => {
  for (const file of ["app/(admin)/admin/companies/page.tsx", "app/(admin)/admin/drivers/page.tsx"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
    assert.match(src, /overflow-hidden rounded-lg border border-border lg:max-xl:overflow-x-auto/, file)
  }
  const card = readFileSync(new URL("../components/admin/BookingCard.tsx", import.meta.url), "utf8")
  assert.match(card, /justify-between max-xl:flex-wrap max-xl:gap-2/)
})
