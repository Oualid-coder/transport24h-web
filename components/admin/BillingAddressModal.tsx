"use client"

import { useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { updateBillingAddress } from "@/lib/api"
import {
  BILLING_CLEAR_NOTICE,
  BILLING_DOCUMENTS_NOTICE,
  adminBillingAddressError,
  billingAddressBody,
  billingAddressFailure,
  updatedBooking,
} from "@/lib/admin-billing-address"
import { BILLING_ADDRESS_INPUT_MAX } from "@/lib/booking-draft"
import type { PaginatedBookings } from "@/lib/types"

interface BillingAddressModalProps {
  open: boolean
  bookingId: string
  current: string | undefined
  queryKey: unknown[]
  onClose: () => void
}

// Rendu seulement à l'ouverture : état initialisé depuis l'adresse courante à chaque ouverture.
function BillingAddressForm({ bookingId, current, queryKey, onClose }: Omit<BillingAddressModalProps, "open">) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(current ?? "")
  const [confirmClear, setConfirmClear] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Verrou synchrone contre le double envoi (isPending n'est vrai qu'au rendu suivant)
  const sending = useRef(false)

  const mutation = useMutation({
    mutationFn: (address: string | null) => updateBillingAddress(bookingId, billingAddressBody(address)),
    onSuccess: (res) => {
      const updated = updatedBooking(res)
      if (updated) {
        queryClient.setQueryData<PaginatedBookings>(queryKey, (old) =>
          old ? { ...old, bookings: old.bookings.map((b) => (b.id === updated.id ? updated : b)) } : old,
        )
      }
      queryClient.invalidateQueries({ queryKey })
      onClose()
    },
    onError: (err) => {
      setError(billingAddressFailure(err))
      queryClient.invalidateQueries({ queryKey })
    },
    onSettled: () => {
      sending.current = false
    },
  })

  const send = (address: string | null) => {
    if (sending.current) return
    sending.current = true
    setError(null)
    mutation.mutate(address)
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const problem = adminBillingAddressError(value)
    if (problem) {
      setError(problem)
      return
    }
    send(value)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 p-5">
      <p role="note" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
        {BILLING_DOCUMENTS_NOTICE}
      </p>

      <div className="space-y-1.5">
        <label htmlFor="admin-billing-address" className="text-sm font-medium">
          Adresse de facturation
        </label>
        <Input
          id="admin-billing-address"
          value={value}
          maxLength={BILLING_ADDRESS_INPUT_MAX}
          autoComplete="off"
          onChange={(e) => {
            setValue(e.target.value)
            setConfirmClear(false)
          }}
          placeholder="Ex : Dupont SARL, 12 rue de la Paix, 75002 Paris"
          aria-invalid={!!error}
          aria-describedby={error ? "admin-billing-help admin-billing-error" : "admin-billing-help"}
          className="text-base lg:text-sm"
        />
        <p id="admin-billing-help" className="text-xs text-muted-foreground">
          Une seule ligne, 5 à 150 caractères, alphabet latin.
        </p>
      </div>

      {error && (
        <p id="admin-billing-error" role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {confirmClear ? (
        <div className="space-y-3 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
          <p>{BILLING_CLEAR_NOTICE}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setConfirmClear(false)} disabled={mutation.isPending}>
              Garder l&apos;adresse
            </Button>
            <Button type="button" variant="destructive" className="flex-1" onClick={() => send(null)} disabled={mutation.isPending}>
              {mutation.isPending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              Confirmer l&apos;effacement
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="flex-1" onClick={onClose} disabled={mutation.isPending}>
            Annuler
          </Button>
          {current && (
            <Button
              type="button"
              variant="outline"
              className="flex-1 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
              onClick={() => {
                setError(null)
                setConfirmClear(true)
              }}
              disabled={mutation.isPending}
            >
              Effacer l&apos;adresse
            </Button>
          )}
          <Button type="submit" className="flex-1" disabled={mutation.isPending}>
            {mutation.isPending && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
            Enregistrer
          </Button>
        </div>
      )}
    </form>
  )
}

export function BillingAddressModal({ open, bookingId, current, queryKey, onClose }: BillingAddressModalProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose()
      }}
    >
      <DialogContent showCloseButton={false} className="max-w-md gap-0 overflow-hidden p-0 bg-background">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <DialogTitle className="font-semibold">Adresse de facturation</DialogTitle>
          <DialogClose
            render={
              <button
                className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-lg:-m-2.5 max-lg:p-3.5"
                aria-label="Fermer"
              />
            }
          >
            <X className="size-4" />
          </DialogClose>
        </div>
        {open && <BillingAddressForm bookingId={bookingId} current={current} queryKey={queryKey} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}
