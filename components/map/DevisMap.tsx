"use client"

import "leaflet/dist/leaflet.css"
import { useEffect, useRef } from "react"
import type { GeoPoint } from "@/lib/types"

interface DevisMapProps {
  origin: GeoPoint | null
  destination: GeoPoint | null
  className?: string
}

// Les adresses sont injectées dans du HTML Leaflet via template literal —
// on échappe & < > " ' pour éviter la corruption du popup.
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function DevisMap({ origin, destination, className }: DevisMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<import("leaflet").Map | null>(null)
  const markersRef = useRef<import("leaflet").Marker[]>([])
  const routeLayerRef = useRef<import("leaflet").Polyline | null>(null)

  // Init map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    let cancelled = false

    import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || mapRef.current) return

      // Fix default marker icons broken by bundler asset hashing
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (L.Icon.Default.prototype as any)._getIconUrl
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: "/leaflet/marker-icon-2x.png",
        iconUrl: "/leaflet/marker-icon.png",
        shadowUrl: "/leaflet/marker-shadow.png",
      })

      const map = L.map(containerRef.current!, {
        center: [46.603354, 1.888334], // centre France
        zoom: 5,
        zoomControl: true,
      })

      L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
          maxZoom: 19,
        },
      ).addTo(map)

      mapRef.current = map
    })

    return () => {
      cancelled = true
    }
  }, [])

  // Update markers and route when origin/destination change
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    import("leaflet").then(async (L) => {
      // Clear previous markers and route
      markersRef.current.forEach((m) => m.remove())
      markersRef.current = []
      if (routeLayerRef.current) {
        routeLayerRef.current.remove()
        routeLayerRef.current = null
      }

      const greenIcon = L.divIcon({
        className: "",
        html: `<svg width="24" height="36" viewBox="0 0 24 36" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 0C5.373 0 0 5.373 0 12c0 8.25 12 24 12 24s12-15.75 12-24C24 5.373 18.627 0 12 0z" fill="#2E7D32"/>
          <circle cx="12" cy="12" r="5" fill="white"/>
        </svg>`,
        iconSize: [24, 36],
        iconAnchor: [12, 36],
        popupAnchor: [0, -36],
      })

      if (origin) {
        const m = L.marker([origin.lat, origin.lng], { icon: greenIcon })
          .addTo(map)
          .bindPopup(`<b>Départ</b><br>${escapeHtml(origin.address)}`)
        markersRef.current.push(m)
      }

      if (destination) {
        const m = L.marker([destination.lat, destination.lng], {
          icon: greenIcon,
        })
          .addTo(map)
          .bindPopup(`<b>Arrivée</b><br>${escapeHtml(destination.address)}`)
        markersRef.current.push(m)
      }

      if (origin && destination) {
        // Fetch route via Next.js proxy — OSRM ne doit jamais être appelé directement depuis le browser
        try {
          // Coordonnées dans le corps : elles désignent l'adresse du client, jamais dans une URL
          const res = await fetch("/api/route", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              from_lat: origin.lat,
              from_lng: origin.lng,
              to_lat: destination.lat,
              to_lng: destination.lng,
            }),
          })
          if (res.ok) {
            const data = (await res.json()) as {
              routes: Array<{
                geometry: { coordinates: [number, number][] }
              }>
            }
            const coords = data.routes[0]?.geometry?.coordinates
            if (coords) {
              const latlngs = coords.map(
                ([lng, lat]) => [lat, lng] as [number, number],
              )
              routeLayerRef.current = L.polyline(latlngs, {
                color: "#2E7D32",
                weight: 4,
                opacity: 0.8,
              }).addTo(map)
            }
          }
        } catch {
          // OSRM unavailable — just show markers
        }

        // Fit bounds to show both markers
        const bounds = L.latLngBounds([
          [origin.lat, origin.lng],
          [destination.lat, destination.lng],
        ])
        map.fitBounds(bounds, { padding: [40, 40] })
      } else if (origin) {
        map.setView([origin.lat, origin.lng], 12)
      } else if (destination) {
        map.setView([destination.lat, destination.lng], 12)
      }
    })
  }, [origin, destination])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (mapRef.current) {
        mapRef.current.remove()
        mapRef.current = null
      }
    }
  }, [])

  return <div ref={containerRef} className={className ?? "h-full w-full"} />
}
