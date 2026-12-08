import { Card, EmptyState, Stat, btn } from "@/components/dashboard/ui";
import { ITEM_DE, eur, hours, monthLabel, type MySummary } from "@/features/payroll/types";
import type { MyHistoryRow } from "@/features/payroll/repository";

/**
 * Staff: own compensation summaries that were finalized AND explicitly released. No drafts,
 * no internal notes, no other employees. Clearly not a payslip.
 */
export function MyCompensationLive({ summaries, employeeId, history = [] }: { summaries: MySummary[]; employeeId: string; history?: MyHistoryRow[] }) {
  return (
    <>
      <p role="note" className="mb-4 rounded-md border border-dashed border-dash-muted p-3 text-xs">
        <strong>Keine Lohnabrechnung.</strong> Diese Übersicht ist eine Abrechnungsvorbereitung mit vorläufigem Bruttoentgelt. Verbindlich ist ausschließlich deine
        Lohnabrechnung vom Lohnbüro bzw. der Steuerberatung (mit Steuern, Sozialversicherung und Nettobetrag).
      </p>
      {summaries.length === 0 ? <Card><EmptyState title="Noch keine freigegebene Übersicht" text="Sobald ein Monat abgeschlossen und für dich freigegeben ist, erscheint er hier." /></Card> : (
        <div className="space-y-4">
          {summaries.map((s) => (
            <Card key={s.id} title={monthLabel(s.month)} description={`${s.payType === "festgehalt" ? `Festgehalt ${eur(s.monthlySalaryCents)}/Monat` : `Stundenlohn ${eur(s.hourlyRateCents)}/Std.`}${s.version > 1 ? ` · korrigierte Version ${s.version}` : ""}`}
              action={<div className="flex gap-2">
                <a className={btn("ghost", "sm")} href={`/api/lohn/export?art=mitarbeiter&format=pdf&monat=${s.month}&mitarbeiter=${employeeId}`}>PDF</a>
                <a className={btn("ghost", "sm")} href={`/api/lohn/export?art=mitarbeiter&format=xlsx&monat=${s.month}&mitarbeiter=${employeeId}`}>Excel</a>
              </div>}>
              <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Stat label="Vorläufiges Brutto" value={eur(s.preliminaryGrossCents)} emphasis />
                <Stat label="Gearbeitet" value={hours(s.workedSec)} hint={`Soll ${hours(s.scheduledSec)}`} />
                <Stat label="Bezahlte Abwesenheit" value={hours(s.creditedSec)} hint="Urlaub, Krankheit, Feiertage" />
                <Stat label="Vergütete Überstunden" value={hours(s.overtimePaidSec)} hint={eur(s.overtimeCents)} />
              </div>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between"><dt>Grundvergütung</dt><dd className="tabular-nums">{eur(s.baseCents)}</dd></div>
                <div className="flex justify-between"><dt>Überstundenvergütung</dt><dd className="tabular-nums">{eur(s.overtimeCents)}</dd></div>
                {s.items.map((i, n) => <div key={n} className="flex justify-between gap-3"><dt>{ITEM_DE[i.kind]}: {i.reason}</dt><dd className="tabular-nums">{eur(i.amountCents)}</dd></div>)}
                <div className="flex justify-between border-t border-dash-border pt-1 font-semibold"><dt>Vorläufiges Bruttoentgelt</dt><dd className="tabular-nums">{eur(s.preliminaryGrossCents)}</dd></div>
                {(s.advancesCents > 0 || s.deductionsCents > 0) && <p className="pt-2 text-xs text-dash-muted">Vorschüsse ({eur(s.advancesCents)}) und Abzüge ({eur(s.deductionsCents)}) werden vom Lohnbüro bei der Nettoabrechnung berücksichtigt.</p>}
              </dl>
            </Card>
          ))}
        </div>
      )}
      {history.length > 0 && (
        <Card className="mt-6" title="Verlauf aller freigegebenen Fassungen" description="Wurde ein Monat nach der Freigabe korrigiert, bleibt die frühere Fassung hier sichtbar und ist als „ersetzt“ gekennzeichnet.">
          <ul className="divide-y divide-dash-border text-sm">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{monthLabel(h.month)} · Fassung {h.version}{h.superseded ? <span className="ml-2 rounded-full bg-dash-subtle px-2 py-0.5 text-xs text-dash-muted line-through">ersetzt{h.supersededAt ? ` am ${new Date(h.supersededAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })}` : ""}</span> : <span className="ml-2 rounded-full border border-dash-strong px-2 py-0.5 text-xs">aktuell</span>}</span>
                <span className="tabular-nums text-dash-muted">{hours(h.payableSec)} · {eur(h.preliminaryGrossCents)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
