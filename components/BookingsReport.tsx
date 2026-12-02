"use client"

// Relevé des courses d'une entreprise, partagé par la page admin d'une entreprise (vue « admin ») et
// l'espace entreprise (vue « company »). Les colonnes et totaux viennent de reportColumns /
// reportCategoryRows : le rendu company ne contient aucune colonne réservée à l'admin.
import { Fragment, useMemo, useState } from "react"
import Image from "next/image"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, Camera, ChevronDown, ChevronRight, FileSpreadsheet, FileText, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { downloadBookingsReport, getBookingsReport, getReportPhotos } from "@/lib/api"
import { saveBlob } from "@/lib/download"
import {
  NOT_RECORDED,
  REFERENCE_PRICE_NOTE,
  REPORT_CATEGORIES,
  REPORT_CONTENT_NOTE,
  REPORT_ROUNDING_NOTE,
  cancelNoticeLabel,
  completedLabel,
  creatorName,
  driverName,
  exportErrorMessage,
  formatCivilDate,
  formatEuro,
  formatKm,
  formatM3,
  formatParis,
  historyTypeLabel,
  photosApiPath,
  photosErrorMessage,
  recentMonths,
  reportColumns,
  reportErrorMessage,
  reportCategoryRows,
  retryUnlessClientError,
  sanitizeReport,
  statusLabel,
  validatePeriod,
  type ReportColumnKey,
  type ReportFilters,
  type ReportTarget,
} from "@/lib/bookings-report"
import type { ReportBooking, ReportView } from "@/lib/types"
import { CardField } from "@/components/admin/MobileCard"
import { useCardLayout } from "@/lib/card-layout"

// Carte (sous 1024 px) : colonnes affichées en haut avec la course, la date et le statut ; les autres
// colonnes passent dans le détail repliable avec l'historique, les photos et le commentaire.
const CARD_TOP_COLUMNS: ReportColumnKey[] = ["created", "reference_price"]
const CARD_HEADER_COLUMNS: ReportColumnKey[] = ["reference", "scheduled", "status"]

const SELECT_CLASS =
  "h-8 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 max-lg:h-11"

function Cell({ column, booking, view }: { column: ReportColumnKey; booking: ReportBooking; view: ReportView }) {
  const b = booking
  switch (column) {
    case "reference":
      return <span className="whitespace-nowrap font-medium">{b.reference}</span>
    case "scheduled":
      return <span className="whitespace-nowrap">{formatParis(b.scheduled_at)}</span>
    case "addresses":
      return (
        <div className="min-w-48 space-y-0.5">
          <p><span className="text-muted-foreground">De : </span>{b.pickup_address}</p>
          <p><span className="text-muted-foreground">À : </span>{b.delivery_address}</p>
        </div>
      )
    case "status":
      return <span className="whitespace-nowrap">{statusLabel(b.status)}</span>
    case "completed": {
      const label = completedLabel(b)
      return (
        <span className={label === NOT_RECORDED ? "italic text-muted-foreground" : "whitespace-nowrap"}>
          {label}
        </span>
      )
    }
    case "cancellation": {
      if (!b.cancelled_at) return <span className="text-muted-foreground">—</span>
      const notice = cancelNoticeLabel(b.cancel_notice_minutes)
      return (
        <div>
          <p className="whitespace-nowrap">{formatParis(b.cancelled_at)}</p>
          {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
        </div>
      )
    }
    case "created":
      return (
        <div>
          <p>{creatorName(b.created_by)}</p>
          <p className="whitespace-nowrap text-xs text-muted-foreground">le {formatParis(b.created_at)}</p>
        </div>
      )
    case "driver":
      return <span>{driverName(view, b.driver)}</span>
    case "load":
      return (
        <div className="whitespace-nowrap">
          <p>{formatKm(b.distance_km)} · {formatM3(b.volume_m3)}</p>
          <p className="text-xs text-muted-foreground">
            {b.truck_type ? `Camion ${b.truck_type}` : "Camion —"} · {b.helpers_count} manutentionnaire
            {b.helpers_count > 1 ? "s" : ""}
          </p>
        </div>
      )
    case "reference_price":
      return b.reference_price ? (
        <div className="whitespace-nowrap">
          <p>{formatEuro(b.reference_price.ht)} HT</p>
          <p className="text-xs text-muted-foreground">{formatEuro(b.reference_price.ttc)} TTC · indicatif</p>
        </div>
      ) : (
        <span className="text-muted-foreground">—</span>
      )
  }
}

function PhotoThumbs({ urls, label }: { urls: string[]; label: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      {urls.length === 0 ? (
        <p className="text-xs italic text-muted-foreground">Aucune photo.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {urls.map((url, i) => (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="block">
              <Image
                src={url}
                alt={`Photo ${label.toLowerCase()} n°${i + 1} — ouvrir en grand`}
                width={64}
                height={64}
                className="h-16 w-16 rounded-md border border-border/50 object-cover hover:opacity-80"
                unoptimized
              />
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

// Vue admin : photos chargées à la demande (URLs signées qui expirent : jamais gardées en cache)
function ReportPhotos({ path, reference }: { path: string; reference: string }) {
  const [shown, setShown] = useState(false)
  const { data, isFetching, error } = useQuery({
    queryKey: ["report-photos", path],
    queryFn: () => getReportPhotos(path),
    enabled: shown,
    staleTime: 0,
    gcTime: 0,
    retry: retryUnlessClientError,
  })
  if (!shown) {
    return (
      <Button variant="outline" size="sm" className="mt-1" onClick={() => setShown(true)}>
        <Camera />
        Voir les photos<span className="sr-only"> de {reference}</span>
      </Button>
    )
  }
  if (isFetching && !data) return <Loader2 className="mt-1 size-4 animate-spin text-muted-foreground" aria-label="Chargement des photos" />
  if (error) return <p role="alert" className="mt-1 text-xs text-destructive">{photosErrorMessage(error)}</p>
  if (!data) return null
  return (
    <div className="mt-2 space-y-2">
      <PhotoThumbs urls={data.before} label="Avant" />
      <PhotoThumbs urls={data.after} label="Après" />
    </div>
  )
}

function Detail({ booking, view }: { booking: ReportBooking; view: ReportView }) {
  const b = booking
  const photosPath = photosApiPath(view, b.photos)
  return (
    <div className="grid gap-4 text-sm sm:grid-cols-3">
      <div>
        <p className="mb-1 font-medium">Historique</p>
        {!b.history_recorded ? (
          <p className="italic text-muted-foreground">Historique {NOT_RECORDED}</p>
        ) : b.history.length === 0 ? (
          <p className="text-muted-foreground">Aucune modification.</p>
        ) : (
          <ul className="space-y-1">
            {b.history.map((h, i) => (
              <li key={i}>
                <span className="whitespace-nowrap text-muted-foreground">{formatParis(h.at)}</span>{" "}
                {h.detail || historyTypeLabel(h.type)}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="mb-1 font-medium">Photos</p>
        <p>Avant : {b.photos.before ? "oui" : "non"} · Après : {b.photos.after ? "oui" : "non"}</p>
        {photosPath && <ReportPhotos path={photosPath} reference={b.reference} />}
      </div>
      <div className="min-w-0">
        <p className="mb-1 font-medium">Commentaire</p>
        <p className="break-words whitespace-pre-line text-muted-foreground">{b.client_comment || "Aucun commentaire."}</p>
      </div>
    </div>
  )
}

// Totaux par catégorie : une ligne par catégorie, aucune ligne ne cumule deux catégories.
function TotalsByCategory({ view, report }: { view: ReportView; report: NonNullable<ReturnType<typeof sanitizeReport>> }) {
  const rows = reportCategoryRows(view, report.totals)
  const admin = view === "admin"
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="mb-2 text-sm font-medium">Totaux par catégorie</p>
      {rows === null ? (
        <p className="text-sm text-muted-foreground">Totaux par catégorie indisponibles : service pas encore à jour.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th scope="col" className="py-1 pr-3 font-medium">Catégorie</th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">Courses</th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">Distance</th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">Volume</th>
                {admin && (
                  <>
                    <th scope="col" className="py-1 pr-3 text-right font-medium">HT réf.</th>
                    <th scope="col" className="py-1 pr-3 text-right font-medium">TVA réf.</th>
                    <th scope="col" className="py-1 text-right font-medium">TTC réf.</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-border/50 align-top">
                  <th scope="row" className="py-1 pr-3 text-left font-medium">
                    {r.label}
                    {r.detail && <span className="block text-xs font-normal text-muted-foreground">{r.detail}</span>}
                  </th>
                  <td className="py-1 pr-3 text-right whitespace-nowrap">{r.count}</td>
                  <td className="py-1 pr-3 text-right whitespace-nowrap">{r.distance}</td>
                  <td className="py-1 pr-3 text-right whitespace-nowrap">{r.volume}</td>
                  {admin && (
                    <>
                      <td className="py-1 pr-3 text-right whitespace-nowrap">{r.ht ?? "—"}</td>
                      <td className="py-1 pr-3 text-right whitespace-nowrap">{r.tva ?? "—"}</td>
                      <td className="py-1 text-right whitespace-nowrap">{r.ttc ?? "—"}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
        <li>{REPORT_CONTENT_NOTE}</li>
        {REPORT_CATEGORIES.map((c) => (
          <li key={c.key}>
            <span className="font-medium">{c.label}</span> : {c.definition}
          </li>
        ))}
        {admin && <li>{REPORT_ROUNDING_NOTE}</li>}
      </ul>
      {admin && <p className="mt-1 text-xs text-amber-600 dark:text-amber-500">{REFERENCE_PRICE_NOTE}.</p>}
    </div>
  )
}

export function BookingsReport({ target, title }: { target: ReportTarget; title: string }) {
  const view = target.view
  const months = useMemo(() => recentMonths(), [])
  const [mode, setMode] = useState<"month" | "custom">("month")
  const [month, setMonth] = useState(months[0].value)
  const [customFrom, setCustomFrom] = useState(months[0].from)
  const [customTo, setCustomTo] = useState(months[0].to)
  const [customError, setCustomError] = useState<string | null>(null)
  const [period, setPeriod] = useState({ from: months[0].from, to: months[0].to })
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  const filters: ReportFilters = { from: period.from, to: period.to }
  const companyKey = target.view === "admin" ? target.companyId : "me"

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ["bookings-report", view, companyKey, filters.from, filters.to],
    queryFn: () => getBookingsReport(target, filters),
    retry: retryUnlessClientError,
  })
  const report = data ? sanitizeReport(data, view) : null
  const columns = reportColumns(view)
  const cards = useCardLayout()

  const selectMonth = (value: string) => {
    setMonth(value)
    const m = months.find((o) => o.value === value)
    if (m) setPeriod({ from: m.from, to: m.to })
  }

  const applyCustom = () => {
    const err = validatePeriod(customFrom, customTo)
    setCustomError(err)
    if (!err) setPeriod({ from: customFrom, to: customTo })
  }

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const handleExport = async (format: "xlsx" | "pdf") => {
    if (exporting) return
    setExporting(format)
    setExportError(null)
    try {
      const { blob, filename } = await downloadBookingsReport(target, filters, format)
      saveBlob(blob, filename)
    } catch (err) {
      setExportError(exportErrorMessage(err, view))
    } finally {
      setExporting(null)
    }
  }

  const idPrefix = `report-${view}`

  return (
    // contain inline-size : le tableau large ne fait pas grandir la page (défilement dans son cadre),
    // même dans un parent flex sans min-w-0 (mise en page admin).
    <section className="min-w-0 space-y-4 [contain:inline-size]" aria-labelledby={`${idPrefix}-title`}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id={`${idPrefix}-title`} className="text-xl font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">
            Du {formatCivilDate(filters.from)} au {formatCivilDate(filters.to)} · heures de Paris
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={exporting !== null} aria-busy={exporting === "xlsx"} onClick={() => handleExport("xlsx")}>
            {exporting === "xlsx" ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}
            Exporter Excel
          </Button>
          <Button variant="outline" size="sm" disabled={exporting !== null} aria-busy={exporting === "pdf"} onClick={() => handleExport("pdf")}>
            {exporting === "pdf" ? <Loader2 className="animate-spin" /> : <FileText />}
            Exporter PDF
          </Button>
        </div>
      </div>

      {/* Filtres */}
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-mode`} className="text-xs text-muted-foreground">Période</label>
          <select
            id={`${idPrefix}-mode`}
            className={SELECT_CLASS}
            value={mode}
            onChange={(e) => {
              const next = e.target.value === "custom" ? "custom" : "month"
              setMode(next)
              setCustomError(null)
              if (next === "month") selectMonth(month)
            }}
          >
            <option value="month">Mois</option>
            <option value="custom">Dates</option>
          </select>
        </div>
        {mode === "month" ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${idPrefix}-month`} className="text-xs text-muted-foreground">Mois</label>
            <select id={`${idPrefix}-month`} className={SELECT_CLASS} value={month} onChange={(e) => selectMonth(e.target.value)}>
              {months.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idPrefix}-from`} className="text-xs text-muted-foreground">Du</label>
              <Input id={`${idPrefix}-from`} type="date" className="w-auto" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idPrefix}-to`} className="text-xs text-muted-foreground">Au</label>
              <Input id={`${idPrefix}-to`} type="date" className="w-auto" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </div>
            <Button size="sm" onClick={applyCustom}>Appliquer</Button>
          </>
        )}
        {isFetching && !isLoading && <Loader2 className="mb-2 size-4 animate-spin text-muted-foreground" aria-label="Mise à jour" />}
      </div>

      {customError && <p role="alert" className="text-sm text-destructive">{customError}</p>}
      {exportError && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          {exportError}
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">Relevé indisponible</p>
            <p>{reportErrorMessage(error, view)}</p>
          </div>
        </div>
      ) : report ? (
        <>
          {report.bookings.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
              Aucune course sur cette période.
            </div>
          ) : cards ? (
            <ul className="space-y-3">
              {report.bookings.map((b) => {
                const open = expanded.has(b.id)
                return (
                  <li key={b.id} className="space-y-3 rounded-lg border border-border p-4 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p><Cell column="reference" booking={b} view={view} /></p>
                        <p className="text-xs text-muted-foreground"><Cell column="scheduled" booking={b} view={view} /></p>
                      </div>
                      <span className="rounded-md bg-muted px-2 py-0.5 text-xs">
                        <Cell column="status" booking={b} view={view} />
                      </span>
                    </div>
                    <dl className="grid gap-2 sm:grid-cols-2">
                      {columns.filter((c) => CARD_TOP_COLUMNS.includes(c.key)).map((c) => (
                        <CardField key={c.key} label={c.label}>
                          <Cell column={c.key} booking={b} view={view} />
                        </CardField>
                      ))}
                    </dl>
                    <button
                      type="button"
                      onClick={() => toggle(b.id)}
                      aria-expanded={open}
                      aria-controls={`${idPrefix}-detail-${b.id}`}
                      className="flex min-h-11 items-center gap-1.5 text-muted-foreground hover:text-foreground"
                    >
                      {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                      {open ? "Masquer le détail" : "Voir le détail"}
                      <span className="sr-only"> de {b.reference}</span>
                    </button>
                    {open && (
                      <div id={`${idPrefix}-detail-${b.id}`} className="space-y-4 border-t border-border/50 pt-3">
                        <dl className="grid gap-2 sm:grid-cols-2">
                          {columns
                            .filter((c) => !CARD_HEADER_COLUMNS.includes(c.key) && !CARD_TOP_COLUMNS.includes(c.key))
                            .map((c) => (
                              <CardField key={c.key} label={c.label}>
                                <Cell column={c.key} booking={b} view={view} />
                              </CardField>
                            ))}
                        </dl>
                        <Detail booking={b} view={view} />
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-accent/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="w-8 px-2 py-2.5"><span className="sr-only">Détail</span></th>
                    {columns.map((c) => (
                      <th key={c.key} className="px-2 py-2.5 font-medium">{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.bookings.map((b) => {
                    const open = expanded.has(b.id)
                    return (
                      <Fragment key={b.id}>
                        <tr className="border-b border-border/50 align-top">
                          <td className="px-2 py-2.5">
                            <button
                              type="button"
                              onClick={() => toggle(b.id)}
                              aria-expanded={open}
                              aria-controls={`${idPrefix}-detail-${b.id}`}
                              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground max-lg:p-3.5"
                              title={open ? "Masquer le détail" : "Voir le détail"}
                            >
                              {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                              <span className="sr-only">{open ? "Masquer le détail" : "Voir le détail"} de {b.reference}</span>
                            </button>
                          </td>
                          {columns.map((c) => (
                            <td key={c.key} className="px-2 py-2.5">
                              <Cell column={c.key} booking={b} view={view} />
                            </td>
                          ))}
                        </tr>
                        {open && (
                          <tr id={`${idPrefix}-detail-${b.id}`} className="border-b border-border/50 bg-accent/20">
                            <td />
                            <td colSpan={columns.length} className="px-2 py-3">
                              <Detail booking={b} view={view} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Totaux */}
          <TotalsByCategory view={view} report={report} />
          <p className="text-xs text-muted-foreground">
            {report.company.name} · généré le {formatParis(report.generated_at)}
          </p>
        </>
      ) : null}
    </section>
  )
}
