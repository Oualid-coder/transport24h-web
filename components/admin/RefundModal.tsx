"use client"

import { useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { adminRefund } from "@/lib/api"
import { formatCents } from "@/lib/price-adjustment"
import { applyRefundToList, parseRefundCents, refundFailure, refundFormError, refundInputValue } from "@/lib/refund"
import type { PaginatedBookings } from "@/lib/types"

interface RefundModalProps {
  open: boolean
  bookingId: string
  // Montant par défaut et plafond, en centimes (refundCapCents)
  maxCents: number
  queryKey: unknown[]
  onClose: () => void
  // Message affiché en tête du formulaire (ex. remboursement juste après une annulation)
  notice?: string
  // Cible du focus à la fermeture (défaut : élément qui avait le focus à l'ouverture)
  finalFocus?: () => HTMLElement | true
}

export function RefundModal({
  open,
  bookingId,
  maxCents,
  queryKey,
  onClose,
  notice,
  finalFocus,
}: RefundModalProps) {
  const queryClient = useQueryClient()
  const [amountInput, setAmountInput] = useState(refundInputValue(maxCents))
  const [reason, setReason] = useState("")
  // Montant envoyé (centimes), fixé à la soumission : c'est lui que le message de succès affiche.
  const [sentCents, setSentCents] = useState<number | null>(null)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 422 « supérieur au remboursable » : le plafond connu ici est périmé, plus aucun envoi possible
  const [refundableChanged, setRefundableChanged] = useState(false)
  // Verrou synchrone : isPending n'est vrai qu'au rendu suivant, deux soumissions dans la même tâche
  // enverraient deux remboursements (clé Stripe différente à chaque appel côté API).
  const sending = useRef(false)

  const mutation = useMutation({
    mutationFn: (cents: number) => adminRefund(bookingId, cents, reason.trim()),
    onSuccess: (_res, cents) => {
      setSuccess(true)
      // Plafond à jour même si le rechargement de la liste échoue
      queryClient.setQueryData<PaginatedBookings>(queryKey, (old) => applyRefundToList(old, bookingId, cents))
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (err) => {
      const failure = refundFailure(err)
      setError(failure.message)
      if (failure.refundableChanged) setRefundableChanged(true)
      // Toute erreur : la course a pu changer (remboursée ailleurs, débit en cours…), liste relue.
      queryClient.invalidateQueries({ queryKey })
    },
    onSettled: () => {
      sending.current = false
    },
  })

  // Montant saisi tel qu'il sera envoyé (null si la saisie est invalide ou dépasse le plafond)
  const parsedCents = parseRefundCents(amountInput)
  const typedCents = parsedCents !== null && parsedCents <= maxCents ? parsedCents : null

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (sending.current) return
    const formError = refundFormError(amountInput, reason, maxCents)
    const cents = parseRefundCents(amountInput)
    if (formError || cents === null) {
      setError(formError ?? "Montant invalide.")
      return
    }
    setError(null)
    sending.current = true
    setSentCents(cents)
    mutation.mutate(cents)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen && !mutation.isPending) onClose()
      }}
    >
      <DialogContent
        finalFocus={finalFocus}
        showCloseButton={false}
        className="max-w-md gap-0 overflow-hidden p-0 bg-background"
      >
        {/* En-tête */}
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <DialogTitle className="font-semibold">
            {success ? "Remboursement initié" : refundableChanged ? "Remboursement non effectué" : "Rembourser ce paiement"}
          </DialogTitle>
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

        {success ? (
          /* ── État succès ── */
          <div className="space-y-4 p-5">
            <div className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-primary">
              <p>
                Remboursement de{" "}
                <strong>{sentCents === null ? "" : formatCents(sentCents)}</strong> initié
                avec succès. Le client reçoit un e-mail de remboursement, puis son avoir.
                L&apos;argent apparaît sur son moyen de paiement sous 5 à 10 jours
                ouvrés, selon sa banque.
              </p>
            </div>
            <Button className="w-full" autoFocus onClick={onClose}>
              Fermer
            </Button>
          </div>
        ) : refundableChanged ? (
          /* ── Montant remboursable changé (422) : ni formulaire ni ancien plafond ── */
          <div className="space-y-4 p-5">
            <p
              role="alert"
              className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              {error}
            </p>
            {/* Le bouton cliqué a disparu avec le formulaire : focus ici, sinon il tombe sur <body> */}
            <Button className="w-full" autoFocus onClick={onClose}>
              Fermer
            </Button>
          </div>
        ) : (
          /* ── Formulaire ── */
          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            {notice && (
              <p role="status" className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
                {notice}
              </p>
            )}
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-500">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <p>
                Cette action est <strong>irréversible</strong>. Le
                remboursement sera traité par Stripe.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="refund-amount" className="text-sm font-medium">
                Montant à rembourser (€ TTC)
              </label>
              <Input
                id="refund-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="font-mono"
                aria-describedby={error ? "refund-max refund-error" : "refund-max"}
                aria-invalid={!!error}
              />
              <p id="refund-max" className="text-xs text-muted-foreground">
                Maximum : {formatCents(maxCents)}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="refund-reason" className="text-sm font-medium">
                Motif
              </label>
              <Textarea
                id="refund-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                placeholder="Ex : Annulation client, prestation non réalisée…"
                aria-describedby={error ? "refund-error" : undefined}
                aria-invalid={!!error}
              />
            </div>

            {error && (
              <p id="refund-error" role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}

            {typedCents !== null && (
              <p className="text-sm">
                Montant remboursé au client :{" "}
                <strong>{formatCents(typedCents)}</strong>
              </p>
            )}

            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={onClose}
                disabled={mutation.isPending}
              >
                Annuler
              </Button>
              <Button
                type="submit"
                variant="destructive"
                className="flex-1"
                disabled={mutation.isPending}
              >
                {mutation.isPending && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Confirmer le remboursement
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
