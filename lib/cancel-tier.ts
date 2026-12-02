// Barème affiché au client qui annule une course payée, aligné sur computeRefund de l'API
// (internal/service/booking.go) : plus de 24 h avant → 100 %, plus de 2 h → 50 %, sinon 0 %.
// past : heure prévue atteinte ou passée → aucun remboursement (CGV, article 6).
// Une seule lecture de l'horloge (now) pour le palier et « après l'heure ».
export interface CancelTier {
  pct: 0 | 50 | 100
  past: boolean
}

export function cancelTier(scheduledAt: string, now: number = Date.now()): CancelTier {
  const msUntil = new Date(scheduledAt).getTime() - now
  const pct = msUntil > 24 * 3_600_000 ? 100 : msUntil > 2 * 3_600_000 ? 50 : 0
  return { pct, past: msUntil <= 0 }
}
