import type { Metadata } from "next"
import { AdminSidebar } from "@/components/admin-sidebar"

// App installable sur l'écran d'accueil (notifications push, iOS 16.4+) : manifeste propre à l'admin.
// L'icône apple-touch-icon vient de app/apple-icon.png.
export const metadata: Metadata = {
  manifest: "/admin.webmanifest",
  appleWebApp: { capable: true, title: "T24h Admin", statusBarStyle: "default" },
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-screen max-lg:flex-col">
      <AdminSidebar>{children}</AdminSidebar>
    </div>
  )
}
