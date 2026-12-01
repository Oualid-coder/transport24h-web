import { useSyncExternalStore } from "react"

// Tableaux admin affichés en cartes sous 1024 px : même seuil que le menu en tiroir (lg de Tailwind).
// Un seul rendu à la fois (tableau ou cartes) : l'état d'une ligne (confirmation en deux étapes, case
// cochée) n'existe qu'une fois, et aucun identifiant n'est dupliqué dans la page.
export const CARD_LAYOUT_QUERY = "(width < 64rem)"

type MediaWindow = Pick<Window, "matchMedia">

export function subscribeCardLayout(onChange: () => void, win: MediaWindow = window): () => void {
  const mq = win.matchMedia(CARD_LAYOUT_QUERY)
  mq.addEventListener("change", onChange)
  return () => mq.removeEventListener("change", onChange)
}

export function cardLayoutSnapshot(win: MediaWindow = window): boolean {
  return win.matchMedia(CARD_LAYOUT_QUERY).matches
}

// Rendu serveur : tableau (ordinateur). Les listes admin ne s'affichent qu'après leur chargement côté
// navigateur, donc jamais avec la valeur serveur sur un téléphone.
const serverSnapshot = () => false

export function useCardLayout(): boolean {
  return useSyncExternalStore((cb) => subscribeCardLayout(cb), () => cardLayoutSnapshot(), serverSnapshot)
}
