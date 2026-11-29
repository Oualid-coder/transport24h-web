"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, ChevronRight, CheckCircle2, Loader2 } from "lucide-react"
import { getAdminBookings } from "@/lib/api"
import { canRetryLoad, loadErrorMessage } from "@/lib/list-load"
import { isToRefund } from "@/lib/admin-cancel"
import { refundCapCents } from "@/lib/refund"
import type { BookingWithClient } from "@/lib/types"
import { LoadError } from "@/components/LoadError"
import { BookingCard } from "./BookingCard"
import { CancelPaidDialog } from "./CancelPaidDialog"
import { RefundModal } from "./RefundModal"
import { focusReturnTarget, selectedTab } from "@/lib/focus-return"

const LIMIT = 20

export function BookingList({
  status,
  date,
  toRefund = false,
}: {
  status?: string
  date?: string
  // Filtre « À rembourser » (to_refund=true)
  toRefund?: boolean
}) {
  const [page, setPage] = useState(1)
  // Annulation d'une course payée : montée ici pour survivre au départ de la carte de la liste
  const [cancelTarget, setCancelTarget] = useState<BookingWithClient | null>(null)
  // Remboursement depuis une carte : monté ici, la carte remboursée quitte l'onglet « À rembourser »
  // opener : bouton « Rembourser » de la carte, qui peut avoir quitté la liste à la fermeture
  const [refundTarget, setRefundTarget] = useState<{ id: string; cents: number; opener: HTMLElement | null } | null>(null)
  const queryKey = ["admin-bookings", status ?? "all", date ?? "all", toRefund ? "to-refund" : "all", page]

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey,
    queryFn: () => getAdminBookings(status, date, page, LIMIT, toRefund),
    refetchInterval: 30_000,
  })

  // Une API antérieure ignore to_refund et renverrait toutes les courses : on ne garde que les marquées.
  const bookings = (data?.bookings ?? []).filter((b) => !toRefund || isToRefund(b))
  const totalPages = data ? Math.ceil(data.total / LIMIT) : 0

  const sorted = [...bookings].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  )

  const cancelDialog = cancelTarget && (
    <CancelPaidDialog
      key={cancelTarget.id}
      booking={cancelTarget}
      queryKey={queryKey}
      onClose={() => setCancelTarget(null)}
    />
  )

  const refundDialog = refundTarget && (
    <RefundModal
      key={refundTarget.id}
      open
      bookingId={refundTarget.id}
      maxCents={refundTarget.cents}
      queryKey={queryKey}
      finalFocus={() => focusReturnTarget(refundTarget.opener, selectedTab)}
      onClose={() => setRefundTarget(null)}
    />
  )

  // Contenu selon l'état de la liste ; les modales restent hors de ces branches (voir le return).
  let content: React.ReactNode
  if (isLoading) {
    content = (
      <div className="flex justify-center py-16">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    )
  } else if (error && sorted.length === 0) {
    content = (
      <LoadError
        title="Liste indisponible"
        message={loadErrorMessage(error, "Impossible de charger les réservations.")}
        onRetry={canRetryLoad(error) ? () => void refetch() : undefined}
        retrying={isFetching}
      />
    )
  } else if (sorted.length === 0) {
    content = (
      <div className="rounded-lg border border-dashed border-border py-16 text-center">
        <CheckCircle2 className="mx-auto mb-3 size-10 text-muted-foreground/30" />
        <p className="text-muted-foreground">
          {toRefund ? "Aucune course à rembourser." : "Aucune réservation."}
        </p>
      </div>
    )
  } else {
    content = (
      <div className="space-y-6">
        <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {sorted.map((b) => (
            <BookingCard
              key={b.id}
              booking={b}
              queryKey={queryKey}
              onCancelPaid={setCancelTarget}
              onRefund={(bk) =>
                setRefundTarget({
                  id: bk.id,
                  cents: refundCapCents(bk),
                  opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
                })
              }
            />
          ))}
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40 max-lg:p-3.5"
            >
              <ChevronLeft className="size-4" />
            </button>
            <span className="text-sm text-muted-foreground">
              Page {page} / {totalPages}
              {data && (
                <span className="ml-2 text-xs">
                  ({data.total} réservation{data.total > 1 ? "s" : ""})
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40 max-lg:p-3.5"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
        )}
      </div>
    )
  }

  // Modales à une position fixe de l'arbre, quel que soit l'état de la liste (chargement, erreur, vide,
  // liste) : rendues dans chaque branche, React les démontait au changement de branche et elles perdaient
  // leur état (incident du 29/11 : liste relue vide après le remboursement → succès perdu, formulaire
  // réaffiché au plafond d'origine, remboursement soumis à nouveau).
  return (
    <>
      {content}
      {cancelDialog}
      {refundDialog}
    </>
  )
}
