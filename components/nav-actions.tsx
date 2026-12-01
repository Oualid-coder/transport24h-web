"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { LogOut } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { logout } from "@/lib/api"
import { logoutAndClearDraft } from "@/lib/booking-draft"

interface NavActionsProps {
  isLoggedIn: boolean
  role?: string | null
}

export function NavActions({ isLoggedIn, role }: NavActionsProps) {
  const router = useRouter()

  const handleLogout = async () => {
    // Le brouillon de réservation ne reste pas dans l'onglet après la déconnexion
    await logoutAndClearDraft(logout)
    router.push("/login")
  }

  const dashboardHref =
    role === "admin" ? "/admin/dashboard" :
    role === "driver" ? "/driver/dashboard" :
    "/dashboard"

  if (isLoggedIn) {
    return (
      <div className="flex items-center gap-2">
        <Link
          href={dashboardHref}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          Mon espace
        </Link>
        <button
          onClick={handleLogout}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <LogOut className="mr-1.5 size-3.5" />
          Déconnexion
        </button>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2">
      <Link
        href="/login"
        className={buttonVariants({ variant: "ghost", size: "sm" })}
      >
        Connexion
      </Link>
      <Link href="/#devis" className={buttonVariants({ size: "sm" })}>
        Obtenir un devis
      </Link>
    </div>
  )
}
