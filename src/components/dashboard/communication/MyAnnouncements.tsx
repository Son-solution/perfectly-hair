"use client";

import { useState } from "react";
import { Badge, Card, EmptyState, btn } from "@/components/dashboard/ui";
import { useApi } from "@/components/dashboard/personal/useApi";
import { when, type MyAnnouncement } from "@/features/communication/types";

/** Staff: own announcements. Reading and explicit acknowledgement are separate actions. */
export function MyAnnouncements({ initial }: { initial: MyAnnouncement[] }) {
  const { run, busy, toastNode } = useApi();
  const [items, setItems] = useState(initial);
  const mark = async (id: string, acknowledge: boolean) => {
    const ok = await run(`/api/kommunikation/ankuendigung-gelesen`, { id, acknowledge }, acknowledge ? "Bestätigt" : "Als gelesen markiert");
    if (ok) setItems((l) => l.map((a) => (a.id === id ? { ...a, readAt: a.readAt ?? new Date().toISOString(), acknowledgedAt: acknowledge ? new Date().toISOString() : a.acknowledgedAt } : a)));
  };
  return (
    <>
      {items.length === 0 ? <Card><EmptyState title="Keine Ankündigungen" /></Card> : (
        <div className="space-y-4">
          {items.map((a) => (
            <Card key={a.id} title={a.title} description={`${when(a.publishedAt)}${a.expiresAt ? ` · gültig bis ${when(a.expiresAt)}` : ""}`}
              action={a.requiresAck ? (a.acknowledgedAt ? <Badge tone="solid">Bestätigt</Badge> : <Badge tone="outline">Bestätigung erbeten</Badge>) : a.readAt ? <Badge tone="muted">Gelesen</Badge> : <Badge tone="dashed">Neu</Badge>}>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{a.body}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {!a.readAt && <button type="button" className={btn("secondary", "sm")} disabled={!!busy} onClick={() => mark(a.id, false)}>Gelesen</button>}
                {a.requiresAck && !a.acknowledgedAt && <button type="button" className={btn("primary", "sm")} disabled={!!busy} onClick={() => mark(a.id, true)}>Gelesen und verstanden – bestätigen</button>}
              </div>
            </Card>
          ))}
        </div>
      )}
      {toastNode}
    </>
  );
}
