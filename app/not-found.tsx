import Link from "next/link"
import { buttonVariants } from "@/components/ui/button"

// Page 404 (lien mort, faute de frappe, notFound()) : rendue dans le layout racine, donc avec la
// CSP à nonce de toutes les pages ; aucun script propre.
export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-md text-center">
        <p className="text-sm font-semibold text-primary">Erreur 404</p>
        <h1 className="mt-2 text-2xl font-bold">Page introuvable</h1>
        <p className="mt-2 text-muted-foreground">
          Cette page n&apos;existe pas ou n&apos;existe plus. Vérifiez l&apos;adresse, ou repartez
          de l&apos;une des pages ci-dessous.
        </p>
        <nav aria-label="Navigation" className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-center">
          <Link href="/" className={buttonVariants()}>
            Accueil
          </Link>
          <Link href="/#devis" className={buttonVariants({ variant: "outline" })}>
            Faire un devis
          </Link>
          {/* /session renvoie vers l'espace du rôle (client, chauffeur, admin) ou vers la connexion */}
          <Link href="/session" prefetch={false} className={buttonVariants({ variant: "outline" })}>
            Mon espace / Se connecter
          </Link>
          <Link href="/contact" className={buttonVariants({ variant: "outline" })}>
            Nous contacter
          </Link>
        </nav>
      </div>
    </main>
  )
}
