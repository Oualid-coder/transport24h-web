"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState, useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, Loader2, Truck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { createSavedQuote, createBooking, getQuoteById, ApiError } from "@/lib/api"
import { EmailUnverifiedBanner } from "@/components/EmailUnverifiedBanner"
import { isEmailNotVerifiedError } from "@/lib/email-verification"
import { errorMessage } from "@/lib/error-message"
import { BackButton } from "@/components/BackButton"
import { useRole } from "@/components/RoleProvider"
import {
  BILLING_ADDRESS_INPUT_MAX,
  PHONE_HELP,
  PHONE_INVALID_MESSAGE,
  billingAddressError,
  isBillingAddressApiError,
  billingAddressValue,
  clearDraft,
  contactPhone,
  draftFromLegacyQuery,
  hasLegacyDraftParams,
  loadDraft,
  saveBillingAddress,
  saveDraft,
  type BookingDraft,
} from "@/lib/booking-draft"
import { formatEuros, priceAmounts, priceLines } from "@/lib/price"
import { createSubmitLock } from "@/lib/submit-lock"
import {
  QuoteAlreadyBookedError,
  bookingNextUrl,
  buildBookingBody,
  ensureSavedQuote,
  forgetSavedQuote,
  bookingSessionUrl,
  canRenewQuote,
  quoteRenewedMessage,
  renewedQuote,
  usableQuote,
} from "@/lib/booking-flow"

const ALREADY_BOOKED_MESSAGE =
  "Cette demande a déjà été réservée : retrouvez-la dans votre espace client."

export default function BookingPage() {
  const router = useRouter()
  const isB2b = useRole() === "b2b"

  // null = lecture en cours ; undefined = pas de brouillon disponible
  const [draft, setDraft] = useState<BookingDraft | null | undefined>(null)
  const [phone, setPhone] = useState("")
  const [phoneInvalid, setPhoneInvalid] = useState(false)
  const [billing, setBilling] = useState("")
  const [billingError, setBillingError] = useState<string | null>(null)
  const [scheduledAt, setScheduledAt] = useState("")
  const [scheduledTime, setScheduledTime] = useState("09:00")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [alreadyBooked, setAlreadyBooked] = useState(false)
  const [emailUnverified, setEmailUnverified] = useState(false)
  // Devis expiré pendant que la page était ouverte : renouvelé une seule fois, le client revalide.
  const [notice, setNotice] = useState<string | null>(null)
  const [quoteRenewed, setQuoteRenewed] = useState(false)
  // Verrou synchrone : un double clic n'envoie qu'une demande ; gardé après un succès.
  const [submitLock] = useState(createSubmitLock)

  useEffect(() => {
    // Ancien lien /booking?truck=…&phone=… (page ouverte avant le retrait du brouillon de l'URL) :
    // le brouillon est repris une fois, puis la query est retirée de la barre d'adresse.
    const query = new URLSearchParams(window.location.search)
    const fromLegacyLink = hasLegacyDraftParams(query)
    if (fromLegacyLink) {
      const legacy = draftFromLegacyQuery(query)
      if (legacy) saveDraft(legacy)
      window.history.replaceState(null, "", window.location.pathname)
    }

    // user_role est non-httpOnly — lisible depuis document.cookie
    if (!document.cookie.includes("user_role=")) {
      // Le brouillon reste dans le stockage de l'onglet : il est relu au retour de la connexion.
      // Ancien lien reçu sans session (laissé passer par proxy.ts) : reprise de session d'abord
      // (jeton d'accès expiré mais session encore valide), comme pour toute page protégée.
      if (fromLegacyLink) window.location.replace(bookingSessionUrl(true))
      else router.replace(bookingSessionUrl(false))
      return
    }

    // Lecture unique du stockage du navigateur au montage (absent au rendu serveur).
    const saved = loadDraft()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- état lu d'un système externe (sessionStorage)
    setDraft(saved ?? undefined)
    if (saved) {
      setPhone(saved.phone)
      setBilling(billingAddressValue(saved))
    }
  }, [router])

  // Page restaurée par le retour arrière après une réservation réussie : le brouillon a été
  // effacé et le bouton est resté verrouillé ; on relit l'état réel.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload()
    }
    window.addEventListener("pageshow", onPageShow)
    return () => window.removeEventListener("pageshow", onPageShow)
  }, [])

  const quoteQuery = useQuery({
    queryKey: [
      "booking-quote",
      draft?.pickup, draft?.pickupLat, draft?.pickupLng,
      draft?.delivery, draft?.deliveryLat, draft?.deliveryLng,
      draft?.truck, draft?.handlers,
    ],
    queryFn: () => ensureSavedQuote(draft!, { getQuoteById, createSavedQuote }),
    enabled: !!draft,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  // Jamais le devis périmé gardé en cache par une lecture en échec : pas de prix, bouton inactif.
  const quote = usableQuote(quoteQuery)
  const amounts = !isB2b && quote ? priceAmounts(quote) : null
  const price = amounts ? priceLines(amounts) : null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!scheduledAt || !scheduledTime || !draft || !quote) return
    const cleanPhone = contactPhone(phone)
    if (!cleanPhone) {
      setPhoneInvalid(true)
      return
    }
    const billingProblem = billingAddressError(billing)
    if (billingProblem) {
      setBillingError(billingProblem)
      return
    }
    if (!submitLock.tryAcquire()) return
    setLoading(true)
    setError(null)
    setAlreadyBooked(false)
    setEmailUnverified(false)
    setNotice(null)

    // RFC3339 avec offset local : "2026-04-20T09:00:00+02:00"
    const localOffset = -new Date().getTimezoneOffset()
    const sign = localOffset >= 0 ? "+" : "-"
    const hh = String(Math.floor(Math.abs(localOffset) / 60)).padStart(2, "0")
    const mm = String(Math.abs(localOffset) % 60).padStart(2, "0")
    const scheduledAtRFC3339 = `${scheduledAt}T${scheduledTime}:00${sign}${hh}:${mm}`

    try {
      const booking = await createBooking(buildBookingBody(draft, quote.id, scheduledAtRFC3339, cleanPhone, billing))

      // Succès : le brouillon est effacé et le bouton reste inactif pendant la navigation
      // (le verrou n'est pas rendu : aucun second envoi possible).
      clearDraft()
      window.location.assign(bookingNextUrl(booking))
    } catch (err) {
      submitLock.release()
      setLoading(false)
      if (err instanceof ApiError && err.status === 401) {
        router.push("/login?redirect=/booking")
        return
      }
      // 403 « vérifiez votre email avant de réserver » uniquement ; autre 403 → message normal
      if (isEmailNotVerifiedError(err)) {
        setEmailUnverified(true)
        return
      }
      // 409 : une course existe déjà pour ce devis (demande déjà envoyée)
      if (err instanceof ApiError && err.status === 409) {
        setAlreadyBooked(true)
        return
      }
      // 422 « devis expiré ou inactif » (page restée ouverte) : nouveau devis, une seule fois ;
      // rien n'est renvoyé tout seul, le client revoit le prix puis valide de nouveau.
      if (canRenewQuote(err, quoteRenewed)) {
        setQuoteRenewed(true)
        forgetSavedQuote(draft)
        const fresh = renewedQuote(quote.id, await quoteQuery.refetch())
        if (fresh) {
          const next = isB2b ? null : (priceAmounts(fresh)?.ttcCents ?? null)
          setNotice(quoteRenewedMessage(amounts?.ttcCents ?? null, next))
        }
        // Renouvellement en échec : l'encadré « prix non calculé » et son « Réessayer » s'affichent,
        // le bouton reste inactif (aucun devis valide).
        return
      }
      // 422 sur l'adresse de facturation : message de l'API sous le champ
      if (err instanceof ApiError && isBillingAddressApiError(err.status, err.message)) {
        setBillingError(errorMessage(err, "Adresse de facturation invalide."))
        return
      }
      setError(errorMessage(err, "Une erreur est survenue. Veuillez réessayer."))
    }
  }

  // Chaque saisie est gardée dans le brouillon de l'onglet (relu du stockage : il porte le devis
  // enregistré), pour survivre au rechargement.
  const handleBillingChange = (value: string) => {
    setBilling(value)
    setBillingError(null)
    saveBillingAddress(value)
  }

  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const minDate = tomorrow.toISOString().split("T")[0]!

  // Lecture du brouillon en cours
  if (draft === null) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  // Aucun brouillon disponible (arrivée directe, nouvel onglet, réservation déjà envoyée)
  if (draft === undefined) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12 text-center">
        <p className="text-muted-foreground">
          Aucune demande de transport en cours dans cet onglet.
        </p>
        <div className="mt-4 flex flex-col items-center gap-2 text-sm">
          <Link href="/#devis" className="text-primary underline-offset-4 hover:underline">
            Faire un devis
          </Link>
          <Link href="/dashboard" className="text-primary underline-offset-4 hover:underline">
            Voir mes réservations
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <div className="mb-6">
        <BackButton href="/" />
      </div>
      <h1 className="mb-2 text-3xl font-bold">Votre réservation</h1>
      <p className="mb-8 text-muted-foreground">
        Vérifiez les détails{isB2b ? "" : " et le prix"}, puis choisissez la date de votre transport.
      </p>

      <div className="space-y-6">
        {/* Résumé du devis */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Truck className="size-4 text-primary" />
              Résumé de votre demande
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-x-4 gap-y-2">
              <div>
                <p className="text-xs text-muted-foreground">Départ</p>
                <p className="line-clamp-2 font-medium">{draft.pickup || "—"}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Arrivée</p>
                <p className="line-clamp-2 font-medium">{draft.delivery || "—"}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Camion</p>
                <p className="font-medium">{draft.truck}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Manutentionnaires</p>
                <p className="font-medium">
                  {draft.handlers === 0 ? "Aucun" : draft.handlers}
                </p>
              </div>
              {draft.comment && (
                <div className="col-span-2">
                  <p className="text-xs text-muted-foreground">Commentaire</p>
                  <p className="font-medium">{draft.comment}</p>
                </div>
              )}
              <div className="col-span-2" data-testid="summary-billing">
                <p className="text-xs text-muted-foreground">Adresse de facturation</p>
                <p className="break-words font-medium">
                  {billing.trim() || `${draft.pickup} (adresse de départ)`}
                </p>
              </div>
            </div>

            {/* Prix du devis enregistré : celui de la course qui sera créée */}
            {!isB2b && (
              <div className="border-t border-border/50 pt-3" aria-live="polite">
                {quoteQuery.isPending ? (
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" />
                    Calcul du prix…
                  </div>
                ) : price ? (
                  <div data-testid="booking-price">
                    <div className="flex items-end justify-between">
                      <span className="text-muted-foreground">{price.label}</span>
                      <span className="text-2xl font-bold text-primary">{price.main}</span>
                    </div>
                    <p className="mt-1 text-right text-xs text-muted-foreground">{price.secondary}</p>
                  </div>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>

        {quoteQuery.isError && quoteQuery.error instanceof QuoteAlreadyBookedError && (
          <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {ALREADY_BOOKED_MESSAGE}{" "}
            <Link href="/dashboard" className="underline underline-offset-4">
              Voir mes réservations
            </Link>
          </p>
        )}

        {quoteQuery.isError && !(quoteQuery.error instanceof QuoteAlreadyBookedError) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <div className="space-y-2">
              <p>
                {errorMessage(
                  quoteQuery.error,
                  "Le prix de votre demande n'a pas pu être calculé. Réessayez.",
                )}
              </p>
              <div className="flex flex-wrap gap-3">
                <Button type="button" size="sm" variant="outline" onClick={() => void quoteQuery.refetch()}>
                  Réessayer
                </Button>
                <Link href="/#devis" className="self-center underline underline-offset-4">
                  Refaire le devis
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* Contact, date et heure */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Téléphone, adresse de facturation, date et heure souhaitées</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-4">
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="contact-phone">Téléphone de contact pour le transport</Label>
                <Input
                  id="contact-phone"
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  placeholder="06 12 34 56 78"
                  value={phone}
                  aria-invalid={phoneInvalid}
                  aria-describedby="contact-phone-help"
                  onChange={(e) => {
                    setPhone(e.target.value)
                    setPhoneInvalid(false)
                  }}
                  required
                />
                <p
                  id="contact-phone-help"
                  role={phoneInvalid ? "alert" : undefined}
                  className={`text-xs ${phoneInvalid ? "text-destructive" : "text-muted-foreground"}`}
                >
                  {phoneInvalid
                    ? PHONE_INVALID_MESSAGE
                    : `Utilisé pour vous joindre au sujet de ce transport. ${PHONE_HELP}`}
                </p>
              </div>
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="billing-address">Adresse de facturation</Label>
                <Input
                  id="billing-address"
                  type="text"
                  autoComplete="billing street-address"
                  maxLength={BILLING_ADDRESS_INPUT_MAX}
                  value={billing}
                  aria-invalid={!!billingError}
                  aria-describedby="billing-address-help"
                  onChange={(e) => handleBillingChange(e.target.value)}
                />
                <p
                  id="billing-address-help"
                  role={billingError ? "alert" : undefined}
                  className={`text-xs ${billingError ? "text-destructive" : "text-muted-foreground"}`}
                >
                  {billingError ??
                    (billing.trim()
                      ? "Elle figurera sur votre facture. Pré-remplie avec l'adresse de départ : modifiez-la si besoin."
                      : "Champ vide : votre facture portera l'adresse de départ.")}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="date">Date</Label>
                <Input
                  id="date"
                  type="date"
                  min={minDate}
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="time">Heure</Label>
                <Input
                  id="time"
                  type="time"
                  value={scheduledTime}
                  onChange={(e) => setScheduledTime(e.target.value)}
                  required
                />
              </div>
            </CardContent>
          </Card>

          <EmailUnverifiedBanner visible={emailUnverified} />

          {alreadyBooked && (
            <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {ALREADY_BOOKED_MESSAGE}{" "}
              <Link href="/dashboard" className="underline underline-offset-4">
                Voir mes réservations
              </Link>
            </p>
          )}

          {notice && (
            <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700">
              {notice}
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {error}
            </p>
          )}

          <Button type="submit" size="lg" className="w-full" disabled={loading || !quote || quoteQuery.isFetching}>
            {loading && <Loader2 className="mr-2 size-4 animate-spin" />}
            {isB2b ? "Confirmer la réservation" : "Continuer vers le paiement"}
          </Button>

          <p className="text-center text-xs text-muted-foreground">
            {isB2b
              ? "Aucun paiement en ligne : votre course est confirmée dès l'envoi."
              : amounts && amounts.ttcCents !== null
                ? `Aucun débit à cette étape. Vous payez ${formatEuros(amounts.ttcCents)} TTC à l'étape suivante : votre réservation est confirmée après le paiement.`
                : "Aucun débit à cette étape. Le montant TTC vous est indiqué à l'étape suivante, avant le paiement : votre réservation est confirmée après le paiement."}
            {!isB2b && draft.comment
              ? " Comme vous avez laissé un commentaire, notre équipe valide votre demande après le paiement."
              : ""}
          </p>
        </form>
      </div>
    </div>
  )
}
