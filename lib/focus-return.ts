// Retour du focus à la fermeture d'une modale ouverte depuis une carte de liste : la carte a pu quitter la
// liste entre-temps (course annulée ou remboursée, liste relue) ; le focus irait alors sur <body>.

interface Focusable {
  isConnected: boolean
  focus: () => void
}

// Élément qui avait le focus à l'ouverture s'il est encore dans la page, sinon le repli (onglet actif),
// sinon true (comportement par défaut de la modale).
export function focusReturnTarget<T extends Focusable>(opener: T | null, fallback: () => T | null): T | true {
  if (opener && opener.isConnected) return opener
  return fallback() ?? true
}

// Repli du tableau de bord admin : l'onglet sélectionné de la liste des courses.
export function selectedTab(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
}
