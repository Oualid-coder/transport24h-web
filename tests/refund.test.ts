import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canRefund,
  parseRefundCents,
  refundCapCents,
  refundFormError,
  refundInputValue,
  refundSummary,
} from "../lib/refund"
import type { BookingWithClient } from "../lib/types"

type B = Pick<
  BookingWithClient,
  "payment_status" | "status" | "price_ttc" | "charged_amount_cents" | "total_refunded_cents" | "refundable_cents"
>

// Course A des faits : prix passé de 18,00 à 5,00 HT après un débit de 21,60 €.
const courseA: B = {
  payment_status: "paid",
  status: "assigned",
  price_ttc: 6,
  charged_amount_cents: 2160,
  total_refunded_cents: 0,
  refundable_cents: 2160,
}
// Ancienne API : aucun des trois champs
// Variante de la course A (objet complet : pas de contrôle des propriétés en trop)
const a = (o: Partial<B>): B => ({ ...courseA, ...o })
const ancienne: B = { payment_status: "paid", status: "assigned", price_ttc: 6 }

// Texte comparable sans les espaces insécables de Intl
const flat = (s: string | null | undefined) => (s ?? "").replace(/[  ]/g, " ")

test("remboursement : plafond = remboursable de l'API, jamais le prix TTC", () => {
  assert.equal(refundCapCents(courseA), 2160)
  assert.equal(refundCapCents(a({ total_refunded_cents: 500, refundable_cents: 1660 })), 1660)
  assert.equal(refundCapCents(a({ refundable_cents: 0 })), 0)
})

test("remboursement : ancienne API sans refundable_cents → prix TTC, comme avant", () => {
  assert.equal(refundCapCents(ancienne), 600)
  assert.equal(refundCapCents({ price_ttc: 0.1 + 0.2 }), 30)
  assert.equal(canRefund(ancienne), true)
})

test("remboursement : refundable_cents hors contrat → rien de remboursable (pas de repli sur le prix)", () => {
  // null, négatif ou décimal : on ne devine pas un montant
  assert.equal(refundCapCents({ price_ttc: 6, refundable_cents: null as unknown as number }), 0)
  assert.equal(refundCapCents({ price_ttc: 6, refundable_cents: -1 }), 0)
  assert.equal(refundCapCents({ price_ttc: 6, refundable_cents: 12.5 }), 0)
})

test("remboursement : bouton masqué si rien n'est remboursable", () => {
  assert.equal(canRefund(courseA), true)
  assert.equal(canRefund(a({ total_refunded_cents: 2160, refundable_cents: 0 })), false)
  // B2B ou non payée : refundable 0
  assert.equal(canRefund(a({ charged_amount_cents: null, refundable_cents: 0 })), false)
})

test("remboursement : conditions d'avant conservées (payée, hors validation et débit en cours)", () => {
  assert.equal(canRefund(a({ payment_status: "pending" })), false)
  assert.equal(canRefund(a({ payment_status: "refunded" })), false)
  assert.equal(canRefund(a({ status: "pending_review" })), false)
  assert.equal(canRefund(a({ status: "payment_processing" })), false)
  // Course annulée payée : bouton toujours proposé, comme avant
  assert.equal(canRefund(a({ status: "cancelled" })), true)
  assert.equal(canRefund({ ...ancienne, status: "pending_review" }), false)
})

test("remboursement : montants réels affichés quand l'encaissé diffère du prix TTC", () => {
  const s = refundSummary(courseA)
  assert.ok(s)
  assert.equal(flat(s.charged), "21,60 €")
  assert.equal(flat(s.refunded), "0,00 €")
  assert.equal(flat(s.refundable), "21,60 €")
})

test("remboursement : montants affichés après un remboursement partiel, même au prix TTC", () => {
  const s = refundSummary({
    ...courseA,
    price_ttc: 21.6,
    total_refunded_cents: 1000,
    refundable_cents: 1160,
  })
  assert.ok(s)
  assert.equal(flat(s.charged), "21,60 €")
  assert.equal(flat(s.refunded), "10,00 €")
  assert.equal(flat(s.refundable), "11,60 €")
})

test("remboursement : rien affiché sans particularité, non payée, B2B ou ancienne API", () => {
  assert.equal(refundSummary(a({ price_ttc: 21.6 })), null)
  assert.equal(refundSummary(a({ charged_amount_cents: null, refundable_cents: 0 })), null)
  assert.equal(refundSummary(ancienne), null)
})

test("remboursement : valeur initiale du champ et lecture de la saisie en centimes", () => {
  assert.equal(refundInputValue(2160), "21.60")
  assert.equal(refundInputValue(600), "6.00")
  assert.equal(parseRefundCents("21.60"), 2160)
  assert.equal(parseRefundCents("21,6"), 2160)
  assert.equal(parseRefundCents("0.29"), 29)
  assert.equal(parseRefundCents("19.99"), 1999)
  // Plus de deux décimales, zéro, négatif, vide : refusés (le montant affiché est celui envoyé)
  assert.equal(parseRefundCents("21.605"), null)
  assert.equal(parseRefundCents("0"), null)
  assert.equal(parseRefundCents("-5"), null)
  assert.equal(parseRefundCents(""), null)
})

test("remboursement : erreurs de saisie, plafond en centimes", () => {
  assert.equal(refundFormError("21.60", "Prix corrigé", 2160), null)
  assert.equal(flat(refundFormError("21.61", "Prix corrigé", 2160)), "Le montant ne peut pas dépasser 21,60 €.")
  assert.equal(refundFormError("abc", "Prix corrigé", 2160), "Montant invalide.")
  assert.equal(refundFormError("10", "   ", 2160), "Le motif est requis.")
})
