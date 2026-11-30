"use client" // Les frontières d'erreur sont des composants client

import "./globals.css"

// Erreur dans le layout racine : ce fichier remplace tout le document (html et body compris).
// Liens <a> (navigation complète : le routeur peut être hors d'usage), aucun script inline ni
// style injecté : conforme à la CSP à nonce (Next pose le nonce sur ses propres scripts).
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="fr">
      <body className="min-h-screen bg-background text-foreground antialiased">
        <title>Une erreur est survenue — Transport24h</title>
        <main className="flex min-h-screen items-center justify-center px-4 py-12">
          <div className="w-full max-w-md text-center" role="alert">
            <h1 className="text-2xl font-bold">Une erreur est survenue</h1>
            <p className="mt-2 text-muted-foreground">
              Le site n&apos;a pas pu s&apos;afficher. Réessayer ne relance aucun paiement : si vous
              étiez en train de payer, vérifiez l&apos;état de votre réservation dans votre espace client.
            </p>
            <div className="mt-8 flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={() => retry()}
                className="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
              >
                Réessayer
              </button>
              {/* eslint-disable @next/next/no-html-link-for-pages -- navigation complète voulue */}
              <a href="/" className="text-sm text-primary underline underline-offset-4">
                Accueil
              </a>
              <a href="/session" className="text-sm text-primary underline underline-offset-4">
                Mon espace / Se connecter
              </a>
              <a href="/contact" className="text-sm text-primary underline underline-offset-4">
                Nous contacter
              </a>
              {/* eslint-enable @next/next/no-html-link-for-pages */}
            </div>
          </div>
        </main>
      </body>
    </html>
  )
}
