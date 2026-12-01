"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Calendar, Clock, CreditCard, MapPin, Package, Pencil, XCircle } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import type { Booking, BookingStatus } from "@/lib/types"
import { EditAddressModal } from "@/components/EditAddressModal"
import { CancelBookingModal } from "@/components/CancelBookingModal"
import { useRole } from "@/components/RoleProvider"
import { addressEditAction, isChargeInProgress } from "@/lib/booking-status"
import { AddressPaidNotice } from "@/components/AddressPaidNotice"
import { formatEuros, priceAmounts } from "@/lib/price"

export const STATUS_LABEL: Record<BookingStatus, string> = {
  awaiting_payment: "En attente de paiement",
  payment_processing: "Débit en cours",
  payment_failed: "Paiement échoué",
  pending_review: "En attente",
  confirmed: "Confirmé",
  assigned: "Chauffeur assigné",
  done: "Terminé",
  cancelled: "Annulé",
}

export const STATUS_VARIANT: Record<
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

const CANCELLABLE_STATUSES = new Set<BookingStatus>([
  "awaiting_payment",
  "pending_review",
  "confirmed",
  "assigned",
])

export function BookingCardClient({ booking }: { booking: Booking }) {
  const router = useRouter()
  const isB2b = useRole() === "b2b"
  const [editOpen, setEditOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const date = new Date(booking.scheduled_at)
  const addressAction = addressEditAction(booking)
  // Particulier : TTC en prix principal, HT en mention secondaire. Entreprise : prix masqué par l'API.
  const amounts = isB2b ? null : priceAmounts(booking)

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle className="text-sm font-medium">
              Transport #{booking.id.slice(0, 8)}
            </CardTitle>
            <CardDescription className="flex items-center gap-1">
              <Calendar className="size-3" />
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
            </CardDescription>
          </div>
          {/* Statut inconnu de cette version du site (nouvel état de l'API) : libellé neutre */}
          <Badge variant={STATUS_VARIANT[booking.status] ?? "outline"}>
            {STATUS_LABEL[booking.status] ?? "En cours de traitement"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5 text-sm">
          <div className="flex gap-2">
            <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
            <span className="text-muted-foreground line-clamp-1">
              {booking.pickup_address}
            </span>
          </div>
          <div className="flex gap-2">
            <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="text-muted-foreground line-clamp-1">
              {booking.delivery_address}
            </span>
          </div>
          {booking.billing_address && (
            <p className="break-words text-xs text-muted-foreground" data-testid="card-billing">
              Adresse de facturation : {booking.billing_address}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <Package className="size-3" />
            {booking.truck_type}
          </span>
          {booking.helpers_count > 0 && (
            <span className="flex items-center gap-1">
              <Clock className="size-3" />
              {booking.helpers_count} manutentionnaire
              {booking.helpers_count > 1 ? "s" : ""}
            </span>
          )}
          {amounts && (
            <span className="ml-auto text-right" data-testid="card-price">
              <span className="font-medium text-foreground">
                {amounts.ttcCents !== null
                  ? `${formatEuros(amounts.ttcCents)} TTC`
                  : `${formatEuros(amounts.htCents)} HT`}
              </span>
              {amounts.ttcCents !== null && (
                <span className="block">soit {formatEuros(amounts.htCents)} HT</span>
              )}
            </span>
          )}
        </div>

        {!isB2b && booking.status === "awaiting_payment" && (
          <Link
            href={`/booking/payment?id=${booking.id}`}
            className={buttonVariants({ size: "sm", className: "w-full" })}
          >
            <CreditCard className="mr-2 size-3.5" />
            Reprendre le paiement
          </Link>
        )}
        {!isB2b && booking.status === "payment_failed" && (
          <Link
            href={`/booking/payment?id=${booking.id}`}
            className={buttonVariants({
              variant: "destructive",
              size: "sm",
              className: "w-full",
            })}
          >
            <CreditCard className="mr-2 size-3.5" />
            Mettre à jour mon paiement
          </Link>
        )}

        {/* payment_processing n'est ni modifiable ni annulable : on explique pourquoi */}
        {isChargeInProgress(booking.status) && (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-500">
            Paiement en cours de traitement : l&apos;annulation et la modification
            d&apos;adresse seront de nouveau possibles une fois le débit terminé.
          </p>
        )}

        {addressAction === "paid" && (
          <AddressPaidNotice className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" />
        )}

        {addressAction === "edit" && (
          <Button
            size="sm"
            variant="outline"
            className="w-full"
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="mr-2 size-3.5" />
            Modifier l&apos;adresse
          </Button>
        )}

        {CANCELLABLE_STATUSES.has(booking.status) && (
          <Button
            size="sm"
            variant="outline"
            className="w-full text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setCancelOpen(true)}
          >
            <XCircle className="mr-2 size-3.5" />
            Annuler la réservation
          </Button>
        )}
      </CardContent>

      <EditAddressModal
        key={editOpen ? `${booking.id}-open` : `${booking.id}-closed`}
        open={editOpen}
        booking={booking}
        onClose={() => setEditOpen(false)}
        onUpdated={() => {
          setEditOpen(false)
          router.refresh()
        }}
        onPaidConflict={() => router.refresh()}
      />

      <CancelBookingModal
        open={cancelOpen}
        booking={booking}
        onClose={() => setCancelOpen(false)}
        onCancelled={() => {
          setCancelOpen(false)
          router.refresh()
        }}
      />
    </Card>
  )
}
