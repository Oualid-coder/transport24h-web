// Espace chauffeur : pagination de GET /driver/bookings/mine (A257) et coordonnées du client
// masquées par l'API 7 jours après la fin de la course (A904). Lancer : npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as api from "../lib/api"
import {
  DRIVER_BOOKINGS_PAGE_SIZE,
  DRIVER_CONTACT_HIDDEN_LABEL,
  DRIVER_MISSION_CONTACT_HIDDEN_LABEL,
  driverBookingsPath,
  driverContactHidden,
  mergeDriverBookingPages,
  nextDriverBookingsCursor,
} from "../lib/driver-bookings"
import type { Booking } from "../lib/types"

function booking(id: string, scheduledAt: string, extra: Partial<Booking> = {}): Booking {
  return {
    id,
    reference: "",
    status: "done",
    quote_id: "",
    pickup_address: "12 rue des Lilas, 75011 Paris",
    delivery_address: "3 place Bellecour, 69002 Lyon",
    distance_km: 1,
    volume_m3: 12,
    helpers_count: 0,
    truck_type: "12m3",
    price_ht: 10,
    vat_rate: 20,
    price_ttc: 12,
    scheduled_at: scheduledAt,
    created_at: scheduledAt,
    updated_at: scheduledAt,
    ...extra,
  }
}

function page(n: number, from = 0): Booking[] {
  return Array.from({ length: n }, (_, i) =>
    booking(`id-${from + i}`, new Date(Date.UTC(2026, 10, 30) - (from + i) * 3600_000).toISOString()))
}

test("driverBookingsPath : taille de page bornée, curseur encodé", () => {
  assert.equal(DRIVER_BOOKINGS_PAGE_SIZE, 50)
  assert.equal(driverBookingsPath(), "/driver/bookings/mine?limit=50")
  assert.equal(driverBookingsPath(null), "/driver/bookings/mine?limit=50")
  assert.equal(
    driverBookingsPath({ scheduledAt: "2026-11-20T15:30:00.123456+01:00", id: "abc" }),
    "/driver/bookings/mine?limit=50&before_scheduled_at=2026-11-20T15%3A30%3A00.123456%2B01%3A00&before_id=abc",
  )
})

test("nextDriverBookingsCursor : page pleine → dernière course ; page courte → fin", () => {
  const p1 = page(50)
  assert.deepEqual(nextDriverBookingsCursor(p1, [p1]), { scheduledAt: p1[49].scheduled_at, id: "id-49" })
  const p2 = page(12, 50)
  assert.equal(nextDriverBookingsCursor(p2, [p1, p2]), undefined)
  assert.equal(nextDriverBookingsCursor([], [[]]), undefined)
})

test("nextDriverBookingsCursor : API antérieure (pagination ignorée) → jamais de boucle", () => {
  // Tout renvoyé d'un coup (plus de 50) : rien de plus à demander.
  const all = page(80)
  assert.equal(nextDriverBookingsCursor(all, [all]), undefined)
  // Exactement 50, puis la même liste rejouée : arrêt au second appel.
  const p1 = page(50)
  const again = page(50)
  assert.equal(nextDriverBookingsCursor(again, [p1, again]), undefined)
})

test("mergeDriverBookingPages : chaque course une seule fois, ordre gardé", () => {
  const a = page(3)
  const b = [...page(1, 2), ...page(2, 3)]
  assert.deepEqual(mergeDriverBookingPages([a, b]).map((x) => x.id), ["id-0", "id-1", "id-2", "id-3", "id-4"])
  assert.deepEqual(mergeDriverBookingPages(undefined), [])
})

test("driverContactHidden : seulement si l'API le dit", () => {
  assert.equal(driverContactHidden(booking("a", "2026-11-01T10:00:00Z", { client_contact_hidden: true })), true)
  assert.equal(driverContactHidden(booking("b", "2026-11-01T10:00:00Z", { client_contact_hidden: false })), false)
  assert.equal(driverContactHidden(booking("c", "2026-11-01T10:00:00Z")), false)
})

test("getDriverMyBookings : page suivante demandée avec le curseur", async () => {
  const calls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    calls.push(url)
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } })
  }) as typeof fetch // signature simplifiée suffisante pour le test
  try {
    await api.getDriverMyBookings({ scheduledAt: "2026-11-20T14:30:00Z", id: "x-1" })
  } finally {
    globalThis.fetch = original
  }
  assert.deepEqual(calls, [
    "/api/proxy/driver/bookings/mine?limit=50&before_scheduled_at=2026-11-20T14%3A30%3A00Z&before_id=x-1",
  ])
})

test("dashboard chauffeur : historique masqué selon l'API, pagination, téléphone sous condition", () => {
  const src = readFileSync(new URL("../app/(driver)/driver/dashboard/page.tsx", import.meta.url), "utf8")
  assert.ok(src.includes("useInfiniteQuery"))
  assert.ok(src.includes("nextDriverBookingsCursor"))
  assert.ok(src.includes("mergeDriverBookingPages"))
  assert.ok(src.includes("DRIVER_CONTACT_HIDDEN_LABEL"))
  assert.ok(src.includes("Afficher les courses plus anciennes"))
  // Plus de coupure à 10 lignes : l'historique suit les pages chargées.
  assert.ok(!src.includes("past.slice(0, 10)"))
  // Téléphone de l'historique seulement si les coordonnées ne sont pas masquées.
  assert.ok(/!driverContactHidden\(b\) && b\.client_phone/.test(src))
  assert.match(DRIVER_CONTACT_HIDDEN_LABEL, /7 jours/)
  // Libellé de masquage hors de la ligne tronquée (« truncate »), sur sa propre ligne.
  const label = src.indexOf("{DRIVER_CONTACT_HIDDEN_LABEL}")
  assert.ok(label > 0)
  const opening = src.lastIndexOf("<p", label)
  assert.ok(!src.slice(opening, label).includes("truncate"))
})

test("carte de mission : coordonnées masquées → libellé entier, sans lignes d'adresse vides, « Terminer » gardé", () => {
  const src = readFileSync(new URL("../app/(driver)/driver/dashboard/page.tsx", import.meta.url), "utf8")
  const card = src.slice(src.indexOf("function MyMissionCard"), src.indexOf("export default function"))
  assert.ok(card.length > 0)
  // Les lignes d'adresse (icônes MapPin) ne sont rendues que si les coordonnées sont visibles.
  const cond = card.indexOf("driverContactHidden(booking) ?")
  const label = card.indexOf("{DRIVER_MISSION_CONTACT_HIDDEN_LABEL}")
  const firstPin = card.indexOf("<MapPin")
  assert.ok(cond > 0 && label > cond && firstPin > label, "libellé avant les adresses, dans la branche masquée")
  // Libellé entier : sa balise n'est pas tronquée.
  const opening = card.lastIndexOf("<p", label)
  assert.ok(opening > cond && !card.slice(opening, label).includes("truncate") && !card.slice(opening, label).includes("line-clamp"))
  // Le bouton « Terminer la course » reste hors de cette condition.
  assert.ok(card.indexOf("Terminer la course") > card.indexOf("</div>\n          )}", cond))
  assert.match(DRIVER_MISSION_CONTACT_HIDDEN_LABEL, /8 jours/)
  assert.match(DRIVER_MISSION_CONTACT_HIDDEN_LABEL, /contactez l'administration/)
})
