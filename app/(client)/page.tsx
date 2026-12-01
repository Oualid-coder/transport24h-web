"use client"

import dynamic from "next/dynamic"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  MapPin,
  Phone,
  Truck,
  Users,
} from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Textarea } from "@/components/ui/textarea"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { AddressInput } from "@/components/AddressInput"
import { DecorativeBlobs } from "@/components/DecorativeBlobs"
import { getQuoteEstimate } from "@/lib/api"
import { isQuotablePoint } from "@/lib/address-search"
import {
  COMMENT_MAX,
  PHONE_HELP,
  PHONE_INVALID_MESSAGE,
  carriedBillingAddress,
  contactPhone,
  loadDraft,
  saveDraft,
} from "@/lib/booking-draft"
import { priceAmounts, priceLines } from "@/lib/price"
import { TRUCK_VOLUME } from "@/lib/types"
import type { GeoPoint, TruckType } from "@/lib/types"
import { useRole } from "@/components/RoleProvider"

// Leaflet n'existe pas côté serveur
const DevisMap = dynamic(
  () => import("@/components/map/DevisMap").then((m) => m.DevisMap),
  { ssr: false, loading: () => <div className="h-full w-full animate-pulse rounded-xl bg-muted" /> },
)

const TRUCKS: { type: TruckType; label: string; image: string }[] = [
  { type: "6m3",  label: "6 m³",  image: "/vehicles/sprinter6.png"  },
  { type: "12m3", label: "12 m³", image: "/vehicles/sprinter12.png" },
  { type: "20m3", label: "20 m³", image: "/vehicles/sprinter20.png" },
]

export default function HomePage() {
  const role = useRole()
  const isB2b = role === "b2b"
  const router = useRouter()
  const [truckType, setTruckType] = useState<TruckType>("12m3")
  const [handlers, setHandlers] = useState(1)
  const [origin, setOrigin] = useState<GeoPoint | null>(null)
  const [destination, setDestination] = useState<GeoPoint | null>(null)
  const [phone, setPhone] = useState("")
  const [phoneInvalid, setPhoneInvalid] = useState(false)
  const [comment, setComment] = useState("")
  const [hazmatAcknowledged, setHazmatAcknowledged] = useState(false)

  // Devis en temps réel dès que les deux adresses sont choisies dans la liste de suggestions ;
  // AddressInput remet le point à null dès que le texte change.
  const quoteReady = isQuotablePoint(origin) && isQuotablePoint(destination)

  const { data: quote, isFetching: quoteFetching } = useQuery({
    queryKey: ["quote", origin, destination, truckType, handlers],
    queryFn: () =>
      getQuoteEstimate({
        pickup_lat: origin!.lat,
        pickup_lng: origin!.lng,
        delivery_lat: destination!.lat,
        delivery_lng: destination!.lng,
        volume_m3: TRUCK_VOLUME[truckType],
        helpers_count: handlers,
        truck_type: truckType,
      }),
    enabled: quoteReady,
    staleTime: 60_000,
  })

  // Particulier (ou visiteur non connecté) : le TTC est le prix principal. Compte entreprise :
  // l'API masque le prix, rien n'est affiché (comme avant).
  const amounts = !isB2b && quote ? priceAmounts(quote) : null
  const price = amounts ? priceLines(amounts) : null

  // Le brouillon (adresses, téléphone, commentaire) part dans le stockage de l'onglet, jamais dans
  // l'URL (audit A900). Navigation complète si le stockage a pris le brouillon (le retour arrière
  // retrouve le formulaire) ; sinon navigation interne, seule à conserver le repli en mémoire.
  const handleReserve = () => {
    if (!origin || !destination) return
    const cleanPhone = contactPhone(phone)
    if (!cleanPhone) {
      setPhoneInvalid(true)
      return
    }
    const stored = saveDraft({
      truck: truckType,
      handlers,
      pickupLat: origin.lat,
      pickupLng: origin.lng,
      pickup: origin.address,
      deliveryLat: destination.lat,
      deliveryLng: destination.lng,
      delivery: destination.address,
      phone: cleanPhone,
      comment,
      // Adresse de facturation déjà saisie par le client dans cet onglet (retour sur le devis)
      billingAddress: carriedBillingAddress(loadDraft(), origin.address),
    })
    if (stored) window.location.assign("/booking")
    else router.push("/booking")
  }

  return (
    <>
      {/* ── Hero ──────────────────────────────────────────────────────────── */}
      {/* isolate crée un stacking context : les blobs à -z-10 restent derrière TOUT le contenu */}
      <section className="relative isolate overflow-hidden py-24 sm:py-32">
        <DecorativeBlobs
          blobs={[
            {
              colorClass: "bg-green-light",
              size: "clamp(120px, 35vw, 520px)",
              position: {
                right: "clamp(-130px, -10vw, -20px)",
                top: "clamp(-90px, -7vw, -20px)",
              },
            },
            {
              colorClass: "bg-green-mid",
              size: "clamp(80px, 20vw, 280px)",
              opacity: 0.5,
              position: {
                right: "clamp(8px, 2vw, 32px)",
                top: "clamp(100px, 18vw, 144px)",
              },
            },
          ]}
        />
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="mx-auto max-w-3xl text-center">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 py-1.5 text-sm text-primary">
              <CheckCircle2 className="size-3.5" />
              Disponible 7j/7 — Réponse en moins de 2h
            </div>
            <h1 className="text-4xl font-bold tracking-tight sm:text-6xl">
              Votre transport{" "}
              <span className="text-primary">professionnel</span>
              <br />à portée de clic
            </h1>
            <p className="mt-6 text-lg text-muted-foreground">
              Déménagement, livraison de marchandise, courses à courses et transport de matériel.
              Obtenez un prix instantané et réservez en ligne.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <a href="#devis" className={buttonVariants({ size: "lg" })}>
                Obtenir mon devis gratuit
                <ArrowRight className="ml-2 size-4" />
              </a>
            </div>
          </div>

          {/* Stats */}
          <div className="mx-auto mt-16 grid max-w-3xl grid-cols-3 gap-4 text-center">
            {[
              { value: "Professionnels", label: "Contactez-nous pour un forfait sur-mesure" },
              { value: "98%", label: "Clients satisfaits" },
              { value: "< 2h", label: "Délai de réponse" },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-border/50 bg-card p-4 min-w-0">
                <div className="break-words text-sm font-bold text-primary sm:text-2xl">{s.value}</div>
                <div className="mt-1 text-xs text-muted-foreground">{s.label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Formulaire devis ──────────────────────────────────────────────── */}
      <section id="devis" className="py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="mb-10 text-center">
            <h2 className="text-3xl font-bold">Calculez votre devis</h2>
            <p className="mt-2 text-muted-foreground">
              Prix calculé en temps réel selon votre trajet et vos besoins
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-5">
            {/* Form — 3 cols */}
            <div className="lg:col-span-3 space-y-6">
              {/* Choix camion */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Truck className="size-4 text-primary" />
                    Type de camion
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-3 gap-3">
                    {TRUCKS.map((t) => (
                      <button
                        key={t.type}
                        type="button"
                        onClick={() => setTruckType(t.type)}
                        className={`rounded-lg border p-3 text-center transition-all ${
                          truckType === t.type
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border/50 bg-card hover:border-border hover:bg-accent"
                        }`}
                      >
                        <div className="relative mx-auto mb-2 h-[100px] w-full">
                          <Image
                            src={t.image}
                            alt={t.label}
                            fill
                            className="object-contain"
                            sizes="160px"
                          />
                        </div>
                        <div className="font-semibold text-sm">{t.label}</div>
                      </button>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* Adresses */}
              <Card className="!overflow-visible">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <MapPin className="size-4 text-primary" />
                    Adresses
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="origin">Adresse de départ</Label>
                    <AddressInput
                      id="origin"
                      placeholder="Ex: 12 rue de la Paix, Paris"
                      onSelect={setOrigin}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="dest">Adresse d&apos;arrivée</Label>
                    <AddressInput
                      id="dest"
                      placeholder="Ex: 5 avenue Victor Hugo, Lyon"
                      onSelect={setDestination}
                    />
                  </div>
                </CardContent>
              </Card>

              {/* Manutentionnaires */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Users className="size-4 text-primary" />
                    Manutentionnaires —{" "}
                    {handlers === 0
                      ? "Aucun"
                      : handlers === 1
                        ? "1 manutentionnaire"
                        : "2 manutentionnaires"}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-6">
                  <Slider
                    min={0}
                    max={2}
                    step={1}
                    value={[handlers]}
                    onValueChange={(v) =>
                      setHandlers(Array.isArray(v) ? (v[0] ?? 0) : v)
                    }
                    className="my-2"
                  />
                  <div className="mt-3 flex justify-between text-xs text-muted-foreground">
                    <span>0</span>
                    <span>1</span>
                    <span>2</span>
                  </div>
                </CardContent>
              </Card>

              {/* Contact */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Phone className="size-4 text-primary" />
                    Contact
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="phone">Numéro de téléphone</Label>
                    <Input
                      id="phone"
                      type="tel"
                      placeholder="06 12 34 56 78"
                      value={phone}
                      autoComplete="tel"
                      inputMode="tel"
                      aria-invalid={phoneInvalid}
                      aria-describedby="phone-help"
                      onChange={(e) => {
                        setPhone(e.target.value)
                        setPhoneInvalid(false)
                      }}
                    />
                    <p
                      id="phone-help"
                      className={`text-xs ${phoneInvalid ? "text-destructive" : "text-muted-foreground"}`}
                    >
                      {phoneInvalid ? PHONE_INVALID_MESSAGE : PHONE_HELP}
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="comment">
                      Commentaire{" "}
                      <span className="text-xs text-muted-foreground">
                        (optionnel)
                      </span>
                    </Label>
                    <Textarea
                      id="comment"
                      placeholder="Prestation standard : trottoir à trottoir. Si l'accès est compliqué (rue étroite, stationnement difficile, étage sans ascenseur pour des objets encombrants), décrivez-le ici pour un ajustement du prix avant confirmation du paiement."
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      maxLength={COMMENT_MAX}
                      rows={3}
                    />
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Carte + Prix — 2 cols */}
            <div className="lg:col-span-2 flex flex-col gap-6">
              {/* Carte */}
              <div className="h-72 overflow-hidden rounded-xl border border-border/50 lg:h-80">
                <DevisMap
                  origin={origin}
                  destination={destination}
                  className="h-full w-full"
                />
              </div>

              {/* Prix */}
              <Card className="sticky top-24">
                <CardHeader>
                  <CardTitle className="text-sm">Estimation de prix</CardTitle>
                </CardHeader>
                <CardContent>
                  {!quoteReady ? (
                    <p className="text-sm text-muted-foreground">
                      Renseignez les adresses de départ et d&apos;arrivée pour
                      voir le prix.
                    </p>
                  ) : quoteFetching ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" />
                      Calcul en cours…
                    </div>
                  ) : quote ? (
                    <div className="space-y-4">
                      {price && (
                        <div>
                          <div className="flex items-end justify-between">
                            <span className="text-sm text-muted-foreground">
                              {price.label}
                            </span>
                            <span className="text-3xl font-bold text-primary">
                              {price.main}
                            </span>
                          </div>
                          <p className="mt-1 text-right text-xs text-muted-foreground">
                            {price.secondary}
                          </p>
                        </div>
                      )}
                      <div className="space-y-1 text-xs text-muted-foreground">
                        <div className="flex justify-between">
                          <span>Distance</span>
                          <span>{quote.distance_km.toFixed(0)} km</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Volume</span>
                          <span>{quote.volume_m3} m³</span>
                        </div>
                        {quote.helpers_count > 0 && (
                          <div className="flex justify-between">
                            <span>Manutentionnaires</span>
                            <span>{quote.helpers_count}</span>
                          </div>
                        )}
                      </div>
                      {/* Avertissement matières dangereuses */}
                      <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                        <p className="text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">
                            Matières dangereuses interdites
                          </span>{" "}
                          — Le transport de produits inflammables, chimiques, ou
                          de toute matière dangereuse identifiée par un
                          pictogramme de danger est strictement interdit. Le
                          client est seul responsable du contenu transporté.
                        </p>
                        <label className="flex cursor-pointer items-start gap-2 text-xs">
                          <input
                            type="checkbox"
                            checked={hazmatAcknowledged}
                            onChange={(e) =>
                              setHazmatAcknowledged(e.target.checked)
                            }
                            className="mt-0.5 shrink-0 accent-primary"
                          />
                          <span>
                            Je confirme ne transporter aucun produit
                            inflammable, chimique, ou dangereux identifié par
                            un pictogramme de danger.
                          </span>
                        </label>
                      </div>
                      <Button
                        type="button"
                        className="w-full"
                        disabled={!phone.trim() || !hazmatAcknowledged}
                        onClick={handleReserve}
                      >
                        Réserver maintenant
                        <ArrowRight className="ml-2 size-4" />
                      </Button>
                      {phoneInvalid && (
                        <p role="alert" className="text-center text-xs text-destructive">
                          {PHONE_INVALID_MESSAGE}
                        </p>
                      )}
                      {!phone.trim() && (
                        <p className="text-center text-xs text-muted-foreground">
                          Renseignez votre numéro pour continuer
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Impossible de calculer le prix pour ce trajet.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      </section>

      {/* ── Avantages ─────────────────────────────────────────────────────── */}
      <section className="border-t border-border/50 py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <h2 className="mb-12 text-center text-3xl font-bold">
            Pourquoi choisir Transport24h ?
          </h2>
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                icon: <CheckCircle2 className="size-5 text-primary" />,
                title: "Prix transparents",
                desc: "Le prix affiché est le prix final. Pas de mauvaise surprise à l'arrivée.",
              },
              {
                icon: <Truck className="size-5 text-primary" />,
                title: "Chauffeurs vérifiés",
                desc: "Tous nos partenaires sont professionnels, assurés et évalués.",
              },
              {
                icon: <Users className="size-5 text-primary" />,
                title: "Manutentionnaires disponibles",
                desc: "Ajoutez jusqu'à 2 manutentionnaires pour le chargement et déchargement.",
              },
            ].map((f) => (
              <div
                key={f.title}
                className="rounded-xl border border-border/50 bg-card p-6"
              >
                <div className="mb-3 flex size-10 items-center justify-center rounded-lg bg-primary/10">
                  {f.icon}
                </div>
                <h3 className="font-semibold">{f.title}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  )
}
