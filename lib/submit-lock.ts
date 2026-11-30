// Verrou synchrone contre le double envoi (double clic, touche Entrée répétée) : un état React
// n'est à jour qu'au rendu suivant, pas entre deux événements rapprochés. Le verrou reste pris
// après un succès (navigation en cours) ; il n'est rendu que sur un échec.
export interface SubmitLock {
  tryAcquire(): boolean
  release(): void
  readonly held: boolean
}

export function createSubmitLock(): SubmitLock {
  let held = false
  return {
    tryAcquire() {
      if (held) return false
      held = true
      return true
    },
    release() {
      held = false
    },
    get held() {
      return held
    },
  }
}
