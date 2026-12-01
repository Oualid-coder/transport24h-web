"use client"

import { loadStripe } from "@stripe/stripe-js"
import {
  Elements,
  CardNumberElement,
  CardExpiryElement,
  CardCvcElement,
  useStripe,
  useElements,
} from "@stripe/react-stripe-js"
import { useSearchParams, useRouter } from "next/navigation"
import { Suspense, useEffect, useRef, useState } from "react"
import { Calendar, CreditCard, Info, Lock, Loader2, MapPin, Package } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { createSetupIntent, confirmSetupIntent, getBookingById, ApiError } from "@/lib/api"
import { EmailUnverifiedBanner } from "@/components/EmailUnverifiedBanner"
import { isEmailNotVerifiedError } from "@/lib/email-verification"
import type { Booking } from "@/lib/types"
import { isChargeInProgress } from "@/lib/booking-status"
import { confirmSetupErrorMessage } from "@/lib/payment-errors"
import { formatEuros, payButtonLabel, priceAmounts, vatRateLabel } from "@/lib/price"
import { createSubmitLock } from "@/lib/submit-lock"
import { paymentPageRedirect } from "@/lib/booking-confirmation"

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "")

const STRIPE_ELEMENT_STYLE = {
  base: {
    color: "#111827",
    fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
    fontSize: "14px",
    iconColor: "#6b7280",
    "::placeholder": { color: "#9ca3af" },
  },
  invalid: { color: "#ef4444", iconColor: "#ef4444" },
}

function StripeFieldWrapper({
  children,
  hasError,
}: {
  children: React.ReactNode
  hasError?: boolean
}) {
  return (
    <div
      className={`rounded-md border bg-background px-3 py-2.5 transition-colors ${hasError ? "border-destructive" : "border-input"}`}
    >
      {children}
    </div>
  )
}

// ── Réponses de POST /payments/confirm-setup ─────────────────────────────────

// Messages clients : jamais de détail technique (le message brut de l'API n'est pas affiché).

// Suivi du statut après un 202 (débit déjà en cours) : interrogation espacée, bornée.
const STATUS_POLL_INTERVAL_MS = 3_000
const STATUS_POLL_MAX_ATTEMPTS = 40 // ≈ 2 minutes

// ── Formulaire Stripe (doit être enfant de <Elements>) ────────────────────────

function CheckoutForm({
  booking,
  clientSecret,
}: {
  booking: Booking
  clientSecret: string
}) {
  const stripe = useStripe()
  const elements = useElements()
  const router = useRouter()

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cardholderName, setCardholderName] = useState("")
  const [nameTouched, setNameTouched] = useState(false)
  const [numberComplete, setNumberComplete] = useState(false)
  const [expiryComplete, setExpiryComplete] = useState(false)
  const [cvcComplete, setCvcComplete] = useState(false)
  const [numberError, setNumberError] = useState<string | null>(null)
  const [expiryError, setExpiryError] = useState<string | null>(null)
  const [cvcError, setCvcError] = useState<string | null>(null)
  const [hazmatAcknowledged, setHazmatAcknowledged] = useState(false)
  // Débit déjà en cours (202, ou page ouverte pendant un débit) : formulaire verrouillé.
  const alreadyProcessing = isChargeInProgress(booking.status)
  const [processing, setProcessing] = useState(alreadyProcessing)
  // true = plus de suivi automatique (délai dépassé, ou débit déjà en cours à l'ouverture).
  const [processingTimedOut, setProcessingTimedOut] = useState(alreadyProcessing)
  const unmounted = useRef(false)
  // Verrou synchrone : un double clic ne lance qu'un débit. Gardé après un succès (navigation)
  // et pendant le suivi d'un débit en cours ; rendu seulement quand un nouvel essai est permis.
  const [submitLock] = useState(createSubmitLock)

  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
    }
  }, [])

  // Rafraîchit le statut jusqu'à la sortie de payment_processing. Lancé depuis
  // l'action utilisateur (pas un fetch de rendu) ; s'arrête au démontage.
  const followChargeStatus = async () => {
    for (let attempt = 0; attempt < STATUS_POLL_MAX_ATTEMPTS; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, STATUS_POLL_INTERVAL_MS))
      if (unmounted.current) return
      let current: Booking
      try {
        current = await getBookingById(booking.id)
      } catch {
        continue // erreur réseau passagère : on réessaie au prochain tour
      }
      if (unmounted.current) return
      if (isChargeInProgress(current.status)) continue
      if (current.status === "payment_failed") {
        submitLock.release()
        setProcessing(false)
        setLoading(false)
        setError("Le paiement a été refusé. Vous pouvez réessayer avec une autre carte.")
        return
      }
      if (current.status === "awaiting_payment") {
        submitLock.release()
        setProcessing(false)
        setLoading(false)
        setError("Le paiement n'a pas abouti. Vous pouvez réessayer.")
        return
      }
      router.push(`/booking/confirmation?id=${booking.id}`)
      return
    }
    if (!unmounted.current) setProcessingTimedOut(true)
  }

  const stripeReady = !!stripe && !!elements
  const allComplete =
    numberComplete &&
    expiryComplete &&
    cvcComplete &&
    cardholderName.trim().length > 0

  // Montant débité : le TTC de la course fourni par l'API (jamais recalculé avec un taux supposé).
  const amounts = priceAmounts(booking)
  const ttc = amounts?.ttcCents ?? null

  const scheduledDate = new Date(booking.scheduled_at).toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })

  const nameError = nameTouched && cardholderName.trim().length === 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loading || processing || ttc === null) return

    if (!stripe || !elements) {
      setError("Le formulaire de paiement n'est pas encore prêt. Veuillez patienter.")
      return
    }

    if (!submitLock.tryAcquire()) return
    setLoading(true)
    setError(null)

    const cardNumber = elements.getElement(CardNumberElement)
    if (!cardNumber) {
      setError("Une erreur inattendue est survenue. Veuillez recharger la page.")
      setLoading(false)
      submitLock.release()
      return
    }

    const { setupIntent, error: stripeErr } = await stripe.confirmCardSetup(
      clientSecret,
      {
        payment_method: {
          card: cardNumber,
          billing_details: { name: cardholderName.trim() },
        },
      },
    )

    if (stripeErr) {
      setError(stripeErr.message ?? "Erreur lors de la validation de la carte.")
      setLoading(false)
      submitLock.release()
      return
    }

    const pm = setupIntent?.payment_method
    let pmId: string | undefined
    if (typeof pm === "string") pmId = pm
    else if (pm && "id" in pm) pmId = pm.id

    if (!pmId) {
      setError("Impossible de récupérer la méthode de paiement.")
      setLoading(false)
      submitLock.release()
      return
    }

    try {
      const result = await confirmSetupIntent(booking.id, pmId)
      if (result.processing) {
        // 202 : un débit est déjà en cours — ne pas relancer, suivre le statut.
        setProcessing(true)
        setLoading(false)
        void followChargeStatus()
        return
      }
      router.push(`/booking/confirmation?id=${booking.id}`)
    } catch (err) {
      setError(confirmSetupErrorMessage(err))
      setLoading(false)
      submitLock.release()
    }
  }

  return (
    <div className="mx-auto max-w-lg space-y-6 px-4 py-12">
      <div>
        <h1 className="text-2xl font-bold">Paiement de votre réservation</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Référence{" "}
          <span className="font-mono font-semibold text-foreground">
            {booking.reference}
          </span>
        </p>
      </div>

      {/* Résumé */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Package className="size-4 text-primary" />
            Détails de la course
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-start gap-2.5">
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div>
              <p className="text-xs text-muted-foreground">Départ</p>
              <p className="font-medium">{booking.pickup_address}</p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-primary" />
            <div>
              <p className="text-xs text-muted-foreground">Arrivée</p>
              <p className="font-medium">{booking.delivery_address}</p>
            </div>
          </div>
          {booking.billing_address && (
            <div className="flex items-start gap-2.5">
              <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Adresse de facturation</p>
                <p className="break-words font-medium">{booking.billing_address}</p>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2.5">
            <Calendar className="size-3.5 shrink-0 text-muted-foreground" />
            <p className="font-medium capitalize">{scheduledDate}</p>
          </div>
          <div className="border-t border-border/50 pt-3">
            {amounts && ttc !== null ? (
              <div data-testid="payment-amount">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Total à payer TTC</span>
                  <span className="text-lg font-bold">{formatEuros(ttc)}</span>
                </div>
                <p className="mt-1 text-right text-xs text-muted-foreground">
                  {amounts.vatRate === null
                    ? `soit ${formatEuros(amounts.htCents)} HT`
                    : `dont TVA ${vatRateLabel(amounts.vatRate)}\u00a0% — ${formatEuros(amounts.htCents)} HT`}
                </p>
              </div>
            ) : (
              <p role="alert" className="text-destructive">
                Le montant de cette réservation est indisponible : le paiement est impossible pour
                le moment. Rechargez la page ou contactez-nous.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Formulaire carte */}
      <form onSubmit={handleSubmit} className="space-y-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <CreditCard className="size-4 text-primary" />
              Coordonnées bancaires
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {!stripeReady ? (
              <div className="space-y-3" aria-busy="true" aria-label="Chargement du formulaire de paiement">
                <div className="space-y-1.5">
                  <div className="h-3.5 w-28 animate-pulse rounded bg-muted" />
                  <div className="h-10 animate-pulse rounded-md bg-muted" />
                </div>
                <div className="space-y-1.5">
                  <div className="h-3.5 w-28 animate-pulse rounded bg-muted" />
                  <div className="h-10 animate-pulse rounded-md bg-muted" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="h-3.5 w-20 animate-pulse rounded bg-muted" />
                    <div className="h-10 animate-pulse rounded-md bg-muted" />
                  </div>
                  <div className="space-y-1.5">
                    <div className="h-3.5 w-20 animate-pulse rounded bg-muted" />
                    <div className="h-10 animate-pulse rounded-md bg-muted" />
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* Nom du titulaire */}
                <div className="space-y-1.5">
                  <Label htmlFor="cardholder-name" className="text-xs">
                    Nom du titulaire
                  </Label>
                  <Input
                    id="cardholder-name"
                    type="text"
                    placeholder="Jean Dupont"
                    autoComplete="cc-name"
                    value={cardholderName}
                    aria-invalid={nameError}
                    onChange={(e) => setCardholderName(e.target.value)}
                    onBlur={() => setNameTouched(true)}
                  />
                  {nameError && (
                    <p className="text-xs text-destructive">
                      Le nom du titulaire est requis.
                    </p>
                  )}
                </div>

                {/* Numéro de carte */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Numéro de carte</Label>
                  <StripeFieldWrapper hasError={!!numberError}>
                    <CardNumberElement
                      options={{ style: STRIPE_ELEMENT_STYLE, showIcon: true }}
                      onChange={(e) => {
                        setNumberComplete(e.complete)
                        setNumberError(e.error?.message ?? null)
                      }}
                    />
                  </StripeFieldWrapper>
                  {numberError && (
                    <p className="text-xs text-destructive">{numberError}</p>
                  )}
                </div>

                {/* Expiration + CVC */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Date d&apos;expiration</Label>
                    <StripeFieldWrapper hasError={!!expiryError}>
                      <CardExpiryElement
                        options={{ style: STRIPE_ELEMENT_STYLE }}
                        onChange={(e) => {
                          setExpiryComplete(e.complete)
                          setExpiryError(e.error?.message ?? null)
                        }}
                      />
                    </StripeFieldWrapper>
                    {expiryError && (
                      <p className="text-xs text-destructive">{expiryError}</p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Code de sécurité</Label>
                    <StripeFieldWrapper hasError={!!cvcError}>
                      <CardCvcElement
                        options={{ style: STRIPE_ELEMENT_STYLE }}
                        onChange={(e) => {
                          setCvcComplete(e.complete)
                          setCvcError(e.error?.message ?? null)
                        }}
                      />
                    </StripeFieldWrapper>
                    {cvcError && (
                      <p className="text-xs text-destructive">{cvcError}</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Info paiement */}
        <div className="flex items-start gap-2.5 rounded-lg border border-green/20 bg-green-light px-4 py-3">
          <Lock className="mt-0.5 size-4 shrink-0 text-primary" />
          <p className="text-sm text-muted-foreground">
            Votre carte est débitée de{" "}
            <span className="font-medium text-foreground">
              {ttc !== null ? `${formatEuros(ttc)} TTC` : "du montant TTC de la réservation"}
            </span>{" "}
            dès que vous cliquez sur « Payer et réserver ».
            {booking.client_comment
              ? " Votre demande comporte un commentaire : notre équipe la valide après le paiement."
              : " Votre réservation est confirmée dès le paiement accepté."}
          </p>
        </div>

        {/* Avertissement matières dangereuses */}
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              Matières dangereuses interdites
            </span>{" "}
            — Le transport de produits inflammables, chimiques, ou de toute
            matière dangereuse identifiée par un pictogramme de danger est
            strictement interdit. Le client est seul responsable du contenu
            transporté.
          </p>
          <label className="flex cursor-pointer items-start gap-2 text-xs">
            <input
              type="checkbox"
              checked={hazmatAcknowledged}
              onChange={(e) => setHazmatAcknowledged(e.target.checked)}
              className="mt-0.5 shrink-0 accent-primary"
            />
            <span>
              Je confirme ne transporter aucun produit inflammable, chimique,
              ou dangereux identifié par un pictogramme de danger.
            </span>
          </label>
        </div>

        {/* Rappel politique d'annulation */}
        <div className="flex items-start gap-2.5 rounded-lg border border-green/20 bg-green-light px-4 py-3">
          <Info className="mt-0.5 size-4 shrink-0 text-primary" />
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">
              En cas d&apos;annulation :
            </span>{" "}
            remboursement intégral si plus de 24h avant la prestation, 50&nbsp;%
            entre 2h et 24h, aucun remboursement en dessous de 2h.{" "}
            <a
              href="/cgv"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4 hover:no-underline"
            >
              Voir les CGV
            </a>{" "}
            pour plus de détails.
          </p>
        </div>

        {processing && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-600"
          >
            {processingTimedOut ? (
              <Info className="mt-0.5 size-4 shrink-0" />
            ) : (
              <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" />
            )}
            <div className="space-y-1">
              <p className="font-medium">Paiement en cours de traitement</p>
              <p className="text-xs">
                {processingTimedOut ? (
                  <>
                    {!alreadyProcessing && "Le traitement prend plus de temps que prévu. "}
                    Ne relancez pas le paiement :
                    suivez son statut dans{" "}
                    <a href="/dashboard" className="underline underline-offset-4">
                      votre espace client
                    </a>
                    .
                  </>
                ) : (
                  "Ne fermez pas cette page et ne relancez pas le paiement : le statut se met à jour automatiquement."
                )}
              </p>
            </div>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        <Button
          type="submit"
          size="lg"
          className="w-full"
          disabled={
            loading || processing || ttc === null || !stripeReady || !allComplete || !hazmatAcknowledged
          }
        >
          {loading ? (
            <Loader2 className="mr-2 size-4 animate-spin" />
          ) : allComplete ? (
            <CreditCard className="mr-2 size-4" />
          ) : (
            <Lock className="mr-2 size-4" />
          )}
          {ttc !== null ? payButtonLabel(ttc) : "Payer et réserver"}
        </Button>

        <p className="text-center text-xs text-muted-foreground">
          Paiement sécurisé par{" "}
          <span className="font-semibold text-foreground">Stripe</span>
        </p>
      </form>
    </div>
  )
}

// ── Contenu principal (fetchs + rendu Elements) ───────────────────────────────

function PaymentContent() {
  const sp = useSearchParams()
  const router = useRouter()
  const bookingId = sp.get("id") ?? ""

  const [booking, setBooking] = useState<Booking | null>(null)
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [emailUnverified, setEmailUnverified] = useState(false)

  useEffect(() => {
    if (document.cookie.includes("user_role=b2b")) {
      router.replace("/dashboard")
    }
  }, [router])

  useEffect(() => {
    if (!bookingId) return

    Promise.all([getBookingById(bookingId), createSetupIntent(bookingId)])
      .then(([b, si]) => {
        // Course qui n'est plus à payer (déjà payée, annulée ; retour arrière après le paiement) :
        // la page de confirmation affiche son état réel, aucun second débit n'est proposé.
        const elsewhere = paymentPageRedirect(b)
        if (elsewhere) {
          router.replace(elsewhere)
          return
        }
        setBooking(b)
        setClientSecret(si.client_secret)
      })
      .catch((err) => {
        // 403 « vérifiez votre email avant de payer » uniquement ; autre 403 → message normal
        if (isEmailNotVerifiedError(err)) {
          setEmailUnverified(true)
        } else {
          setFetchError(
            err instanceof ApiError
              ? err.message
              : "Impossible de charger la page de paiement.",
          )
        }
      })
  }, [bookingId, router])

  const displayError = !bookingId ? "Identifiant de réservation manquant." : fetchError

  if (emailUnverified) {
    return (
      <div className="mx-auto max-w-lg px-4 py-12">
        <EmailUnverifiedBanner visible />
        <Button type="button" variant="outline" className="mt-4 w-full" onClick={() => window.location.reload()}>
          J&apos;ai vérifié mon email, réessayer
        </Button>
      </div>
    )
  }

  if (displayError) {
    return (
      <div className="mx-auto max-w-lg px-4 py-12">
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {displayError}
        </p>
      </div>
    )
  }

  if (!booking || !clientSecret) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <Elements stripe={stripePromise}>
      <CheckoutForm booking={booking} clientSecret={clientSecret} />
    </Elements>
  )
}

// ── Export ────────────────────────────────────────────────────────────────────

export default function PaymentPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <PaymentContent />
    </Suspense>
  )
}
