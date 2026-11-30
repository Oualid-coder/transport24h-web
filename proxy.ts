import { NextRequest, NextResponse } from "next/server"
import { buildCsp, generateNonce } from "@/lib/csp"
import { hasLegacyDraftParams } from "@/lib/legacy-booking-link"

const PROTECTED_PREFIXES = ["/admin", "/driver", "/dashboard", "/booking"]

// Préfixe exact (segment entier) : /bookingx n'est pas protégé, comme avec l'ancien matcher.
export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + "/"),
  )
}

// Chemin de retour après la reprise de session. Le brouillon de réservation ne passe plus par
// l'URL : la query d'un ancien lien /booking?…&phone=… (adresses, téléphone, commentaire) n'est
// jamais recopiée dans /session?redirect= ni, ensuite, dans /login?redirect=.
export function sessionRedirectTarget(pathname: string, search: string): string {
  return pathname === "/booking" ? pathname : pathname + search
}

// Ancien lien /booking?truck=…&phone=… (accueil ouvert avant le retrait du brouillon de l'URL) reçu
// sans session : la page (composant client, aucune donnée serveur) doit d'abord ranger le brouillon
// dans le stockage de l'onglet et nettoyer l'URL ; elle part ensuite elle-même vers /session.
// Rediriger ici perdrait le brouillon (la query n'est plus recopiée). À retirer avec le reste du
// traitement de l'ancien lien.
export function isLegacyBookingLink(pathname: string, sp: URLSearchParams): boolean {
  return pathname === "/booking" && hasLegacyDraftParams(sp)
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl

  if (
    isProtectedPath(pathname) &&
    !request.cookies.get("access_token")?.value &&
    !isLegacyBookingLink(pathname, request.nextUrl.searchParams)
  ) {
    // access_token expiré ou absent : le cookie refresh_token (Path=/api/auth) n'est pas visible ici.
    // /session tente le renouvellement côté navigateur, puis revient ici ou envoie vers /login (audit M5).
    const sessionUrl = new URL("/session", request.url)
    sessionUrl.searchParams.set("redirect", sessionRedirectTarget(pathname, request.nextUrl.search))
    return NextResponse.redirect(sessionUrl)
  }

  // CSP à nonce (audit M8) : Next.js lit le nonce dans l'en-tête CSP de la requête et l'applique
  // à ses scripts ; le navigateur reçoit la même politique sur la réponse.
  const nonce = generateNonce()
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development")
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set("x-nonce", nonce)
  requestHeaders.set("Content-Security-Policy", csp)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set("Content-Security-Policy", csp)
  return response
}

export const config = {
  // Toutes les pages (CSP), hors routes API, fichiers statiques et optimisation d'images.
  // Pas d'exclusion des préchargements (next-router-prefetch) : ils doivent rester soumis
  // à la redirection des pages protégées.
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico).*)"],
}
