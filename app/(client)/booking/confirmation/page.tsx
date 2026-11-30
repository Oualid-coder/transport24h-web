"use client"

import { useSearchParams } from "next/navigation"
import { Suspense, useEffect, useState } from "react"
import { sendAdsEvent } from "@/lib/consent"
import { AlertCircle, CheckCircle2, Clock, CreditCard, Home, LayoutDashboard, Loader2, RotateCw, XCircle } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import Link from "next/link"
import { getBookingById } from "@/lib/api"
import { BackButton } from "@/components/BackButton"
import type { Booking } from "@/lib/types"
import { useRole } from "@/components/RoleProvider"
import {
  CONFIRMATION_NOT_FOUND_MESSAGE,
  CONFIRMATION_NOT_FOUND_TITLE,
  confirmationLoadFailure,
  confirmationView,
  isPaidStatus,
  type ConfirmationTone,
} from "@/lib/booking-confirmation"
import { formatEuros, priceAmounts } from "@/lib/price"

type LoadState =
  | { kind: "loading" }
  | { kind: "loaded"; booking: Booking }
  | { kind: "failed"; notFound: boolean; title: string; message: string }

const TONE_ICON: Record<ConfirmationTone, { wrapper: string; icon: React.ReactNode }> = {
  success: { wrapper: "bg-green-light", icon: <CheckCircle2 className="size-10 text-primary" /> },
  info: { wrapper: "bg-muted", icon: <Clock className="size-10 text-muted-foreground" /> },
  warning: { wrapper: "bg-amber-500/10", icon: <CreditCard className="size-10 text-amber-600" /> },
  error: { wrapper: "bg-destructive/10", icon: <XCircle className="size-10 text-destructive" /> },
}

function ConfirmationContent() {
  const sp = useSearchParams()
  const id = sp.get("id") ?? ""
  const isB2b = useRole() === "b2b"

  const [state, setState] = useState<LoadState>({ kind: "loading" })
  // Incrémenté par « Réessayer » / « Actualiser » : relit l'état de la course
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    if (!id) return
    let cancelled = false

    getBookingById(id)
      .then((b) => {
        if (cancelled) return
        setState({ kind: "loaded", booking: b })
        if (!isB2b && isPaidStatus(b.status)) {
          // N'envoie rien sans consentement Google Ads
          sendAdsEvent("conversion", {
            send_to: "AW-18483112134/DcpjCMyZz48dEMbRt-1E",
            value: 1.0,
            currency: "EUR",
            transaction_id: id,
          })
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ kind: "failed", ...confirmationLoadFailure(err) })
      })

    return () => {
      cancelled = true
    }
  }, [id, isB2b, reloadToken])

  const reload = () => {
    setState({ kind: "loading" })
    setReloadToken((n) => n + 1)
  }

  if (id && state.kind === "loading") {
    return (
      <div className="flex min-h-[70vh] items-center justify-center" role="status" aria-label="Chargement de la réservation">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  // Le titre, l'icône et le texte viennent de l'état réel de la course ; sans course lue
  // (identifiant absent, introuvable, erreur), jamais de succès.
  let tone: ConfirmationTone = "error"
  let title = CONFIRMATION_NOT_FOUND_TITLE
  let message = CONFIRMATION_NOT_FOUND_MESSAGE
  let booking: Booking | null = null
  let canPay = false
  let paid = false
  let canReload = false
  let stateName = "not_found"

  if (state.kind === "loaded") {
    const view = confirmationView(state.booking.status, isB2b)
    booking = state.booking
    tone = view.tone
    title = view.title
    message = view.message
    canPay = view.canPay
    paid = view.paid
    canReload = view.kind === "processing" || view.kind === "unknown"
    stateName = view.kind
  } else if (state.kind === "failed") {
    title = state.title
    message = state.message
    canReload = !state.notFound
    stateName = state.notFound ? "not_found" : "unavailable"
  }

  const amounts = booking && !isB2b ? priceAmounts(booking) : null
  const failedLoad = state.kind !== "loaded"

  return (
    <div className="relative flex min-h-[70vh] items-center justify-center px-4">
      <div className="absolute top-4 left-4">
        <BackButton href="/" />
      </div>
      <div className="w-full max-w-md text-center" data-testid="confirmation" data-state={stateName}>
        <div className={`mx-auto mb-6 flex size-20 items-center justify-center rounded-full ${failedLoad ? "bg-destructive/10" : TONE_ICON[tone].wrapper}`}>
          {failedLoad ? <AlertCircle className="size-10 text-destructive" /> : TONE_ICON[tone].icon}
        </div>

        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="mt-2 text-muted-foreground" role={failedLoad || tone === "error" ? "alert" : "status"}>
          {message}
        </p>

        {booking && (
          <div className="mt-6 rounded-lg border border-border/50 bg-card px-6 py-4">
            <p className="text-xs text-muted-foreground">Référence de réservation</p>
            <p className="mt-1 font-mono text-2xl font-bold tracking-widest text-primary">
              {booking.reference}
            </p>
            {amounts && amounts.ttcCents !== null && (
              <p className="mt-3 text-sm text-muted-foreground" data-testid="confirmation-amount">
                {paid ? "Montant payé" : "Montant"} :{" "}
                <span className="font-semibold text-foreground">{formatEuros(amounts.ttcCents)} TTC</span>
                <span className="block text-xs">soit {formatEuros(amounts.htCents)} HT</span>
              </p>
            )}
          </div>
        )}

        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-center">
          {booking && canPay && (
            <Link
              href={`/booking/payment?id=${booking.id}`}
              className={buttonVariants({ variant: "default" })}
            >
              <CreditCard className="mr-2 size-4" />
              {stateName === "payment_failed" ? "Réessayer le paiement" : "Payer ma réservation"}
            </Link>
          )}
          {canReload && (
            <Button type="button" variant={failedLoad ? "default" : "outline"} onClick={reload}>
              <RotateCw className="mr-2 size-4" />
              {failedLoad ? "Réessayer" : "Actualiser"}
            </Button>
          )}
          <Link
            href="/dashboard"
            className={buttonVariants({ variant: booking && canPay ? "outline" : canReload && failedLoad ? "outline" : "default" })}
          >
            <LayoutDashboard className="mr-2 size-4" />
            Voir mes réservations
          </Link>
          <Link
            href="/"
            className={buttonVariants({ variant: "outline" })}
          >
            <Home className="mr-2 size-4" />
            Retour à l&apos;accueil
          </Link>
        </div>
      </div>
    </div>
  )
}

export default function ConfirmationPage() {
  return (
    <Suspense fallback={null}>
      <ConfirmationContent />
    </Suspense>
  )
}
