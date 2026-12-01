import { ChevronRight } from "lucide-react"

// Ligne d'un tableau admin affichée en carte sous 1024 px (voir useCardLayout) : l'essentiel en haut
// de la carte, le reste dans ce bloc repliable (<details> natif : clavier et lecteur d'écran gérés).
export function CardDetails({ children, summary = "Détails" }: { children: React.ReactNode; summary?: string }) {
  return (
    <details className="group rounded-md border border-border/60">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 px-3 text-sm text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90" />
        {summary}
      </summary>
      <dl className="space-y-2 px-3 pb-3 text-sm">{children}</dl>
    </details>
  )
}

export function CardField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  )
}
