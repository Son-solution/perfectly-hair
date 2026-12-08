import { Card, EmptyState, PageHeader, Table, Td, Th, btn } from "@/components/dashboard/ui";
import { authEnabled } from "@/features/auth/config";
import { getAuthContext } from "@/features/auth/session";
import { getOwnDocuments } from "@/features/staff/extras";
import { DOCUMENT_KIND_DE, fmtSize } from "@/features/staff/extras-types";

const HEADER = { eyebrow: "Mein Bereich · vertraulich", title: "Meine Dokumente", description: "Dokumente, die die Salonleitung ausdrücklich für dich freigegeben hat – z. B. dein Arbeitsvertrag. Jeder Abruf wird protokolliert." };

/** Own shared documents only (RLS + database check on download). */
export default async function StaffDocumentsPage() {
  if (!authEnabled()) return (<><PageHeader {...HEADER} /><Card><EmptyState title="Nur mit Anmeldung" text="Dokumente stehen in der angemeldeten Version zur Verfügung." /></Card></>);
  const ctx = await getAuthContext();
  const employeeId = ctx.enabled ? ctx.access?.employeeId ?? null : null;
  if (!employeeId) return (<><PageHeader {...HEADER} /><Card><EmptyState title="Kein Mitarbeiterkonto" /></Card></>);
  const docs = await getOwnDocuments(employeeId);
  return (
    <>
      <PageHeader {...HEADER} />
      <Card padded={docs.length === 0}>
        {docs.length === 0 ? <EmptyState title="Noch keine Dokumente freigegeben" /> : (
          <div className="p-5">
            <Table label="Meine Dokumente">
              <thead><tr><Th>Dokument</Th><Th>Art</Th><Th className="text-right" /></tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <Td className="font-medium">{d.title}<span className="block text-xs font-normal text-dash-muted">{new Date(d.createdAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })} · {fmtSize(d.sizeBytes)}</span></Td>
                    <Td>{DOCUMENT_KIND_DE[d.kind] ?? d.kind}</Td>
                    <Td className="text-right"><a className={btn("secondary", "sm")} href={`/api/personal/dokument?id=${d.id}`}>Herunterladen</a></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </>
  );
}
