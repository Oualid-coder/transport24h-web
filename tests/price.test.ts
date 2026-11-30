import { test } from "node:test"
import assert from "node:assert/strict"
import {
  TTC_UNKNOWN_NOTE,
  formatEuros,
  payButtonLabel,
  priceAmounts,
  priceChanged,
  priceLines,
  ttcCents,
  vatRateLabel,
} from "../lib/price"

test("prix : comparaison au centime", () => {
  assert.equal(priceChanged(120, 120), false)
  assert.equal(priceChanged(120, 120.004), false)
  assert.equal(priceChanged(120, 120.01), true)
  assert.equal(priceChanged(0.1 + 0.2, 0.3), false)
})

// Valeurs de référence produites par la formule Go du débit de l'API
// (int64(math.Round(ht*(1+taux/100)*100)), internal/service/payment.go) : [HT en centimes, taux, TTC en centimes].
const VECTEURS_API: Array<[number, number, number]> = [
  [1, 5.5, 1], [5, 5.5, 5], [29, 5.5, 31], [105, 5.5, 111], [1005, 5.5, 1060], [3335, 5.5, 3518], [9995, 5.5, 10545], [12345, 5.5, 13024],
  [1, 10, 1], [5, 10, 6], [29, 10, 32], [105, 10, 116], [1005, 10, 1106], [3335, 10, 3669], [9995, 10, 10995], [12345, 10, 13580],
  [1, 20, 1], [5, 20, 6], [29, 20, 35], [105, 20, 126], [1005, 20, 1206], [3335, 20, 4002], [9995, 20, 11994], [12345, 20, 14814],
]

// Cas d'un centime : le produit flottant tombe juste sous le demi-centime, l'API débite un centime
// de moins que l'arrondi décimal « exact ». Le site doit afficher le montant de l'API.
const CAS_UN_CENTIME: Array<[number, number, number]> = [
  [900, 5.5, 949], [1100, 5.5, 1160], [1700, 5.5, 1793], [100100, 5.5, 105605],
  [115, 10, 126], [1715, 10, 1886], [3305, 10, 3635], [6485, 10, 7133],
]

test("ttcCents : mêmes montants que le débit de l'API à 5,5 %, 10 % et 20 %", () => {
  for (const [ht, taux, ttc] of VECTEURS_API) {
    assert.equal(ttcCents(ht / 100, taux), ttc, `${ht} c à ${taux} %`)
  }
})

test("ttcCents : cas d'un centime, comme l'API et non comme l'arrondi décimal", () => {
  for (const [ht, taux, ttc] of CAS_UN_CENTIME) {
    assert.equal(ttcCents(ht / 100, taux), ttc, `${ht} c à ${taux} %`)
  }
  // 100,00 € HT à 20 % = 120,00 € ; 99,99 € HT à 20 % = 119,988 → 119,99 €
  assert.equal(ttcCents(100, 20), 12000)
  assert.equal(ttcCents(99.99, 20), 11999)
})

test("priceAmounts : le TTC de l'API est repris tel quel, jamais recalculé", () => {
  // price_ttc volontairement différent du calcul : c'est lui qui s'affiche
  assert.deepEqual(priceAmounts({ price_ht: 100, price_ttc: 119.99, vat_rate: 20 }), {
    htCents: 10000, ttcCents: 11999, vatRate: 20,
  })
  // euros flottants → centimes entiers
  assert.equal(priceAmounts({ price_ht: 9, price_ttc: 9.49, vat_rate: 5.5 })?.ttcCents, 949)
  assert.equal(priceAmounts({ price_ht: 0.1 + 0.2, price_ttc: 0.36, vat_rate: 20 })?.htCents, 30)
})

test("priceAmounts : taux sans montant → calcul unique ; ni l'un ni l'autre → aucun TTC inventé", () => {
  assert.deepEqual(priceAmounts({ price_ht: 9, vat_rate: 5.5 }), { htCents: 900, ttcCents: 949, vatRate: 5.5 })
  assert.deepEqual(priceAmounts({ price_ht: 100 }), { htCents: 10000, ttcCents: null, vatRate: null })
  assert.deepEqual(priceAmounts({ price_ht: 100, price_ttc: null, vat_rate: null }), { htCents: 10000, ttcCents: null, vatRate: null })
})

test("priceAmounts : prix masqué (compte entreprise) ou hors contrat → null", () => {
  assert.equal(priceAmounts({}), null)
  assert.equal(priceAmounts({ price_ht: undefined, price_ttc: 120 }), null)
  assert.equal(priceAmounts({ price_ht: Number.NaN }), null)
  assert.equal(priceAmounts({ price_ht: -1 }), null)
})

test("formatEuros : format français, centimes entiers", () => {
  assert.equal(formatEuros(12000), "120,00 €")
  assert.equal(formatEuros(949), "9,49 €")
  assert.equal(formatEuros(5), "0,05 €")
  assert.equal(formatEuros(0), "0,00 €")
  assert.equal(formatEuros(123456), "1 234,56 €")
  assert.equal(formatEuros(123456789), "1 234 567,89 €")
  assert.equal(formatEuros(-1050), "-10,50 €")
})

test("vatRateLabel et payButtonLabel", () => {
  assert.equal(vatRateLabel(20), "20")
  assert.equal(vatRateLabel(5.5), "5,5")
  assert.equal(vatRateLabel(10), "10")
  assert.equal(payButtonLabel(12000), "Payer et réserver – 120,00 € TTC")
  assert.equal(payButtonLabel(123456), "Payer et réserver – 1 234,56 € TTC")
})

test("priceLines : TTC en principal, HT en secondaire ; sans TTC connu, le HT annoncé comme tel", () => {
  assert.deepEqual(priceLines({ htCents: 10000, ttcCents: 12000, vatRate: 20 }), {
    label: "Prix TTC", main: "120,00 €", secondary: "dont TVA 20 % — 100,00 € HT",
  })
  assert.equal(priceLines({ htCents: 900, ttcCents: 949, vatRate: 5.5 }).secondary, "dont TVA 5,5 % — 9,00 € HT")
  assert.equal(priceLines({ htCents: 10000, ttcCents: 12000, vatRate: null }).secondary, "soit 100,00 € HT")
  assert.deepEqual(priceLines({ htCents: 10000, ttcCents: null, vatRate: null }), {
    label: "Prix HT", main: "100,00 €", secondary: TTC_UNKNOWN_NOTE,
  })
})
