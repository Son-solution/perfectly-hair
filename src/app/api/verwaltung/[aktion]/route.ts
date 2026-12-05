import { z } from "zod";
import { json } from "@/features/auth/http";
import { actionRoute, defineAction } from "@/features/admin/action-route";
import { getAccountHistory } from "@/features/admin/repository";

/**
 * Salon settings, locations, opening hours, booking rules, type catalogues, retention and
 * privacy-notice versions, user roles and individual permissions (Step 11).
 * Every write runs with the acting user's session: RLS + MFA + guard triggers + audit log.
 */
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bitte ein gültiges Datum angeben.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Bitte Uhrzeiten im Format HH:MM angeben.");
const opt = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const audience = z.enum(["herren", "damen", "kinder"]);
const interval = z.object({ opens: time, closes: time }).refine((i) => i.closes > i.opens, "Die Schließzeit muss nach der Öffnungszeit liegen.");
const noOverlap = (list: { opens: string; closes: string }[]) =>
  [...list].sort((a, b) => a.opens.localeCompare(b.opens)).every((x, i, arr) => i === 0 || arr[i - 1].closes <= x.opens);
const SETTINGS = { permissions: ["settings.manage" as const], mfa: true };
const reason = z.string().trim().min(5, "Bitte eine Begründung (mind. 5 Zeichen) angeben.").max(300);
const months = (max: number) => z.number().int().min(1).max(max).nullable();

export const POST = actionRoute({
  bucket: "verwaltung_actor",
  actions: {
    salon: defineAction({
      ...SETTINGS,
      schema: z.object({
        name: z.string().trim().min(2).max(120), shortName: z.string().trim().min(2).max(60), tagline: opt(160), description: opt(500),
        social: z.array(z.object({ label: z.string().trim().min(2).max(40), href: z.url().max(300).refine((u) => u.startsWith("https://"), "Links müssen mit https:// beginnen.") })).max(8),
        bookingsEnabled: z.boolean(), ownerName: opt(120), vatId: opt(40), chamber: opt(120), registrationNumber: opt(60),
      }),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.from("business_settings").update({
          name: b.name, short_name: b.shortName, tagline: b.tagline, description: b.description, social: b.social, bookings_enabled: b.bookingsEnabled,
          owner_name: b.ownerName, vat_id: b.vatId, chamber: b.chamber, registration_number: b.registrationNumber,
        }).eq("id", true).select("id");
        if (!error && !data?.length) return { response: json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }) };
        return { error, revalidate: ["content"] };
      },
    }),

    standort: defineAction({
      ...SETTINGS,
      schema: z.object({
        id: uuid.optional(), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "Kurzbezeichnung: Kleinbuchstaben, Ziffern und Bindestriche.").optional(),
        name: z.string().trim().min(2).max(120), street: opt(120), postalCode: z.string().regex(/^[A-Z0-9 -]{3,10}$/, "Bitte eine gültige Postleitzahl angeben.").nullable(),
        city: opt(80), phoneDisplay: z.string().regex(/^[+0-9 ()/-]{6,20}$/, "Bitte eine gültige Telefonnummer angeben.").nullable(),
        phoneE164: z.string().regex(/^\+[0-9]{6,15}$/, "Telefon international: z. B. +49611…").nullable(), email: z.email().max(254).nullable(),
        holidayRegion: z.string().max(10).nullable(), closedOnPublicHolidays: z.boolean().nullable(), isActive: z.boolean(),
      }),
      run: async (b, { supabase }) => {
        const row = {
          name: b.name, street: b.street, postal_code: b.postalCode, city: b.city, phone_display: b.phoneDisplay, phone_e164: b.phoneE164,
          email: b.email, holiday_region: b.holidayRegion, closed_on_public_holidays: b.closedOnPublicHolidays,
        };
        if (b.id) {
          const { data, error } = await supabase.from("locations").update({ ...row, is_active: b.isActive }).eq("id", b.id).select("id");
          if (!error && !data?.length) return { response: json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }) };
          return { error, revalidate: ["content"] };
        }
        if (!b.slug) return { response: json(400, { ok: false, message: "Bitte eine Kurzbezeichnung angeben." }) };
        const { data, error } = await supabase.from("locations").insert({ ...row, slug: b.slug }).select("id").single();
        return { error, data: { id: data?.id }, revalidate: ["content"] };
      },
    }),

    oeffnungszeiten: defineAction({
      ...SETTINGS,
      schema: z.object({
        locationId: uuid,
        days: z.array(z.object({ weekday: z.number().int().min(1).max(7), intervals: z.array(interval).max(4).refine(noOverlap, "Zeiten eines Tages dürfen sich nicht überschneiden.") })).length(7),
      }),
      run: async (b, { supabase }) => {
        const { data: old, error: e0 } = await supabase.from("opening_hours").select("weekday, opens, closes").eq("location_id", b.locationId);
        if (e0) return { error: e0 };
        const next = b.days.flatMap((d) => d.intervals.map((i) => ({ location_id: b.locationId, weekday: d.weekday, opens: i.opens, closes: i.closes })));
        const del = await supabase.from("opening_hours").delete().eq("location_id", b.locationId);
        if (del.error) return { error: del.error };
        const ins = next.length ? await supabase.from("opening_hours").insert(next) : { error: null };
        if (ins.error) {
          // restore the previous hours so the website never shows a closed salon by accident
          if (old?.length) await supabase.from("opening_hours").insert(old.map((o) => ({ ...o, location_id: b.locationId })));
          return { error: ins.error };
        }
        return { revalidate: ["content"] };
      },
    }),

    ausnahme: defineAction({
      ...SETTINGS,
      schema: z.object({
        locationId: uuid, startsOn: date, endsOn: date, kind: z.enum(["closed", "special_hours"]), label: z.string().trim().min(2).max(120), note: opt(1000),
        hours: z.array(interval).max(4).refine(noOverlap, "Zeiten dürfen sich nicht überschneiden."),
      }).refine((x) => x.endsOn >= x.startsOn, "Das Enddatum liegt vor dem Beginn.")
        .refine((x) => x.kind === "closed" || (x.startsOn === x.endsOn && x.hours.length > 0), "Sonderöffnungszeiten: ein einzelner Tag mit mindestens einer Zeit."),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.from("opening_exceptions").insert({
          location_id: b.locationId, starts_on: b.startsOn, ends_on: b.endsOn, kind: b.kind, label: b.label, note: b.note,
        }).select("id").single();
        if (error || !data) return { error };
        if (b.kind === "special_hours") {
          const h = await supabase.from("opening_exception_hours").insert(b.hours.map((i) => ({ exception_id: data.id, opens: i.opens, closes: i.closes })));
          if (h.error) { await supabase.from("opening_exceptions").delete().eq("id", data.id); return { error: h.error }; }
        }
        return { revalidate: ["content"] };
      },
    }),
    "ausnahme-loeschen": defineAction({
      ...SETTINGS, schema: z.object({ id: uuid }),
      run: async (b, { supabase }) => ({ error: (await supabase.from("opening_exceptions").delete().eq("id", b.id)).error, revalidate: ["content"] }),
    }),

    feiertag: defineAction({
      ...SETTINGS, schema: z.object({ regionCode: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/), date, name: z.string().trim().min(2).max(80) }),
      run: async (b, { supabase }) => ({ error: (await supabase.from("public_holidays").insert({ region_code: b.regionCode, date: b.date, name: b.name })).error, revalidate: ["content"] }),
    }),
    "feiertag-loeschen": defineAction({
      ...SETTINGS, schema: z.object({ regionCode: z.string().max(10), date }),
      run: async (b, { supabase }) => ({ error: (await supabase.from("public_holidays").delete().eq("region_code", b.regionCode).eq("date", b.date).eq("source", "manual")).error, revalidate: ["content"] }),
    }),

    buchung: defineAction({
      ...SETTINGS,
      schema: z.object({
        locationId: uuid, mode: z.enum(["REQUEST_ONLY", "ONLINE_ONLY", "BOTH", "DISABLED"]), approvalMode: z.enum(["auto", "manual", "hybrid"]).nullable(),
        cancellationPolicy: opt(2000), requestMinLeadDays: z.number().int().min(0).max(30), requestMaxDaysAhead: z.number().int().min(1).max(365),
        requestMinMinutesBeforeClosing: z.number().int().min(0).max(240), walkInEnabled: z.boolean(), walkInTitle: opt(120), walkInText: opt(1000), walkInBookingNotice: opt(1000),
      }),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.from("booking_settings").update({
          mode: b.mode, approval_mode: b.approvalMode, cancellation_policy: b.cancellationPolicy, request_min_lead_days: b.requestMinLeadDays,
          request_max_days_ahead: b.requestMaxDaysAhead, request_min_minutes_before_closing: b.requestMinMinutesBeforeClosing,
          walk_in_enabled: b.walkInEnabled, walk_in_title: b.walkInTitle, walk_in_text: b.walkInText, walk_in_booking_notice: b.walkInBookingNotice,
        }).eq("location_id", b.locationId).select("location_id");
        if (!error && !data?.length) return { response: json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }) };
        return { error, revalidate: ["content"] };
      },
    }),

    bereiche: defineAction({
      ...SETTINGS,
      schema: z.object({
        locationId: uuid, rules: z.array(z.object({ audience, requestsEnabled: z.boolean() })).length(3),
        walkIn: z.array(z.object({ audience, weekday: z.number().int().min(1).max(7) })).max(21),
      }),
      run: async (b, { supabase }) => {
        for (const r of b.rules) {
          const u = await supabase.from("audience_booking_rules").update({ requests_enabled: r.requestsEnabled }).eq("location_id", b.locationId).eq("audience", r.audience);
          if (u.error) return { error: u.error };
        }
        const { data: cur, error: e0 } = await supabase.from("walk_in_rules").select("audience, weekday").eq("location_id", b.locationId);
        if (e0) return { error: e0 };
        const key = (x: { audience: string; weekday: number }) => `${x.audience}:${x.weekday}`;
        const want = new Set(b.walkIn.map(key));
        const have = new Set((cur ?? []).map((x) => key(x as { audience: string; weekday: number })));
        for (const x of cur ?? []) {
          if (!want.has(key(x as { audience: string; weekday: number }))) {
            const d = await supabase.from("walk_in_rules").delete().eq("location_id", b.locationId).eq("audience", x.audience).eq("weekday", x.weekday);
            if (d.error) return { error: d.error };
          }
        }
        const add = b.walkIn.filter((x) => !have.has(key(x))).map((x) => ({ location_id: b.locationId, audience: x.audience, weekday: x.weekday }));
        const ins = add.length ? await supabase.from("walk_in_rules").insert(add) : { error: null };
        return { error: ins.error, revalidate: ["content"] };
      },
    }),

    beschaeftigungsart: defineAction({
      permissions: ["employees.manage"], mfa: true,
      schema: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/, "Schlüssel: Kleinbuchstaben, Ziffern, Unterstrich."), isNew: z.boolean(), label: z.string().trim().min(2).max(60), sortOrder: z.number().int().min(0).max(1000), isActive: z.boolean() }),
      run: async (b, { supabase }) => {
        if (b.isNew) return { error: (await supabase.from("employment_types").insert({ key: b.key, label: b.label, sort_order: b.sortOrder, is_active: b.isActive })).error };
        return { error: (await supabase.from("employment_types").update({ label: b.label, sort_order: b.sortOrder, is_active: b.isActive }).eq("key", b.key)).error };
      },
    }),
    abwesenheitsart: defineAction({
      permissions: ["leave.manage"], mfa: true,
      schema: z.object({
        key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/, "Schlüssel: Kleinbuchstaben, Ziffern, Unterstrich."), isNew: z.boolean(), label: z.string().trim().min(2).max(60),
        deductsVacation: z.boolean(), isSick: z.boolean(), requiresApproval: z.boolean(), allowsPartial: z.boolean(), sortOrder: z.number().int().min(0).max(1000),
        isActive: z.boolean(), creditsWorkingTime: z.boolean().nullable(),
      }),
      run: async (b, { supabase }) => {
        const common = { label: b.label, requires_approval: b.requiresApproval, allows_partial: b.allowsPartial, sort_order: b.sortOrder, is_active: b.isActive };
        const w = b.isNew
          ? await supabase.from("absence_types").insert({ key: b.key, ...common, deducts_vacation: b.deductsVacation, is_sick: b.isSick })
          : await supabase.from("absence_types").update(common).eq("key", b.key);
        if (w.error) return { error: w.error };
        return { error: (await supabase.from("absence_types").update({ credits_working_time: b.creditsWorkingTime }).eq("key", b.key)).error };
      },
    }),

    aufbewahrung: defineAction({
      ...SETTINGS,
      schema: z.object({
        customersMonths: months(240), attendanceYears: months(30), payrollYears: months(30), documentsYears: months(30), contentVersionsMonths: months(240),
        note: opt(1000), approve: z.boolean(),
      }),
      run: async (b, { supabase, userId }) => {
        const { data, error } = await supabase.from("retention_settings").update({
          customers_months: b.customersMonths, attendance_years: b.attendanceYears, payroll_years: b.payrollYears, documents_years: b.documentsYears,
          content_versions_months: b.contentVersionsMonths, note: b.note,
          approved_at: b.approve ? new Date().toISOString() : null, approved_by: b.approve ? userId : null,
        }).eq("id", true).select("id");
        if (!error && !data?.length) return { response: json(403, { ok: false, message: "Für diese Aktion fehlt die Berechtigung." }) };
        return { error };
      },
    }),

    "datenschutz-neu": defineAction({
      ...SETTINGS, schema: z.object({ scope: z.enum(["anfrage", "bewerbung"]), version: z.string().trim().min(1).max(40), summary: opt(500) }),
      run: async (b, { supabase }) => ({ error: (await supabase.from("privacy_notice_versions").insert({ scope: b.scope, version: b.version, summary: b.summary })).error }),
    }),
    "datenschutz-geprueft": defineAction({
      ...SETTINGS, schema: z.object({ id: uuid, confirm: z.literal(true, "Bitte die rechtliche Prüfung ausdrücklich bestätigen.") }),
      run: async (b, { supabase }) => {
        const { data, error } = await supabase.from("privacy_notice_versions").update({ legal_reviewed: true }).eq("id", b.id).is("activated_at", null).select("id");
        if (!error && !data?.length) return { response: json(409, { ok: false, message: "Diese Version kann nicht mehr geändert werden." }) };
        return { error };
      },
    }),
    "datenschutz-aktivieren": defineAction({
      ...SETTINGS, schema: z.object({ id: uuid }),
      run: async (b, { supabase }) => ({ error: (await supabase.rpc("activate_privacy_notice", { p_id: b.id })).error }),
    }),

    rolle: defineAction({
      permissions: ["roles.manage"], mfa: true, schema: z.object({ userId: uuid, role: z.enum(["super_admin", "admin", "staff"]), reason }),
      run: async (b, { supabase }) => ({ error: (await supabase.rpc("set_user_role", { p_user: b.userId, p_role: b.role, p_reason: b.reason })).error }),
    }),
    recht: defineAction({
      permissions: ["roles.manage"], mfa: true,
      schema: z.object({ userId: uuid, permission: z.string().regex(/^[a-z_]+\.[a-z_]+$/), effect: z.enum(["grant", "revoke"]).nullable(), reason }),
      run: async (b, { supabase }) => ({ error: (await supabase.rpc("set_permission_override", { p_user: b.userId, p_permission: b.permission, p_effect: b.effect, p_reason: b.reason })).error }),
    }),
    verlauf: defineAction({
      permissions: ["employees.manage"], mfa: true, schema: z.object({ userId: uuid }),
      run: async (b) => ({ data: { rows: await getAccountHistory(b.userId) } }),
    }),
  },
});

