import type { MetadataRoute } from "next"

// Manifeste de l'app d'administration (installation sur l'écran d'accueil, notifications push iOS).
// Pas d'app/manifest.ts : Next.js le lierait à toutes les pages, et un client pourrait « installer »
// une app qui s'ouvre sur l'admin. Ce manifeste n'est lié que par app/(admin)/layout.tsx.
const manifest: MetadataRoute.Manifest = {
  name: "Transport24h Admin",
  short_name: "T24h Admin",
  description: "Administration Transport24h : courses, paiements et alertes.",
  start_url: "/admin/dashboard",
  scope: "/",
  display: "standalone",
  background_color: "#ffffff",
  theme_color: "#2E7D32",
  lang: "fr",
  icons: [
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  ],
}

export function GET(): Response {
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8" },
  })
}
