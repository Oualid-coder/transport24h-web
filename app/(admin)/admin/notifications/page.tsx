import { PushSettings } from "@/components/admin/PushSettings"

// Administration : notifications push sur cet appareil (téléphone, ordinateur).
export default function AdminNotificationsPage() {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-3xl font-bold">Notifications</h1>
        <p className="text-sm text-muted-foreground">
          Recevez une alerte sur ce téléphone ou cet ordinateur dès qu&apos;un événement demande votre attention.
        </p>
      </div>
      <PushSettings />
    </div>
  )
}
