import Link from "next/link";
import { Reveal } from "@/components/motion";
import { LiveBand } from "@/components/motion/LiveBand";
import { MaskLines } from "@/components/motion/MaskLines";
import { ButtonLink } from "@/components/ui/primitives";
import type { Category, SectionOf, Service } from "@/content/schema";
import { emphasis } from "@/lib/emphasis";
import { AUDIENCES, AUDIENCE_LABEL, LENGTHS, LENGTH_LABEL, lengthLabels, priceLabel, type AudienceKey, type LengthKey } from "@/lib/pricing";
import { cn } from "@/lib/utils";

/** Booking deep link: preselects category + service in the booking flow. */
export const bookingHref = (serviceId: string, audience?: string | null) =>
  `/termin?${audience ? `kategorie=${audience}&` : ""}leistung=${serviceId}`;

function Eyebrow({ children, dark }: { children: string; dark?: boolean }) {
  return (
    <p className={cn("flex items-center gap-4 text-eyebrow uppercase", dark ? "text-white/60" : "text-stone")}>
      <span aria-hidden="true" className="h-px w-10 bg-current" />
      {children}
    </p>
  );
}

/** A price with a small italic "ab"; `null` → "–" (not offered). */
function PriceText({ label, muted }: { label: string | null; muted?: string }) {
  if (label === null) return <span className={muted}><span aria-hidden="true">–</span><span className="sr-only">nicht angeboten</span></span>;
  if (label === "Preis auf Anfrage") return <span className="font-sans text-xs sm:text-sm">{label}</span>;
  return label.startsWith("ab ") ? <><span className="text-[0.55em] italic">ab </span>{label.slice(3)}</> : <>{label}</>;
}

/** One price row for ONE audience. Whole row links into the booking preview with this service preselected. */
function ServiceRow({ service, audience, dark, index }: { service: Service; audience: AudienceKey; dark?: boolean; index: number }) {
  const p = service.prices[audience];
  const tiers = lengthLabels(p);
  if (tiers) return <LengthServiceRow service={service} audience={audience} tiers={tiers} dark={dark} index={index} />;
  return (
    <Reveal as="li" delay={index * 0.05}>
      <Link
        href={bookingHref(service.id, audience)}
        className={cn(
          "group grid grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-1 border-b py-5 md:py-6",
          dark ? "border-white/15" : "border-mist",
        )}
      >
        <span className="flex items-baseline gap-4 text-lg md:text-xl">
          <span className="transition-[font-style] group-hover:italic">{service.name}</span>
          <span
            aria-hidden="true"
            className={cn("h-px flex-1 origin-left scale-x-50 transition-transform duration-700 ease-luxe group-hover:scale-x-100", dark ? "bg-white/20" : "bg-mist")}
          />
        </span>
        <span className="font-display text-2xl tabular-nums md:text-3xl"><PriceText label={priceLabel(p)} /></span>
        <span className={cn("text-xs uppercase tracking-[0.2em]", dark ? "text-white/50" : "text-stone")}>
          {p.durationMin ? `${p.durationMin} Min.` : ""}
        </span>
        <span className={cn("text-[0.625rem] uppercase tracking-[0.24em] opacity-60 transition-opacity group-hover:opacity-100", dark ? "text-white" : "text-ink")}>
          Termin anfragen →
        </span>
      </Link>
    </Reveal>
  );
}

/** Row for a service priced by hair length (audience pages): three small "Kurz / Mittel / Lang" prices. */
function LengthServiceRow({ service, audience, tiers, dark, index }: {
  service: Service; audience: AudienceKey; tiers: Record<LengthKey, string | null>; dark?: boolean; index: number;
}) {
  const muted = dark ? "text-white/50" : "text-stone";
  return (
    <Reveal as="li" delay={index * 0.05}>
      <Link
        href={bookingHref(service.id, audience)}
        className={cn("group flex flex-col gap-4 border-b py-5 sm:flex-row sm:items-end sm:justify-between md:py-6", dark ? "border-white/15" : "border-mist")}
      >
        <span className="flex flex-col gap-1">
          <span className="text-lg transition-[font-style] group-hover:italic md:text-xl">{service.name}</span>
          <span className={cn("text-[0.625rem] uppercase tracking-[0.24em] opacity-60 transition-opacity group-hover:opacity-100", dark ? "text-white" : "text-ink")}>
            Termin anfragen →
          </span>
        </span>
        <dl className="grid grid-cols-3 gap-x-5 sm:gap-x-7">
          {LENGTHS.map((k) => (
            <div key={k} className="text-right">
              <dt className={cn("text-[0.625rem] uppercase tracking-[0.2em]", muted)}>{LENGTH_LABEL[k]}</dt>
              <dd className="whitespace-nowrap font-display text-xl tabular-nums md:text-2xl"><PriceText label={tiers[k]} muted={muted} /></dd>
            </div>
          ))}
        </dl>
      </Link>
    </Reveal>
  );
}

/**
 * Full price list, grouped like the salon's printed list: Herren, Damen, Kinder — each with its
 * own services. Groups with length-based prices get "Kurz / Mittel / Lang" columns; one-price
 * services in such a group span all three columns.
 */
function PriceGroups({ services, dark }: { services: Service[]; dark?: boolean }) {
  const muted = dark ? "text-white/50" : "text-stone";
  const line = dark ? "border-white/15" : "border-mist";
  const groups = AUDIENCES.map((a) => ({ a, items: services.filter((s) => s.prices[a].available) })).filter((g) => g.items.length);
  return (
    <div className="space-y-16 md:space-y-20">
      {groups.map(({ a, items }) => {
        const tiered = items.some((s) => s.prices[a].lengths);
        const cols = tiered
          ? "grid grid-cols-[minmax(0,1fr)_repeat(3,minmax(3.25rem,auto))] items-baseline gap-x-3 sm:gap-x-6 md:grid-cols-[minmax(0,1fr)_repeat(3,minmax(5.5rem,auto))]"
          : "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6";
        return (
          <div key={a} role="table" aria-label={`Preise ${AUDIENCE_LABEL[a]}`}>
            <div role="row" className={cn(cols, "border-b pb-3", line)}>
              <span role="columnheader" className="font-display text-3xl md:text-4xl">{AUDIENCE_LABEL[a]}</span>
              {tiered ? LENGTHS.map((k) => (
                <span key={k} role="columnheader" className={cn("text-right text-[0.625rem] uppercase tracking-[0.2em] sm:text-eyebrow", muted)}>{LENGTH_LABEL[k]}</span>
              )) : <span role="columnheader" className="sr-only">Preis</span>}
            </div>
            <ul>
              {items.map((s, i) => {
                const p = s.prices[a];
                const tiers = lengthLabels(p);
                const cell = "whitespace-nowrap text-right font-display tabular-nums text-lg sm:text-2xl md:text-3xl";
                return (
                  <Reveal as="li" key={s.id} delay={i * 0.04}>
                    <Link href={bookingHref(s.id, a)} role="row" className={cn(cols, "group border-b py-4 md:py-5", line)}>
                      <span role="rowheader" className="min-w-0 text-base transition-[font-style] group-hover:italic sm:text-lg md:text-xl">{s.name}</span>
                      {tiers
                        ? LENGTHS.map((k) => <span key={k} role="cell" className={cell}><PriceText label={tiers[k]} muted={muted} /></span>)
                        : <span role="cell" className={cn(cell, tiered && "col-span-3")}><PriceText label={priceLabel(p)} muted={muted} /></span>}
                    </Link>
                  </Reveal>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ price-list */

export function PriceListSection({
  section, services, phone,
}: {
  section: SectionOf<"price-list">;
  services: Service[];
  phone: { display: string; href: string };
}) {
  return (
    <section aria-labelledby={section.id} className="relative overflow-hidden bg-paper pb-24 pt-6 text-ink md:pb-40 md:pt-10">
      {section.marqueeWord && (
        <LiveBand className="pointer-events-none mb-[clamp(1.5rem,4vw,4rem)] select-none overflow-hidden">
          <div aria-hidden="true" className="animate-marquee flex w-max whitespace-nowrap font-display text-[clamp(5rem,22vw,22rem)] italic leading-[0.95] text-outline-dark [animation-duration:46s]">
            {[0, 1].map((copy) => (
              <span key={copy} className="flex shrink-0">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="pr-[0.35em]">
                    {section.marqueeWord} <span className="align-middle text-[0.4em]">·</span>
                  </span>
                ))}
              </span>
            ))}
          </div>
        </LiveBand>
      )}
      <div className="container-luxe relative grid gap-14 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <MaskLines
            id={section.id}
            className="font-display text-[clamp(2.8rem,6vw,6rem)] font-normal leading-[0.92]"
            lines={section.titleLines.map((l) => emphasis(l, "italic text-graphite"))}
          />
          {section.intro && <p className="mt-8 max-w-md leading-relaxed text-graphite">{section.intro}</p>}
          {section.cta && (
            <Reveal delay={0.2} className="mt-10">
              <ButtonLink href={section.cta.href} variant="outline">
                {section.cta.label}
              </ButtonLink>
            </Reveal>
          )}
        </div>
        <div className="lg:col-span-6 lg:col-start-7">
          <PriceGroups services={services} />
          <p className="mt-8 max-w-xl text-sm leading-relaxed text-stone">
            {section.note}{" "}
            <a href={phone.href} className="underline underline-offset-4">
              {phone.display}
            </a>
          </p>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ service-list */

export function ServiceListSection({
  section, services, category,
}: {
  section: SectionOf<"service-list">;
  services: Service[];
  category: Category | null;
}) {
  return (
    <section id="preise" aria-labelledby={section.id} className="scroll-mt-24 bg-ink py-24 text-white md:py-40">
      <div className="container-luxe grid gap-16 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <Eyebrow dark>{section.eyebrow}</Eyebrow>
          <MaskLines
            id={section.id}
            className="mt-6 font-display text-[clamp(2.8rem,6vw,6rem)] font-normal leading-[0.92]"
            lines={[section.title, <span key="i" className="italic text-white/65">{section.italic}</span>]}
          />
          {section.intro && <p className="mt-8 max-w-md leading-relaxed text-white/70">{section.intro}</p>}
        </div>
        <div className="lg:col-span-6 lg:col-start-7">
          {category ? (
            <ul>
              {services.map((s, i) => (
                <ServiceRow key={s.id} service={s} audience={category.slug} dark index={i} />
              ))}
            </ul>
          ) : (
            <PriceGroups services={services} dark />
          )}
          <p className="mt-8 max-w-xl text-sm leading-relaxed text-white/55">{section.note}</p>
        </div>
      </div>
    </section>
  );
}
