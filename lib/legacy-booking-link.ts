// Ancien lien /booking?truck=…&phone=… (pages d'accueil ouvertes avant le retrait du brouillon de
// l'URL). Module sans dépendance : il est aussi chargé par proxy.ts.
export const LEGACY_DRAFT_PARAMS = [
  "truck", "handlers", "pickupLat", "pickupLng", "pickup",
  "deliveryLat", "deliveryLng", "delivery", "phone", "comment",
] as const

export function hasLegacyDraftParams(sp: { has(name: string): boolean }): boolean {
  return LEGACY_DRAFT_PARAMS.some((name) => sp.has(name))
}
