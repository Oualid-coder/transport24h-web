"use client"

import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Ban,
  Calendar,
  CheckCircle2,
  CreditCard,
  Euro,
  FileText,
  Loader2,
  Mail,
  Receipt,
  MapPin,
  MessageSquare,
  PencilLine,
  RotateCcw,
  Truck,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { cancelUnpaidBooking, confirmBooking, rejectBooking, sendInvoice, unassignDriver, updateBookingPrice, ApiError } from "@/lib/api"
import { errorMessage } from "@/lib/error-message"
import { assignDriverLabel, canUnassignDriver, driverDisplayName, unassignConfirmText } from "@/lib/driver-assignment"
import type { BookingStatus, BookingWithClient, PaginatedBookings } from "@/lib/types"
import { paymentBadge } from "@/lib/payment-status"
import { isChargeInProgress } from "@/lib/booking-status"
import { canAdjustPrice } from "@/lib/price-adjustment"
import { canRefund, refundSummary } from "@/lib/refund"
import { canCancelPaid, isToRefund } from "@/lib/admin-cancel"
import { billingAddressLabel } from "@/lib/admin-billing-address"
import { BookingPhotoSection } from "@/components/BookingPhotoSection"
import { AssignDriverModal } from "./AssignDriverModal"
import { BillingAddressModal } from "./BillingAddressModal"
import { EditDateModal } from "./EditDateModal"
import { PriceAdjustmentModal } from "./PriceAdjustmentModal"

// ── Constantes d'affichage ────────────────────────────────────────────────────

const STATUS_LABEL: Record<BookingStatus, string> = {
  awaiting_payment: "En attente de paiement",
  payment_processing: "Débit en cours",
  payment_failed: "Paiement échoué",
  pending_review: "À valider",
  confirmed: "Confirmé",
  assigned: "Chauffeur assigné",
  done: "Terminé",
  cancelled: "Annulé",
}

const STATUS_VARIANT: Record<
  BookingStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  awaiting_payment: "outline",
  payment_processing: "outline", // même badge que l'attente de paiement
  payment_failed: "destructive",
  pending_review: "secondary",
  confirmed: "default",
  assigned: "default",
  done: "outline",
  cancelled: "destructive",
}

const fmt = (n: number) =>
  n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// ── Composant ─────────────────────────────────────────────────────────────────

export function BookingCard({
  booking,
  queryKey,
  onCancelPaid,
  onRefund,
}: {
  booking: BookingWithClient
  queryKey: unknown[]
  // Annulation d'une course payée, confirmée par la liste (CancelPaidDialog)
  onCancelPaid?: (booking: BookingWithClient) => void
  // Remboursement, monté par la liste : la carte peut quitter l'onglet « À rembourser » une fois remboursée
  onRefund: (booking: BookingWithClient) => void
}) {
  const queryClient = useQueryClient()
  const [editingPrice, setEditingPrice] = useState(false)
  const [priceInput, setPriceInput] = useState(fmt(booking.price_ht))
  const [assignOpen, setAssignOpen] = useState(false)
  const [editDateOpen, setEditDateOpen] = useState(false)
  const [billingOpen, setBillingOpen] = useState(false)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [unassignOpen, setUnassignOpen] = useState(false)
  const [unassignError, setUnassignError] = useState<string | null>(null)
  const [invoiceMsg, setInvoiceMsg] = useState<{ type: "success" | "error"; text: string } | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [rejectError, setRejectError] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [priceError, setPriceError] = useState<string | null>(null)

  const priceTVA = booking.price_ttc - booking.price_ht
  const driverName = driverDisplayName(booking)
  const chargeInProgress = isChargeInProgress(booking.status)
  // price_locked est la règle de l'API (domain.IsPriceLocked) ; le débit en cours bloque aussi.
  const priceEditable = !booking.price_locked && !chargeInProgress
  // Montants réellement encaissés et remboursés (le prix TTC a pu changer après le paiement)
  const refundInfo = refundSummary(booking)
  // Adresse de facturation (absente : les documents portent l'adresse d'enlèvement)
  const billing = billingAddressLabel(booking)

  const priceMutation = useMutation({
    mutationFn: (ht: number) => updateBookingPrice(booking.id, ht),
    onMutate: () => setPriceError(null),
    onError: (err) => {
      setPriceError(
        err instanceof ApiError ? err.message : "Erreur lors de la modification du prix.",
      )
    },
    onSuccess: (updated) => {
      setEditingPrice(false)
      queryClient.setQueryData<PaginatedBookings>(queryKey, (old) =>
        old ? { ...old, bookings: old.bookings.map((b) => (b.id === updated.id ? updated : b)) } : old,
      )
    },
  })

  // 204 sans corps : on recharge la liste. Sur 409 (refus en cours, course remboursée ou
  // annulée entre-temps), message de l'API affiché et liste rechargée (l'état a changé).
  const confirmMutation = useMutation({
    mutationFn: () => confirmBooking(booking.id),
    onMutate: () => setConfirmError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (err) => {
      setConfirmError(
        err instanceof ApiError ? err.message : "Erreur lors de la confirmation de la réservation.",
      )
      if (err instanceof ApiError && err.status === 409) queryClient.invalidateQueries({ queryKey })
    },
  })

  const cancelMutation = useMutation({
    mutationFn: () => cancelUnpaidBooking(booking.id),
    onSuccess: () => {
      setCancelOpen(false)
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (err) => {
      setCancelError(
        err instanceof ApiError ? err.message : "Erreur lors de l'annulation.",
      )
    },
  })

  const rejectMutation = useMutation({
    mutationFn: () => rejectBooking(booking.id),
    onSuccess: () => {
      setRejectOpen(false)
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (err) => {
      setRejectError(
        err instanceof ApiError ? err.message : "Erreur lors du refus de la réservation.",
      )
      if (err instanceof ApiError && err.status === 409) queryClient.invalidateQueries({ queryKey })
    },
  })

  // 204 sans corps : liste rechargée. 409 (course plus assignée entre-temps) : message de
  // l'API affiché dans la confirmation et liste rechargée (l'état a changé).
  const unassignMutation = useMutation({
    mutationFn: () => unassignDriver(booking.id),
    onMutate: () => setUnassignError(null),
    onSuccess: () => {
      setUnassignOpen(false)
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (err) => {
      setUnassignError(errorMessage(err, "Le chauffeur n'a pas pu être retiré. Réessayez."))
      if (err instanceof ApiError && err.status === 409) queryClient.invalidateQueries({ queryKey })
    },
  })

  const sendMutation = useMutation({
    mutationFn: (invoiceId: string) => sendInvoice(invoiceId),
    onSuccess: () => {
      setInvoiceMsg({ type: "success", text: "Facture envoyée avec succès." })
    },
    onError: (err) => {
      const text =
        err instanceof ApiError ? err.message : "Erreur lors de l'envoi de la facture."
      setInvoiceMsg({ type: "error", text })
    },
  })

  const date = new Date(booking.scheduled_at)
  const payment = paymentBadge(booking.payment_status)

  return (
    <>
      <Card className="overflow-hidden">
        {/* ── En-tête ─────────────────────────────────────────────────────── */}
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="font-mono text-xs text-muted-foreground">
                #{booking.id.slice(0, 8).toUpperCase()}
              </p>
              <p className="flex items-center gap-1.5 text-sm font-medium">
                <Calendar className="size-3.5 text-primary" />
                {date.toLocaleDateString("fr-FR", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })}
                {" à "}
                {date.toLocaleTimeString("fr-FR", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={STATUS_VARIANT[booking.status]}>
                {STATUS_LABEL[booking.status]}
              </Badge>
              <Badge className={payment.className}>
                {booking.payment_status === "paid" && (
                  <CreditCard className="mr-1 size-3" />
                )}
                {payment.label}
                {booking.last4 ? ` ·· ${booking.last4}` : ""}
              </Badge>
              {isToRefund(booking) && (
                <Badge className="border-amber-500/30 bg-amber-500/10 text-amber-500">
                  <RotateCcw className="mr-1 size-3" />
                  À rembourser
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* ── Client ──────────────────────────────────────────────────── */}
          <div className="flex items-start gap-3 rounded-lg bg-accent/40 px-3 py-2.5">
            <Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 text-sm">
              <p className="font-medium">
                {booking.client_first_name} {booking.client_last_name}
              </p>
              <p className="mt-0.5 truncate text-xs text-muted-foreground max-lg:whitespace-normal max-lg:break-words">
                {booking.client_email}
                {booking.client_phone && (
                  <>
                    {" · "}
                    <a
                      href={`tel:${booking.client_phone}`}
                      className="hover:underline max-lg:inline-block max-lg:py-3.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {booking.client_phone}
                    </a>
                  </>
                )}
              </p>
            </div>
          </div>

          {/* ── Chauffeur affecté (absent sans chauffeur ou avec une API antérieure) ── */}
          {driverName && (
            <div className="flex items-center gap-3 px-3 text-sm">
              <UserCheck className="size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0 truncate">
                <span className="text-muted-foreground">Chauffeur : </span>
                <span className="font-medium">{driverName}</span>
              </p>
            </div>
          )}

          {/* ── Adresses ────────────────────────────────────────────────── */}
          <div className="space-y-1.5 text-sm">
            <div className="flex gap-2">
              <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
              <span className="line-clamp-1 text-muted-foreground">
                {booking.pickup_address}
              </span>
            </div>
            <div className="flex gap-2">
              <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground/50" />
              <span className="line-clamp-1 text-muted-foreground">
                {booking.delivery_address}
              </span>
            </div>
            {/* Adresse de facturation : jamais envoyée au chauffeur (l'API ne la lui renvoie pas) */}
            <div className="flex items-start gap-2">
              <Receipt className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0 flex-1 break-words text-muted-foreground">
                <span>Facturation : </span>
                <span className={billing.missing ? "italic" : "text-foreground"}>{billing.text}</span>
              </p>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 shrink-0 max-lg:size-11"
                onClick={() => setBillingOpen(true)}
                title="Modifier l'adresse de facturation"
                aria-label="Modifier l'adresse de facturation"
              >
                <PencilLine className="size-3.5" />
              </Button>
            </div>
          </div>

          {/* ── Détails transport ───────────────────────────────────────── */}
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <Truck className="size-3.5" />
              {booking.truck_type}
            </span>
            {booking.helpers_count > 0 && (
              <span className="flex items-center gap-1">
                <Users className="size-3.5" />
                {booking.helpers_count} manutentionnaire
                {booking.helpers_count > 1 ? "s" : ""}
              </span>
            )}
            <span>{booking.distance_km.toFixed(0)} km</span>
            <span>{booking.volume_m3} m³</span>
          </div>

          {/* ── Commentaire client ──────────────────────────────────────── */}
          {booking.client_comment && (
            <div className="flex gap-2 rounded-lg border border-border/50 bg-card px-3 py-2 text-sm">
              <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <p className="text-muted-foreground italic">
                &ldquo;{booking.client_comment}&rdquo;
              </p>
            </div>
          )}

          {/* ── Prix ────────────────────────────────────────────────────── */}
          <div className="rounded-lg bg-accent/40 px-3 py-2.5">
            {editingPrice && priceEditable ? (
              <div className="flex items-center gap-2">
                <div className="flex flex-1 items-center gap-2">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    className="h-7 w-32 text-sm"
                    autoFocus
                  />
                  <span className="text-xs text-muted-foreground">€ HT</span>
                </div>
                <Button
                  size="sm"
                  className="h-7"
                  disabled={priceMutation.isPending}
                  onClick={() => priceMutation.mutate(parseFloat(priceInput))}
                >
                  {priceMutation.isPending && (
                    <Loader2 className="mr-1 size-3 animate-spin" />
                  )}
                  Sauver
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  onClick={() => {
                    setEditingPrice(false)
                    setPriceError(null)
                    setPriceInput(fmt(booking.price_ht))
                  }}
                >
                  Annuler
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-between max-xl:flex-wrap max-xl:gap-2">
                {/* max-xl : jusqu'à 1279 px (cartes sur deux colonnes à 1024 px), la mention du prix passe à la ligne */}
                <div className="flex items-baseline gap-4 text-sm max-xl:flex-wrap max-xl:gap-x-3">
                  <span className="text-muted-foreground">
                    HT{" "}
                    <span className="font-medium text-foreground">
                      {fmt(booking.price_ht)} €
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    TVA{" "}
                    <span className="font-medium text-foreground">
                      {fmt(priceTVA)} €
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    TTC{" "}
                    <span className="text-base font-bold text-primary">
                      {fmt(booking.price_ttc)} €
                    </span>
                  </span>
                </div>
                {chargeInProgress ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    Prix bloqué (débit en cours)
                  </span>
                ) : booking.price_locked ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    Prix verrouillé (course payée)
                  </span>
                ) : (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-7 shrink-0"
                    onClick={() => {
                      setPriceError(null)
                      setEditingPrice(true)
                    }}
                    title="Modifier le prix"
                  >
                    <PencilLine className="size-3.5" />
                  </Button>
                )}
              </div>
            )}
            {refundInfo && (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
                <span>
                  Encaissé :{" "}
                  <span className="font-medium text-foreground">{refundInfo.charged}</span>
                </span>
                <span>
                  Déjà remboursé :{" "}
                  <span className="font-medium text-foreground">{refundInfo.refunded}</span>
                </span>
                <span>
                  Remboursable :{" "}
                  <span className="font-medium text-foreground">{refundInfo.refundable}</span>
                </span>
              </div>
            )}
            {priceError && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {priceError}
              </p>
            )}
          </div>

          {/* ── Actions ─────────────────────────────────────────────────── */}
          <div className="flex flex-wrap gap-2">
            {booking.status === "pending_review" && !chargeInProgress && (
              <>
                <Button
                  size="sm"
                  className="flex-1"
                  disabled={confirmMutation.isPending}
                  onClick={() => confirmMutation.mutate()}
                >
                  {confirmMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-1.5 size-3.5" />
                  )}
                  Confirmer
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => {
                    setRejectError(null)
                    setRejectOpen(true)
                  }}
                >
                  <Ban className="mr-1.5 size-3.5" />
                  Refuser
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              onClick={() => setAssignOpen(true)}
            >
              <UserPlus className="mr-1.5 size-3.5" />
              {assignDriverLabel(booking.status)}
            </Button>
            {canUnassignDriver(booking.status) && (
              <Button
                size="sm"
                variant="outline"
                className="flex-1 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => {
                  setUnassignError(null)
                  setUnassignOpen(true)
                }}
              >
                <UserMinus className="mr-1.5 size-3.5" />
                Retirer le chauffeur
              </Button>
            )}
            {booking.status !== "done" && booking.status !== "cancelled" && (
              <Button
                size="sm"
                variant="outline"
                className="flex-1"
                onClick={() => setEditDateOpen(true)}
              >
                <Calendar className="mr-1.5 size-3.5" />
                Modifier la date
              </Button>
            )}
            {booking.invoice_id && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  onClick={() =>
                    window.open(
                      `/api/proxy/admin/invoices/${booking.invoice_id}/pdf`,
                      "_blank",
                    )
                  }
                >
                  <FileText className="mr-1.5 size-3.5" />
                  Voir la facture
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  disabled={sendMutation.isPending}
                  onClick={() => {
                    const id = booking.invoice_id
                    if (!id) return
                    setInvoiceMsg(null)
                    sendMutation.mutate(id)
                  }}
                >
                  {sendMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <Mail className="mr-1.5 size-3.5" />
                  )}
                  Envoyer la facture
                </Button>
              </>
            )}
            {canRefund(booking) && (
              <Button
                size="sm"
                variant="outline"
                className="flex-1 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => onRefund(booking)}
              >
                <RotateCcw className="mr-1.5 size-3.5" />
                Rembourser
              </Button>
            )}
            {canAdjustPrice(booking) && (
              <Button
                size="sm"
                variant="outline"
                className="flex-1"
                onClick={() => setAdjustOpen(true)}
              >
                <Euro className="mr-1.5 size-3.5" />
                Ajuster le prix
              </Button>
            )}
            {booking.status === "awaiting_payment" && !chargeInProgress && (
              <Button
                size="sm"
                variant="outline"
                className="flex-1 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => {
                  setCancelError(null)
                  setCancelOpen(true)
                }}
              >
                <Ban className="mr-1.5 size-3.5" />
                Annuler la réservation
              </Button>
            )}
            {onCancelPaid && canCancelPaid(booking) && (
              <Button
                size="sm"
                variant="outline"
                className="flex-1 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => onCancelPaid(booking)}
              >
                <Ban className="mr-1.5 size-3.5" />
                Annuler la course
              </Button>
            )}
          </div>

          {chargeInProgress && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
              Débit en cours : annulation, remboursement et modification du prix sont
              bloqués jusqu&apos;à la fin du paiement.
            </p>
          )}

          {/* ── Feedback envoi facture ───────────────────────────────────── */}
          {invoiceMsg && (
            <p
              className={`text-xs ${
                invoiceMsg.type === "success" ? "text-primary" : "text-destructive"
              }`}
            >
              {invoiceMsg.text}
            </p>
          )}

          {/* ── Feedback annulation ─────────────────────────────────────────── */}
          {cancelError && (
            <p className="text-xs text-destructive">{cancelError}</p>
          )}

          {/* ── Feedback confirmation ─────────────────────────────────────────── */}
          {confirmError && (
            <p className="text-xs text-destructive">{confirmError}</p>
          )}

          {/* ── Feedback refus ────────────────────────────────────────────────── */}
          {rejectError && (
            <p className="text-xs text-destructive">{rejectError}</p>
          )}

          {/* ── Photos ──────────────────────────────────────────────────── */}
          <BookingPhotoSection bookingId={booking.id} variant="admin" />
        </CardContent>
      </Card>

      <Dialog
        open={cancelOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && !cancelMutation.isPending) setCancelOpen(false)
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="max-w-md gap-0 overflow-hidden p-0 bg-background"
        >
          <div className="flex items-center justify-between border-b border-border px-5 py-4">
            <DialogTitle className="font-semibold">
              Annuler la réservation ?
            </DialogTitle>
            <DialogClose
              render={
                <button
                  disabled={cancelMutation.isPending}
                  className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-lg:-m-2.5 max-lg:p-3.5"
                  aria-label="Fermer"
                />
              }
            >
              <X className="size-4" />
            </DialogClose>
          </div>
          <div className="space-y-4 p-5">
            <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <Ban className="mt-0.5 size-4 shrink-0" />
              <p>
                Cette réservation n&apos;a jamais été payée, elle sera{" "}
                <strong>annulée définitivement</strong>. Aucun remboursement ne
                sera effectué.
              </p>
            </div>
            {cancelError && (
              <p role="alert" className="text-xs text-destructive">
                {cancelError}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                disabled={cancelMutation.isPending}
                onClick={() => setCancelOpen(false)}
              >
                Retour
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="flex-1"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate()}
              >
                {cancelMutation.isPending && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Confirmer l&apos;annulation
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={rejectOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && !rejectMutation.isPending) setRejectOpen(false)
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="max-w-md gap-0 overflow-hidden p-0 bg-background"
        >
          <div className="flex items-center justify-between border-b border-border px-5 py-4">
            <DialogTitle className="font-semibold">
              Refuser la réservation ?
            </DialogTitle>
            <DialogClose
              render={
                <button
                  disabled={rejectMutation.isPending}
                  className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-lg:-m-2.5 max-lg:p-3.5"
                  aria-label="Fermer"
                />
              }
            >
              <X className="size-4" />
            </DialogClose>
          </div>
          <div className="space-y-4 p-5">
            <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <Ban className="mt-0.5 size-4 shrink-0" />
              <p>
                La réservation sera <strong>refusée</strong> et le client{" "}
                <strong>remboursé intégralement</strong>. Cette action est
                irréversible.
              </p>
            </div>
            {rejectError && (
              <p role="alert" className="text-xs text-destructive">
                {rejectError}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                disabled={rejectMutation.isPending}
                onClick={() => setRejectOpen(false)}
              >
                Retour
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="flex-1"
                disabled={rejectMutation.isPending}
                onClick={() => rejectMutation.mutate()}
              >
                {rejectMutation.isPending && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Confirmer le refus
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={unassignOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && !unassignMutation.isPending) setUnassignOpen(false)
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="max-w-md gap-0 overflow-hidden p-0 bg-background"
        >
          <div className="flex items-center justify-between border-b border-border px-5 py-4">
            <DialogTitle className="font-semibold">
              Retirer le chauffeur ?
            </DialogTitle>
            <DialogClose
              render={
                <button
                  disabled={unassignMutation.isPending}
                  className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-lg:-m-2.5 max-lg:p-3.5"
                  aria-label="Fermer"
                />
              }
            >
              <X className="size-4" />
            </DialogClose>
          </div>
          <div className="space-y-4 p-5">
            <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <UserMinus className="mt-0.5 size-4 shrink-0" />
              <p>{unassignConfirmText(booking.is_b2b)}</p>
            </div>
            {unassignError && (
              <p role="alert" className="text-xs text-destructive">
                {unassignError}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                disabled={unassignMutation.isPending}
                onClick={() => setUnassignOpen(false)}
              >
                Retour
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="flex-1"
                disabled={unassignMutation.isPending}
                onClick={() => unassignMutation.mutate()}
              >
                {unassignMutation.isPending && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Confirmer le retrait
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AssignDriverModal
        open={assignOpen}
        bookingId={booking.id}
        title={assignDriverLabel(booking.status)}
        queryKey={queryKey}
        onClose={() => setAssignOpen(false)}
      />
      <BillingAddressModal
        open={billingOpen}
        bookingId={booking.id}
        current={booking.billing_address}
        queryKey={queryKey}
        onClose={() => setBillingOpen(false)}
      />
      <EditDateModal
        open={editDateOpen}
        bookingId={booking.id}
        currentScheduledAt={booking.scheduled_at}
        queryKey={queryKey}
        onClose={() => setEditDateOpen(false)}
      />
      <PriceAdjustmentModal
        open={adjustOpen}
        bookingId={booking.id}
        currentPriceHT={booking.price_ht}
        queryKey={queryKey}
        onClose={() => setAdjustOpen(false)}
      />
    </>
  )
}
