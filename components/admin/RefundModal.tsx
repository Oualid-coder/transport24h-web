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
import {
  applyRefundToList,
  forgetRefundRequest,
  keepRefundRequest,
  keptRefundRequest,
  parseRefundCents,
  refundBody,
  refundFailure,
  refundFormError,
  refundInputValue,
  refundSuccessMessage,
  requestToKeep,
  REFUND_ABANDON_CONFIRM_LABEL,
  type RefundRequest,
} from "@/lib/refund"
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
  // Demande restée sans réponse sûre lors d'une ouverture précédente : reproposée telle quelle
  // (même request_id, même montant, même motif).
  const [kept] = useState(() => keptRefundRequest(bookingId))
  // Clé de la demande (A105) : une par ouverture, gardée pour tout nouvel essai ; la fenêtre est
  // démontée après un succès, la prochaine ouverture (nouveau remboursement) en tire une autre.
  // Renouvelée seulement par l'abandon confirmé d'une demande gardée (abandonRequest).
  const [requestId, setRequestId] = useState(() => kept?.requestId ?? crypto.randomUUID())
  // Demande gardée (figée) : relançable à l'identique, ou arrêtée (kept.stopped) et seulement affichée.
  const [locked, setLocked] = useState<RefundRequest | null>(kept)
  const [amountInput, setAmountInput] = useState(refundInputValue(kept?.cents ?? maxCents))
  const [reason, setReason] = useState(kept?.reason ?? "")
  // Message de succès (montant envoyé ; relance : sans affirmer un nouvel e-mail)
  const [success, setSuccess] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(kept?.stopped ?? null)
  // 422 « supérieur au remboursable » : le plafond connu ici est périmé, plus aucun envoi possible
  const [refundableChanged, setRefundableChanged] = useState(false)
  // Remboursement parti, à vérifier ou bloqué (409…) : plus aucun envoi depuis cette fenêtre
  const [stopped, setStopped] = useState(kept?.stopped !== undefined)
  // Abandon d'une demande gardée : deux étapes, case de vérification dans Stripe obligatoire
  const [abandoning, setAbandoning] = useState(false)
  const [abandonChecked, setAbandonChecked] = useState(false)
  // Verrou synchrone : isPending n'est vrai qu'au rendu suivant ; le même request_id protège aussi
  // côté API, mais un seul envoi à la fois garde les messages lisibles.
  const sending = useRef(false)

  const mutation = useMutation({
    mutationFn: ({ request }: { request: RefundRequest; retrying: boolean }) =>
      adminRefund(bookingId, refundBody(request)),
    onSuccess: (_res, { request, retrying }) => {
      forgetRefundRequest(bookingId)
      setSuccess(refundSuccessMessage(request.cents, retrying))
      // Plafond à jour même si le rechargement de la liste échoue. Pas sur une relance : elle peut
      // rejouer une demande déjà aboutie, déjà déduite par la liste relue après l'envoi précédent.
      if (!retrying) {
        queryClient.setQueryData<PaginatedBookings>(queryKey, (old) => applyRefundToList(old, bookingId, request.cents))
      }
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (err, { request, retrying }) => {
      const failure = refundFailure(err, retrying)
      setError(failure.message)
      if (failure.keepRequest) {
        keepRefundRequest(bookingId, requestToKeep(request, failure))
        setLocked(request)
      } else forgetRefundRequest(bookingId)
      if (failure.kind === "refundableChanged") setRefundableChanged(true)
      else if (failure.kind === "stopped" || (failure.keepRequest && failure.kind !== "uncertain")) setStopped(true)
      // Toute erreur : la course a pu changer (remboursée ailleurs, débit en cours…), liste relue.
      queryClient.invalidateQueries({ queryKey })
    },
    onSettled: () => {
      sending.current = false
    },
  })

  // Abandon confirmé : la demande gardée est oubliée, le formulaire repart sur une nouvelle demande.
  const abandonRequest = () => {
    forgetRefundRequest(bookingId)
    setRequestId(crypto.randomUUID())
    setLocked(null)
    setStopped(false)
    setError(null)
    setAbandoning(false)
    setAbandonChecked(false)
    setAmountInput(refundInputValue(maxCents))
    setReason("")
  }

  const abandonBlock = locked && !mutation.isPending && (
    abandoning ? (
      <div className="space-y-3 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0"
            checked={abandonChecked}
            onChange={(e) => setAbandonChecked(e.target.checked)}
          />
          <span>{REFUND_ABANDON_CONFIRM_LABEL}</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="flex-1" onClick={() => setAbandoning(false)}>
            Garder la demande
          </Button>
          <Button type="button" variant="outline" className="flex-1" disabled={!abandonChecked} onClick={abandonRequest}>
            Confirmer l&apos;abandon
          </Button>
        </div>
      </div>
    ) : (
      <Button
        type="button"
        variant="ghost"
        className="w-full text-muted-foreground"
        onClick={() => {
          setAbandonChecked(false)
          setAbandoning(true)
        }}
      >
        Abandonner cette demande
      </Button>
    )
  )

  // Montant saisi tel qu'il sera envoyé (null si la saisie est invalide ou dépasse le plafond)
  const parsedCents = parseRefundCents(amountInput)
  const typedCents = locked ? locked.cents : parsedCents !== null && parsedCents <= maxCents ? parsedCents : null

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (sending.current) return
    let request = locked
    if (!request) {
      const formError = refundFormError(amountInput, reason, maxCents)
      const cents = parseRefundCents(amountInput)
      if (formError || cents === null) {
        setError(formError ?? "Montant invalide.")
        return
      }
      request = { requestId, cents, reason: reason.trim() }
    }
    setError(null)
    sending.current = true
    mutation.mutate({ request, retrying: locked !== null })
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
            {success
              ? "Remboursement initié"
              : refundableChanged
                ? "Remboursement non effectué"
                : stopped
                  ? "Remboursement à vérifier"
                  : locked
                    ? "Relancer la même demande"
                    : "Rembourser ce paiement"}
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
              <p>{success}</p>
            </div>
            <Button className="w-full" autoFocus onClick={onClose}>
              Fermer
            </Button>
          </div>
        ) : refundableChanged || stopped ? (
          /* ── Montant remboursable changé (422), remboursement parti ou bloqué (409…) : ni formulaire ni
               bouton d'envoi, rien ne pousse à refaire un remboursement ── */
          <div className="space-y-4 p-5">
            <p
              role="alert"
              className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              {error}
            </p>
            {locked && (
              <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
                Demande : <strong>{formatCents(locked.cents)}</strong>, motif « {locked.reason} ».
              </p>
            )}
            {/* Le bouton cliqué a disparu avec le formulaire : focus ici, sinon il tombe sur <body> */}
            <Button className="w-full" autoFocus onClick={onClose}>
              Fermer
            </Button>
            {abandonBlock}
          </div>
        ) : (
          /* ── Formulaire ── */
          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            {notice && !locked && (
              <p role="status" className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
                {notice}
              </p>
            )}
            {locked && (
              <p role="status" className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
                Une demande de remboursement de <strong>{formatCents(locked.cents)}</strong> est restée sans
                réponse sûre. Elle ne peut être relancée qu&apos;à l&apos;identique (même montant, même motif) :
                la même demande ne rembourse jamais deux fois.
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
                readOnly={locked !== null}
                className="font-mono read-only:opacity-70"
                aria-describedby={error ? "refund-max refund-error" : "refund-max"}
                aria-invalid={!!error}
              />
              <p id="refund-max" className="text-xs text-muted-foreground">
                {locked ? "Montant figé de la demande" : `Maximum : ${formatCents(maxCents)}`}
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
                readOnly={locked !== null}
                className="read-only:opacity-70"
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
                {locked ? "Fermer" : "Annuler"}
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
                {locked ? "Relancer la même demande" : "Confirmer le remboursement"}
              </Button>
            </div>
            {abandonBlock}
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
