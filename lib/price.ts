// Deux montants TTC (en euros) diffèrent-ils au centime près ?
export function priceChanged(before: number, after: number): boolean {
  return Math.round(before * 100) !== Math.round(after * 100)
}

// Montant TTC en centimes à partir du HT (euros) et du taux (%). SEULE fonction de calcul du TTC
// du site : même opération et même arrondi que le débit de l'API
// (eurosToCents(PriceHT * (1 + VatRate/100)) = math.Round(x * 100), internal/service/payment.go).
// Elle ne sert que si l'API donne le taux sans le montant ; aucun taux n'est supposé par le site.
export function ttcCents(priceHT: number, vatRate: number): number {
  return Math.round(priceHT * (1 + vatRate / 100) * 100)
}

// Montants d'un devis ou d'une course, en centimes.
export interface PriceAmounts {
  htCents: number
  // null : l'API n'a fourni ni montant TTC ni taux (devis d'une API antérieure). Le site n'invente
  // alors aucun TTC : il affiche le HT, « TVA en sus ».
  ttcCents: number | null
  vatRate: number | null
}

function isAmount(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0
}

// Le TTC fourni par l'API (price_ttc, en euros au centime) est repris tel quel : c'est le montant
// débité. Il n'est calculé (ttcCents) que si l'API donne le taux sans le montant.
// null si l'API masque le prix (compte entreprise).
export function priceAmounts(p: {
  price_ht?: number | null
  price_ttc?: number | null
  vat_rate?: number | null
}): PriceAmounts | null {
  if (!isAmount(p.price_ht)) return null
  const vatRate = isAmount(p.vat_rate) ? p.vat_rate : null
  let ttc: number | null = null
  if (isAmount(p.price_ttc)) ttc = Math.round(p.price_ttc * 100)
  else if (vatRate !== null) ttc = ttcCents(p.price_ht, vatRate)
  return { htCents: Math.round(p.price_ht * 100), ttcCents: ttc, vatRate }
}

// Centimes → « 1 234,56 € » (espace fine insécable des milliers, espace insécable avant €).
export function formatEuros(cents: number): string {
  const sign = cents < 0 ? "-" : ""
  const abs = Math.abs(Math.round(cents))
  const euros = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")
  return `${sign}${euros},${String(abs % 100).padStart(2, "0")} €`
}

// Taux en % pour l'affichage : 20 → « 20 », 5.5 → « 5,5 » (comme domain.VatRateLabel de l'API).
export function vatRateLabel(rate: number): string {
  return String(rate).replace(".", ",")
}

// Libellé du bouton qui déclenche le débit : montant réellement débité, format français.
export function payButtonLabel(ttc: number): string {
  return `Payer et réserver – ${formatEuros(ttc)} TTC`
}

export const TTC_UNKNOWN_NOTE = "TVA en sus : le prix TTC vous est indiqué avant le paiement."

// Affichage du prix à un particulier : le TTC en prix principal, le HT en mention secondaire.
// Sans TTC connu (API antérieure) : le HT, annoncé comme tel, jamais un TTC supposé.
export function priceLines(a: PriceAmounts): { label: string; main: string; secondary: string } {
  if (a.ttcCents === null) {
    return { label: "Prix HT", main: formatEuros(a.htCents), secondary: TTC_UNKNOWN_NOTE }
  }
  const ht = `${formatEuros(a.htCents)} HT`
  return {
    label: "Prix TTC",
    main: formatEuros(a.ttcCents),
    secondary: a.vatRate === null ? `soit ${ht}` : `dont TVA ${vatRateLabel(a.vatRate)} % — ${ht}`,
  }
}
