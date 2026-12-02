import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { PRIVACY_POLICY_VERSION, TERMS_VERSION, formatTermsDate } from "../lib/legal"
import { cancelTier } from "../lib/cancel-tier"

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")

// Texte affiché : entités JSX décodées, espaces et retours à la ligne du source réduits à un espace
const shown = (src: string) => src.replaceAll("&apos;", "'").replace(/\s+/g, " ")

const cgv = shown(read("../app/(client)/cgv/page.tsx"))
const politique = read("../app/(client)/politique-de-confidentialite/page.tsx")

// Textes décidés par le client le 2026-12-02, mot pour mot (ponctuation comprise)
const ARTICLE_3 =
  "Les prix sont indiqués toutes taxes comprises (TTC) pour les clients particuliers et hors taxes (HT) pour les clients professionnels. Le prix affiché au moment de la réservation est le prix facturé, sous réserve des cas de modification prévus aux présentes conditions."
const ANNULATION_APRES_HEURE =
  "Toute annulation demandée après la date et l'heure prévues de la prestation, ainsi que l'absence du client au rendez-vous, n'ouvre droit à aucun remboursement : le créneau et le véhicule ont été réservés exclusivement pour le client."
const HAUSSE_DE_PRIX =
  "Toute modification du prix après paiement fait l'objet d'une information préalable du client par e-mail et d'un échange téléphonique ; aucun complément n'est débité sans l'accord du client."

// Texte d'un article : de son titre au titre suivant
function article(title: string): string {
  const start = cgv.indexOf(title)
  assert.ok(start >= 0, `article « ${title} » introuvable`)
  const next = cgv.indexOf("<h2", start)
  return cgv.slice(start, next === -1 ? undefined : next)
}

test("CGV : article 3 = texte du client, ancien texte HT et « aucun supplément » retirés", () => {
  const a3 = article("3. Tarifs et TVA")
  assert.ok(a3.includes(ARTICLE_3))
  assert.ok(!cgv.includes("exprimés en euros hors taxes"))
  assert.ok(!cgv.includes("aucun supplément"))
  assert.ok(!cgv.includes("prix définitif"))
})

test("CGV : annulation après l'heure dans l'article 6, hausse de prix dans l'article 5", () => {
  assert.ok(article("6. Annulation et remboursement").includes(ANNULATION_APRES_HEURE))
  assert.ok(article("5. Paiement").includes(HAUSSE_DE_PRIX))
  for (const t of [ARTICLE_3, ANNULATION_APRES_HEURE, HAUSSE_DE_PRIX]) {
    assert.equal(cgv.split(t).length - 1, 1, "chaque texte figure une seule fois")
  }
})

test("CGV : médiateur et responsabilités toujours à compléter, bandeau maintenu", () => {
  assert.ok(cgv.includes("[coordonnées du médiateur à compléter]"))
  assert.ok(article("8. Responsabilités").includes("[À compléter — responsabilités respectives"))
  assert.ok(cgv.includes("Document en cours de finalisation"))
  assert.ok(cgv.includes("en cours de rédaction"))
})

test("versions : CGV au 2 décembre 2026 (2e version du jour), politique de confidentialité inchangée au 1er", () => {
  assert.equal(TERMS_VERSION, "2026-12-02.2")
  assert.equal(formatTermsDate(TERMS_VERSION), "2 décembre 2026")
  assert.equal(PRIVACY_POLICY_VERSION, "2026-12-01")
  assert.equal(formatTermsDate(PRIVACY_POLICY_VERSION), "1 décembre 2026")
  // La version envoyée à l'API couvre les deux textes : jamais plus ancienne que la politique
  assert.ok(TERMS_VERSION.slice(0, 10) >= PRIVACY_POLICY_VERSION.slice(0, 10))
  assert.ok(cgv.includes("Dernière mise à jour : {formatTermsDate(TERMS_VERSION)}"))
  assert.ok(politique.includes("Dernière mise à jour : {formatTermsDate(PRIVACY_POLICY_VERSION)}"))
})

// Fenêtre d'annulation : palier et « après l'heure » sur des dates, bornes comprises
test("cancelTier : paliers 100/50/0 et après l'heure, frontières à la milliseconde", () => {
  const at = "2026-12-02T10:00:00.000Z"
  const t = Date.parse(at)
  const H = 3_600_000
  const cases: [string, number, 0 | 50 | 100, boolean][] = [
    ["24 h + 1 ms avant", t - 24 * H - 1, 100, false],
    ["24 h pile avant", t - 24 * H, 50, false],
    ["2 h + 1 ms avant", t - 2 * H - 1, 50, false],
    ["2 h pile avant", t - 2 * H, 0, false],
    ["1 ms avant l'heure", t - 1, 0, false],
    ["heure exacte", t, 0, true],
    ["1 ms après l'heure", t + 1, 0, true],
    ["1 h après l'heure", t + H, 0, true],
  ]
  for (const [name, now, pct, past] of cases) {
    assert.deepEqual(cancelTier(at, now), { pct, past }, name)
  }
})

// La fenêtre lit l'horloge une seule fois et affiche exactement un des deux messages à 0 %
test("fenêtre d'annulation : une seule constante pour « après l'heure »", () => {
  const modal = read("../components/CancelBookingModal.tsx")
  assert.equal(modal.split("cancelTier(").length - 1, 1)
  assert.ok(!modal.includes("Date.now()"))
  assert.ok(modal.includes("{pct === 0 && past && ("))
  assert.ok(modal.includes("{pct === 0 && !past && ("))
})
