"use client"

import { useMutation } from "@tanstack/react-query"
import { AlertCircle, Loader2, TriangleAlert, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import type { Booking, BookingStatus, CancellationResult } from "@/lib/types"
import { cancelBooking, ApiError } from "@/lib/api"
import { errorMessage } from "@/lib/error-message"
import { useRole } from "@/components/RoleProvider"
import { cancelTier } from "@/lib/cancel-tier"

// ── helpers ───────────────────────────────────────────────────────────────────

const fmt = (cents: number) =>
  (cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const PAID_STATUSES = new Set<BookingStatus>(["pending_review", "confirmed", "assigned"])

// Le message de remboursement de l'API commence en minuscule (phrase de log) :
// on met seulement la première lettre en majuscule pour l'affichage.
function sentence(msg: string): string {
  const t = msg.trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t
}

// ── composant ─────────────────────────────────────────────────────────────────

interface Props {
  open: boolean
  booking: Booking
  onClose: () => void
  onCancelled: () => void
}

export function CancelBookingModal({ open, booking, onClose, onCancelled }: Props) {
  const isB2b = useRole() === "b2b"
  const isPaid = !isB2b && PAID_STATUSES.has(booking.status)
  // Une seule lecture de l'horloge pour le palier et « après l'heure »
  const tier = isPaid ? cancelTier(booking.scheduled_at) : null
  const pct: 0 | 50 | 100 = tier?.pct ?? 0
  const past = tier?.past ?? false
  const estimatedEuros = (booking.price_ttc ?? 0) * pct / 100

  const mutation = useMutation<CancellationResult, Error>({
    mutationFn: () => cancelBooking(booking.id),
  })

  // 409 : message métier de l'API affiché tel quel (ex. débit en cours, état non annulable).
  const conflictMessage =
    mutation.isError &&
    mutation.error instanceof ApiError &&
    mutation.error.status === 409
      ? mutation.error.message ||
        "Cette réservation ne peut pas être annulée dans son état actuel."
      : null
  const refundMessage = mutation.data?.refund_message
    ? sentence(mutation.data.refund_message)
    : null

  const handleDismiss = (isOpen: boolean) => {
    if (isOpen || mutation.isPending) return
    if (mutation.isSuccess) onCancelled()
    else onClose()
  }

  return (
    <Dialog open={open} onOpenChange={handleDismiss}>
      <DialogContent
        showCloseButton={false}
        className="max-w-md gap-0 overflow-hidden p-0 bg-background"
      >
        {/* En-tête */}
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <DialogTitle className="font-semibold">Annuler la réservation</DialogTitle>
          <DialogClose
            render={
              <button
                disabled={mutation.isPending}
                className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-lg:-m-2.5 max-lg:p-3.5"
                aria-label="Fermer"
              />
            }
          >
            <X className="size-4" />
          </DialogClose>
        </div>

        <div className="space-y-4 p-5">
          {mutation.isSuccess ? (
            /* ── État succès ── */
            <>
              {isB2b || !mutation.data ? (
                <p className="text-sm text-muted-foreground">
                  Annulation confirmée.
                </p>
              ) : mutation.data.refund_failed ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-400">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                  <span>
                    Annulation enregistrée.{" "}
                    {refundMessage ?? (
                      <>
                        Le remboursement attendu ({mutation.data.refund_percent}&nbsp;%)
                        n&apos;a pas pu être déclenché automatiquement. Notre équipe prendra
                        en charge votre dossier.
                      </>
                    )}
                  </span>
                </div>
              ) : mutation.data.refund_amount_cents > 0 ? (
                <p className="text-sm text-muted-foreground">
                  Annulation confirmée. Un remboursement de{" "}
                  <span className="font-medium text-foreground">
                    {fmt(mutation.data.refund_amount_cents)} €
                  </span>{" "}
                  TTC a été déclenché sur votre carte.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Annulation confirmée. Aucun remboursement applicable.
                </p>
              )}
              {/* refund_message hors échec : affiché sous le récapitulatif */}
              {refundMessage && mutation.data && !mutation.data.refund_failed && (
                <p role="status" className="text-sm text-muted-foreground">
                  {refundMessage}
                </p>
              )}
              <Button className="w-full" onClick={onCancelled}>
                Fermer
              </Button>
            </>
          ) : (
            /* ── Confirmation ── */
            <>
              <div className="space-y-2 text-sm text-muted-foreground">
                {isB2b ? (
                  <p>Cette annulation est définitive.</p>
                ) : isPaid ? (
                  <>
                    {pct === 100 && (
                      <p>
                        Vous annulez{" "}
                        <span className="font-medium text-foreground">plus de 24 h</span>{" "}
                        avant la course — remboursement intégral (100 %), soit environ{" "}
                        <span className="font-medium text-foreground">
                          {estimatedEuros.toLocaleString("fr-FR", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{" "}
                          €
                        </span>{" "}
                        TTC.
                      </p>
                    )}
                    {pct === 50 && (
                      <p>
                        Vous annulez{" "}
                        <span className="font-medium text-foreground">entre 2 et 24 h</span>{" "}
                        avant la course — remboursement à 50 %, soit environ{" "}
                        <span className="font-medium text-foreground">
                          {estimatedEuros.toLocaleString("fr-FR", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{" "}
                          €
                        </span>{" "}
                        TTC.
                      </p>
                    )}
                    {pct === 0 && past && (
                      <p>
                        L&apos;heure prévue de la course est{" "}
                        <span className="font-medium text-foreground">passée</span> —
                        conformément aux CGV,{" "}
                        <span className="font-medium text-foreground">aucun remboursement</span>{" "}
                        ne sera effectué.
                      </p>
                    )}
                    {pct === 0 && !past && (
                      <p>
                        La course est dans{" "}
                        <span className="font-medium text-foreground">moins de 2 h</span> —
                        conformément aux CGV,{" "}
                        <span className="font-medium text-foreground">aucun remboursement</span>{" "}
                        ne sera effectué.
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground/70">
                      Le montant exact est calculé au moment de l&apos;annulation.
                    </p>
                  </>
                ) : (
                  <p>
                    Cette réservation n&apos;a pas encore été payée. L&apos;annulation sera
                    immédiate, sans remboursement.
                  </p>
                )}
              </div>


              {conflictMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                  {conflictMessage}
                </div>
              )}
              {mutation.isError && !conflictMessage && (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                  {errorMessage(mutation.error, "Une erreur est survenue. Veuillez réessayer.")}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onClose}
                  disabled={mutation.isPending}
                >
                  Conserver
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={mutation.isPending}
                  onClick={() => mutation.mutate()}
                >
                  {mutation.isPending && (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  )}
                  Confirmer l&apos;annulation
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
