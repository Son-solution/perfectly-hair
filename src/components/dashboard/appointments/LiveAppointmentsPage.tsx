import { PageHeader } from "@/components/dashboard/ui";
import { addDays } from "@/features/appointments/dates";
import { listAppointmentsLive } from "@/features/appointments/repository";
import { getAuthContext } from "@/features/auth/session";
import { requestNow, salonToday } from "@/features/staff/time";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { AppointmentsLive, type View } from "./AppointmentsLive";
import { BookingSettingsCard } from "./BookingSettingsCard";

type SP = Promise<Record<string, string | string[] | undefined>>;

/**
 * Real appointments (Supabase Auth). Shared by "Termine" and "Terminanfragen" (the request inbox):
 * one data source, one interface. ?datum=YYYY-MM-DD selects the day/week/month.
 */
export async function LiveAppointmentsPage({ searchParams, header, initialView }: {
  searchParams: SP; header: { eyebrow: string; title: string; description: string }; initialView?: View;
}) {
  const ctx = await getAuthContext();
  const perms = ctx.enabled && ctx.access ? ctx.access.permissions : [];
  const today = salonToday();
  const sp = await searchParams;
  const raw = Array.isArray(sp.datum) ? sp.datum[0] : sp.datum;
  const anchor = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : today;
  const canSettings = perms.includes("settings.manage");
  const [data, settings] = await Promise.all([
    listAppointmentsLive(addDays(`${anchor.slice(0, 7)}-01`, -7), addDays(`${anchor.slice(0, 7)}-01`, 45)),
    canSettings
      ? createSupabaseServerClient().then((sb) => sb.from("booking_settings").select("privacy_notice_version, staff_may_decide_own, staff_may_cancel_own").limit(1).maybeSingle())
      : Promise.resolve({ data: null }),
  ]);
  return (
    <>
      <PageHeader {...header} />
      <AppointmentsLive {...data} today={today} anchor={anchor} canCustomers={perms.includes("customers.view")} now={requestNow()} initialView={initialView} />
      {canSettings && settings.data && (
        <BookingSettingsCard
          privacyVersion={(settings.data.privacy_notice_version as string | null) ?? null}
          staffMayDecide={settings.data.staff_may_decide_own === true}
          staffMayCancel={settings.data.staff_may_cancel_own === true}
        />
      )}
    </>
  );
}
