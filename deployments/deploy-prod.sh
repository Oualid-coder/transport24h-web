#!/usr/bin/env bash
# Déploiement de production du site. Exécuté SUR LE SERVEUR par la CD
# (.github/workflows/cd.yml), qui envoie ce fichier sur l'entrée standard de :
#   bash -euo pipefail -s -- <propriétaire GHCR en minuscules> <SHA du commit>
#
# - Arrêt à la première commande en échec ; le rollout du Deployment `web` est attendu
#   et son échec fait sortir le script en erreur (job rouge).
# - Verrou `flock` sur le serveur : jamais deux exécutions en même temps.
# - Aucun retour arrière automatique : voir « Retour arrière » dans cd.yml.
# - Aucun secret ici ni dans les journaux : pas de `kubectl describe`, pas de lecture
#   de Secret ; seuls sont affichés l'état des pods, les événements d'alerte et la fin
#   des journaux des pods en échec.
#
# Tout le travail est dans une fonction appelée à la dernière ligne : bash a ainsi lu
# le script en entier avant de lancer la première commande, et aucune commande ne peut
# consommer la suite du script sur l'entrée standard.
set -euo pipefail

NS=transport24h
DELAI_ROLLOUT=180s

# Messages repris en annotation par GitHub Actions (et lisibles tels quels ailleurs).
erreur() {
  echo "::error::$*"
}
avertissement() {
  echo "::warning::$*"
}

# Second verrou, sur le serveur (le premier est `concurrency` dans cd.yml) : deux
# exécutions de ce script ne se chevauchent jamais, d'où qu'elles viennent. Non
# bloquant : si le verrou est pris, on sort en erreur sans rien faire. Le verrou tombe
# tout seul à la fin du script (descripteur 9 fermé), même s'il est tué.
# `flock` vient d'util-linux, paquet essentiel de Debian et d'Ubuntu. S'il manque, ou
# si aucun dossier de verrou n'est inscriptible, on continue avec un avertissement
# visible : refuser bloquerait tout déploiement, y compris un correctif urgent, pour
# une seconde barrière alors que la première reste en place.
verrouiller() {
  local rep fichier=""
  if ! command -v flock > /dev/null 2>&1; then
    avertissement "flock absent du serveur : déploiement sans verrou local (verrou GitHub seul)"
    return 0
  fi
  for rep in /run/lock /tmp; do
    if [ -d "$rep" ] && ( : >> "$rep/transport24h-deploy-web.lock" ) 2> /dev/null; then
      fichier="$rep/transport24h-deploy-web.lock"
      break
    fi
  done
  if [ -z "$fichier" ]; then
    avertissement "aucun fichier de verrou inscriptible : déploiement sans verrou local (verrou GitHub seul)"
    return 0
  fi
  exec 9>> "$fichier"
  if ! flock -n 9; then
    erreur "un autre déploiement est en cours sur le serveur (verrou $fichier) : rien n'a été fait. Attendre sa fin, puis relancer la CD."
    exit 1
  fi
}

# Exécute une commande dont la sortie recopie des journaux (pods, événements) dans une
# zone où le runner GitHub n'interprète aucune commande : une ligne applicative du type
# « ::error::… » ou « ::add-mask::… » reste du texte. Le jeton de fin est aléatoire et
# tiré à chaque exécution. Ne fait jamais échouer le script. Les annotations du script
# lui-même (erreur, avertissement) sont toujours émises hors de ces zones.
JETON="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
brut() {
  echo "::stop-commands::$JETON"
  "$@" || true
  # Retour à la ligne d'abord : un journal qui finit sans retour à la ligne collerait le
  # jeton à sa dernière ligne, et le runner ne rouvrirait jamais les commandes.
  printf '\n::%s::\n' "$JETON"
}

# État des pods d'un sélecteur et fin des journaux de ceux qui ne sont pas prêts.
# À appeler par `brut` : c'est une aide au diagnostic, jamais bloquante.
diagnostic() {
  local selecteur="$1" pods pod
  kubectl get pods -n "$NS" -l "$selecteur" -o wide || true
  kubectl get events -n "$NS" --field-selector type=Warning --sort-by=.lastTimestamp | tail -n 20 || true
  pods=$(kubectl get pods -n "$NS" -l "$selecteur" \
    -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.status.containerStatuses[0].ready}{"\n"}{end}' || true)
  while read -r pod pret; do
    [ -n "$pod" ] || continue
    [ "$pret" = "true" ] && continue
    echo "--- journaux de $pod (non prêt) ---"
    kubectl logs -n "$NS" "$pod" --tail=40 || true
    kubectl logs -n "$NS" "$pod" --tail=40 --previous 2>/dev/null || true
  done <<PODS
$pods
PODS
}

deployer() {
  if [ "$#" -ne 2 ]; then
    erreur "usage : deploy-prod.sh <propriétaire GHCR> <SHA>"
    exit 2
  fi
  local proprietaire="$1" sha="$2"
  if ! printf '%s' "$proprietaire" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$'; then
    erreur "propriétaire GHCR invalide : déploiement refusé"
    exit 2
  fi
  if ! printf '%s' "$sha" | grep -Eq '^[0-9a-f]{40}$'; then
    erreur "SHA de commit invalide : déploiement refusé"
    exit 2
  fi
  if ! printf '%s' "$JETON" | grep -Eq '^[0-9a-f]{32}$'; then
    erreur "jeton aléatoire indisponible : déploiement refusé"
    exit 2
  fi
  verrouiller

  echo "== Deployment web (ghcr.io/$proprietaire/t24h-web:$sha) =="
  kubectl set image deployment/web "web=ghcr.io/$proprietaire/t24h-web:$sha" -n "$NS"
  if ! kubectl rollout status deployment/web -n "$NS" --timeout="$DELAI_ROLLOUT"; then
    erreur "rollout de web non terminé en $DELAI_ROLLOUT (pas de retour arrière automatique)"
    brut diagnostic "app=web"
    exit 1
  fi
  kubectl get deployment web -n "$NS" -o wide || true
  echo "== Déploiement terminé : $sha =="
}

deployer "$@"
