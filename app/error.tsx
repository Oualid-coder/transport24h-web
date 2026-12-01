"use client" // Les frontières d'erreur sont des composants client

import Link from "next/link"
import { AlertCircle } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"

// Erreur de rendu d'une page (réponse inattendue de l'API, bogue d'un composant) : message en
// français et navigation, à la place de l'écran « Application error » de Next. Aucun script inline :
// conforme à la CSP à nonce. « Réessayer » ne fait que redessiner la page : aucun paiement n'est relancé.
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-md text-center" role="alert">
        <div className="mx-auto mb-6 flex size-16 items-center justify-center rounded-full bg-destructive/10">
          <AlertCircle className="size-8 text-destructive" />
        </div>
        <h1 className="text-2xl font-bold">Une erreur est survenue</h1>
        <p className="mt-2 text-muted-foreground">
          Cette page n&apos;a pas pu s&apos;afficher. Réessayer ne relance aucun paiement : si vous
          étiez en train de payer, vérifiez l&apos;état de votre réservation dans votre espace client.
        </p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-center">
          <Button type="button" onClick={() => retry()}>
            Réessayer
          </Button>
          <Link href="/" className={buttonVariants({ variant: "outline" })}>
            Accueil
          </Link>
          {/* /session renvoie vers l'espace du rôle (client, chauffeur, admin) ou vers la connexion */}
          <Link href="/session" prefetch={false} className={buttonVariants({ variant: "outline" })}>
            Mon espace / Se connecter
          </Link>
          <Link href="/contact" className={buttonVariants({ variant: "outline" })}>
            Nous contacter
          </Link>
        </div>
      </div>
    </div>
  )
}
