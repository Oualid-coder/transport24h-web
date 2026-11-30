import { NextRequest, NextResponse } from "next/server"
import { isCrossOriginMutation } from "@/lib/request-guard"
import { osrmRoutePath, parseRouteBody, parseRouteParams, type RoutePoints } from "@/lib/route-params"

// Proxy vers OSRM — le browser ne doit jamais appeler OSRM directement.
// OSRM tourne sur localhost (ou réseau interne), inaccessible depuis le client.

const OSRM_URL = process.env.OSRM_URL ?? "http://localhost:5001"

const INVALID_PARAMS =
  "Paramètres requis : from_lat, from_lng, to_lat, to_lng (nombres décimaux, latitude ±90, longitude ±180)"

async function route(points: RoutePoints | null) {
  if (!points) {
    return NextResponse.json({ error: INVALID_PARAMS }, { status: 400 })
  }

  const url = `${OSRM_URL}${osrmRoutePath(points)}`

  try {
    const res = await fetch(url, {
      // Cache 5 minutes — les itinéraires changent rarement
      next: { revalidate: 300 },
    })
    if (!res.ok) {
      return NextResponse.json(
        { error: "OSRM indisponible" },
        { status: 502 },
      )
    }
    const data = await res.json()
    return NextResponse.json(data)
  } catch {
    return NextResponse.json(
      { error: "Impossible de calculer l'itinéraire" },
      { status: 502 },
    )
  }
}

// Appel du site : coordonnées dans le corps, jamais dans l'URL (elles désignent l'adresse du client
// et l'URL est écrite dans les journaux d'accès).
export async function POST(request: NextRequest) {
  if (isCrossOriginMutation(request)) {
    return NextResponse.json({ error: "Requête refusée" }, { status: 403 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: INVALID_PARAMS }, { status: 400 })
  }
  return route(parseRouteBody(body))
}

// Ancienne forme (coordonnées en query), gardée pour les pages ouvertes avant le passage au POST :
// le site ne l'appelle plus. À retirer une fois le déploiement terminé.
export async function GET(request: NextRequest) {
  return route(parseRouteParams(request.nextUrl.searchParams))
}
