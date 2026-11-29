"use client"

import { useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Ban, Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { cancelPaidBooking } from "@/lib/api"
import {
  CANCEL_PAID_WARNING,
  CANCEL_REASON_MAX,
  REFUND_AFTER_CANCEL_NOTICE,
  REFUND_LATER_NOTICE,
  afterCancel,
  cancelPaidErrorMessage,
  cancelReasonError,
  cancelReasonLength,
  type CancelChoice,
} from "@/lib/admin-cancel"
import { focusReturnTarget, selectedTab } from "@/lib/focus-return"
import type { BookingWithClient } from "@/lib/types"
import { RefundModal } from "./RefundModal"

// Annulation admin d'une course payée, montée par la liste (et non par la carte) : la course annulée
// peut quitter la liste affichée (« Toutes les courses » exclut les annulées) sans emporter la
// confirmation, l'erreur ni la modale de remboursement.
export function CancelPaidDialog({
  booking,
  queryKey,
  onClose,
}: {
  booking: BookingWithClient
  // Clé exacte de la liste affichée (RefundModal y met à jour le plafond après remboursement)
  queryKey: unknown[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [refundCents, setRefundCents] = useState<number | null>(null)
  // Verrou synchrone : isPending n'est vrai qu'au rendu suivant, un double clic enverrait deux requêtes.
  const sending = useRef(false)
  // Bouton « Annuler la course » de la carte : la carte peut avoir quitté la liste à la fermeture
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  const finalFocus = () => focusReturnTarget(opener, selectedTab)

  const reload = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-bookings"] })
    queryClient.invalidateQueries({ queryKey: ["admin-stripe-reconciliation"] })
  }

  // Variable choice : ne sert qu'à onSuccess (suite de l'annulation), pas à la requête
  const mutation = useMutation<BookingWithClient, Error, { choice: CancelChoice }>({
    mutationFn: () => cancelPaidBooking(booking.id, reason.trim()),
    onSuccess: (updated, { choice }) => {
      reload()
      const outcome = afterCancel(updated, choice)
      if (outcome.kind === "refund") setRefundCents(outcome.maxCents)
      else setDone(outcome.message)
    },
    onError: (err) => {
      setError(cancelPaidErrorMessage(err))
      reload()
    },
    onSettled: () => {
      sending.current = false
    },
  })

  const submit = (choice: CancelChoice) => {
    if (sending.current) return
    const formError = cancelReasonError(reason)
    if (formError) {
      setError(formError)
      return
    }
    sending.current = true
    setError(null)
    mutation.mutate({ choice })
  }

  if (refundCents !== null) {
    return (
      <RefundModal
        open
        bookingId={booking.id}
        maxCents={refundCents}
        queryKey={queryKey}
        notice={REFUND_AFTER_CANCEL_NOTICE}
        finalFocus={finalFocus}
        onClose={() => {
          // Remboursé ou non : toutes les listes relues (badge « À rembourser » à jour)
          reload()
          onClose()
        }}
      />
    )
  }

  const pending = mutation.isPending
  const length = cancelReasonLength(reason)

  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen && !pending) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={finalFocus}
        className="max-h-[90vh] max-w-md gap-0 overflow-y-auto p-0 bg-background"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <DialogTitle className="font-semibold">
            {done ? "Course annulée" : "Annuler cette course payée ?"}
          </DialogTitle>
          <DialogClose
            render={
              <button
                disabled={pending}
                className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-lg:-m-2.5 max-lg:p-3.5"
                aria-label="Fermer"
              />
            }
          >
            <X className="size-4" />
          </DialogClose>
        </div>

        {done ? (
          <div className="space-y-4 p-5">
            <p role="status" className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-primary">
              {done}
            </p>
            {/* Le bouton cliqué a disparu avec le formulaire : focus ici, sinon il tombe sur <body> */}
            <Button className="w-full" autoFocus onClick={onClose}>
              Fermer
            </Button>
          </div>
        ) : (
          <div className="space-y-4 p-5">
            <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <Ban className="mt-0.5 size-4 shrink-0" />
              <div className="space-y-1">
                <p>
                  <strong>Cette annulation ne rembourse pas.</strong> {CANCEL_PAID_WARNING}
                </p>
                <p>{REFUND_LATER_NOTICE}</p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cancel-paid-reason" className="text-sm font-medium">
                Motif (facultatif, envoyé au client)
              </label>
              <Textarea
                id="cancel-paid-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                disabled={pending}
                placeholder="Ex : aucun chauffeur disponible à cette date"
                aria-describedby="cancel-paid-reason-help"
              />
              <p id="cancel-paid-reason-help" className="text-xs text-muted-foreground">
                Cité dans l&apos;e-mail d&apos;annulation du client, conservé nulle part. {length} / {CANCEL_REASON_MAX}
              </p>
            </div>

            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}

            <div className="flex flex-col gap-2">
              <Button type="button" variant="destructive" disabled={pending} onClick={() => submit("now")}>
                {pending && mutation.variables?.choice === "now" && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                Annuler et rembourser maintenant
              </Button>
              <Button type="button" variant="outline" disabled={pending} onClick={() => submit("later")}>
                {pending && mutation.variables?.choice === "later" && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                Annuler, rembourser plus tard
              </Button>
              <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
                Ne pas annuler
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
