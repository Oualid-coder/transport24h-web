import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// Décision du client (2026-12-02) : l'activité est présentée uniquement sous ce libellé, mot pour mot
const LIBELLE = "Transport et livraison express de marchandises – camion avec chauffeur"

// Mots retirés, sans casse ni accents, singulier et pluriel (« débarrassé » n'est pas visé)
const INTERDITS = /d[eé]m[eé]nag|en[c]ombr|d[eé]barras\b/iu

// Entités HTML (&eacute;, &#233;, &#xE9;) et échappements JS (\u00e9) décodés avant la recherche
const char = (cp: number, raw: string) => (cp <= 0x10ffff ? String.fromCodePoint(cp) : raw)
function decode(src: string): string {
  return src
    .replace(/&eacute;/g, "é")
    .replace(/&Eacute;/g, "É")
    .replace(/&#x([0-9a-f]{1,6});?/gi, (raw, h: string) => char(parseInt(h, 16), raw))
    .replace(/&#([0-9]{1,7});?/g, (raw, d: string) => char(parseInt(d, 10), raw))
    .replace(/\\u([0-9a-f]{4})/gi, (raw, h: string) => char(parseInt(h, 16), raw))
}

const root = fileURLToPath(new URL("../", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")

function files(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = join(dir, name)
    return statSync(join(root, path)).isDirectory() ? files(path) : [path]
  })
}

test("aucun des mots retirés dans les pages, composants, métadonnées et fichiers publics", () => {
  const texts = [
    ...["app", "components", "lib", "public"]
      .flatMap(files)
      .filter((f) => /\.(tsx?|m?js|xml|txt|json|webmanifest|svg|css)$/.test(f)),
    "proxy.ts",
    "next.config.ts",
  ]
  assert.ok(texts.length > 50)
  assert.ok(texts.some((f) => f.endsWith(".svg")) && texts.some((f) => f.endsWith(".css")))
  for (const f of texts) {
    assert.doesNotMatch(decode(read(f)), INTERDITS, f)
  }
})

test("témoin : mots retirés détectés même écrits en entités HTML ou échappements JS", () => {
  for (const s of ["d&eacute;m&eacute;nagement", "D&Eacute;M&Eacute;NAGEMENTS", "d&#233;m&#xE9;nager", "d\\u00e9m\\u00e9nageur", "objets ENCOMBRANTS", "d&eacute;barras"]) {
    assert.match(decode(s), INTERDITS, s)
  }
  assert.doesNotMatch(decode("d&eacute;barrass&eacute; de ses s&eacute;parateurs"), INTERDITS)
})

test("métadonnées de la page d'accueil : libellé de l'activité dans le titre et la description", () => {
  const layout = read("app/layout.tsx")
  assert.ok(layout.includes(`title: "Transport24h — ${LIBELLE}",`))
  assert.ok(layout.includes(`"${LIBELLE}. Réservez en quelques clics.",`))
})

test("CGV article 2 et accueil : libellé de l'activité mot pour mot", () => {
  const cgv = read("app/(client)/cgv/page.tsx").replace(/\s+/g, " ")
  assert.ok(cgv.includes(`TRANSPORT24H.FR propose le service «&nbsp;${LIBELLE}&nbsp;»,`))
  assert.ok(read("app/(client)/page.tsx").includes(`${LIBELLE}.`))
})
