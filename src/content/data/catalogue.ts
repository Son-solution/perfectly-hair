import type { Category, Employee, GalleryItem, Service } from "../schema";

/**
 * Catalogue (mock). Future tables: `service_categories`, `services`, `staff_members`,
 * `staff_services`, `gallery_images`.
 * Copy texts are drafts without unverifiable claims; prices only from the salon's price list.
 */
export const categories: Category[] = [
  {
    id: "herren", slug: "herren", label: "Herren", numeral: "01", order: 1, visible: true,
    eyebrow: "Friseur für Herren",
    title: "Herren",
    titleItalic: "Klar, präzise, gepflegt.",
    intro: "Vom klassischen Schnitt bis zur Bartrasur: saubere Linien, sorgfältige Arbeit und ein Ergebnis, das zu Ihnen passt.",
    teaser: "Haarschnitt, Bart und Pflege für Herren.",
    heroImageId: "herren-profile",
    detailImageId: "herren-cut",
    principles: [
      { title: "Haarschnitt", text: "Ob klassisch oder modern – präzise geschnitten und sauber ausgearbeitet." },
      { title: "Bart", text: "Rasur und Kontur mit Ruhe und Sorgfalt." },
      { title: "Pflege", text: "Die kleinen Details, die den Unterschied machen." },
    ],
  },
  {
    id: "damen", slug: "damen", label: "Damen", numeral: "02", order: 2, visible: true,
    eyebrow: "Friseur für Damen",
    title: "Damen",
    titleItalic: "Schnitt, Farbe, Form.",
    intro: "Ein Haarschnitt, der zu Ihnen passt – zu Ihrem Gesicht, Ihrem Alltag und Ihrem Stil. Wir hören zu, beraten ehrlich und arbeiten mit Ruhe und Präzision.",
    teaser: "Schnitt, Farbe und Styling für Damen.",
    heroImageId: "damen-portrait",
    detailImageId: "damen-curls",
    principles: [
      { title: "Beratung", text: "Am Anfang steht das Gespräch: Was wünschen Sie sich, was passt zu Ihrem Haar?" },
      { title: "Schnitt", text: "Sorgfältig geschnitten, damit die Form auch nach Wochen noch sitzt." },
      { title: "Farbe & Styling", text: "Von dezenter Auffrischung bis zum neuen Look – abgestimmt auf Sie." },
    ],
  },
  {
    id: "kinder", slug: "kinder", label: "Kinder", numeral: "03", order: 3, visible: true,
    eyebrow: "Friseur für Kinder",
    title: "Kinder",
    titleItalic: "Mit Geduld und Ruhe.",
    intro: "Ein entspannter Friseurbesuch für die Kleinen: mit Zeit, Geduld und einem freundlichen Umgang – damit sich Kinder und Eltern wohlfühlen.",
    teaser: "Entspannte Haarschnitte für Kinder.",
    heroImageId: "kinder-portrait",
    detailImageId: "kinder-clipper",
    principles: [
      { title: "Zeit", text: "Wir nehmen uns die Zeit, die Ihr Kind braucht." },
      { title: "Ruhe", text: "Eine ruhige Atmosphäre, in der sich Kinder sicher fühlen." },
      { title: "Familie", text: "Sie möchten als Familie gemeinsam kommen? Sprechen Sie uns gerne an." },
    ],
  },
];

/**
 * Services with a SEPARATE price per audience (Herren / Damen / Kinder).
 * Source: the salon's official price list (PDF „Preisliste“, Dec 2026). Damen prices are split
 * by hair length (Kurz / Mittel / Lang) as on the list. Editable in Admin → Leistungen & Preise.
 * Durations unknown → `null`. No employees known → `[]`.
 */
type P = Service["prices"]["herren"];
const off: P = { available: false, priceCents: null, priceIsFrom: false, durationMin: null, lengths: null };
/** One price: `eur(25, true)` = "ab 25 €". */
const eur = (euro: number, from = false): P => ({ available: true, priceCents: euro * 100, priceIsFrom: from, durationMin: null, lengths: null });
/** Price per hair length; `null` = not offered for that length. */
const len = (kurz: number | null, mittel: number | null, lang: number | null, from = false): P => {
  const c = (v: number | null) => (v === null ? null : v * 100);
  const lengths = { kurz: c(kurz), mittel: c(mittel), lang: c(lang) };
  const min = Math.min(...Object.values(lengths).filter((v): v is number => v !== null));
  return { available: true, priceCents: min, priceIsFrom: from, durationMin: null, lengths };
};
const sv = (id: string, name: string, order: number, p: Partial<Service["prices"]>, description: string | null = null): Service => ({
  id, name, description, prices: { herren: p.herren ?? off, damen: p.damen ?? off, kinder: p.kinder ?? off },
  employeeIds: [], source: "flyer", order, visible: true,
});

export const services: Service[] = [
  sv("haarschnitt", "Haarschnitt", 1, { herren: eur(25, true) }),
  sv("haarschnitt-schere", "Haarschnitt mit Schere oder Kartenzahlung", 2, { herren: eur(29, true) }),
  sv("bartrasur", "Bartrasur", 3, { herren: eur(15, true) }),
  sv("cut-and-go", "Cut & go", 4, { damen: len(33, 36, 39) }),
  sv("waschen-schneiden-foehnen", "Waschen / Schneiden / Föhnen", 5, { damen: len(47, 52, 59) }),
  sv("waschen-foehnen", "Waschen / Föhnen", 6, { damen: len(28, 32, 37) }),
  sv("waschen-legen", "Waschen / Legen", 7, { damen: len(28, 32, 37) }),
  sv("waschen-styling", "Waschen & Stylen", 8, { herren: eur(10) }),
  sv("faerben", "Färben", 9, { herren: eur(29, true), damen: len(48, 55, 73) }),
  sv("toenung", "Tönung", 10, { damen: len(49, 52, 58) }),
  sv("folienstraehnen", "Foliensträhnen", 11, { damen: len(58, 67, 91, true) }),
  sv("kammstraehnen", "Kammsträhnen", 12, { damen: len(25, 30, null) }),
  sv("conditioner", "Conditioner", 13, { damen: eur(4, true) }),
  sv("dauerwelle", "Dauerwelle", 14, { herren: eur(45, true), damen: len(62, 67, 75, true) }),
  sv("augenbrauen-zupfen", "Augenbrauen zupfen", 15, { herren: eur(10, true), damen: eur(10) }, "Herren: mit Faden."),
  sv("augenbrauen-faerben", "Augenbrauen färben", 16, { damen: eur(10) }),
  sv("wimpern-faerben", "Wimpern färben", 17, { damen: eur(12) }),
  sv("kinderhaarschnitt-jungen", "Kinderhaarschnitt Jungen", 18, { kinder: eur(20, true) }),
  sv("kinderhaarschnitt-maedchen", "Kinderhaarschnitt Mädchen (bis 13 Jahre)", 19, { kinder: eur(28, true) }),
];

/** No staff published yet — names, roles and portraits only with the salon's consent. */
export const employees: Employee[] = [];

const g = (
  id: string, imageId: string, group: GalleryItem["group"], ratio: GalleryItem["ratio"],
  collection: GalleryItem["collection"], order: number,
): GalleryItem => ({ id, imageId, group, ratio, caption: null, collection, order, visible: true });

export const gallery: GalleryItem[] = [
  g("i1", "damen-portrait", "damen", "portrait", "inspiration", 1),
  g("i2", "herren-shears", "herren", "portrait", "inspiration", 2),
  g("i3", "kinder-clipper", "kinder", "landscape", "inspiration", 3),
  g("i4", "damen-curls", "damen", "square", "inspiration", 4),
  g("i5", "herren-profile", "herren", "portrait", "inspiration", 5),
  g("i6", "damen-hair-wash", "damen", "landscape", "inspiration", 6),
  g("i7", "kinder-portrait", "kinder", "portrait", "inspiration", 7),
  g("i8", "herren-cut", "herren", "square", "inspiration", 8),
  g("p1", "portfolio-1", "salon", "portrait", "portfolio", 1),
  g("p2", "portfolio-2", "salon", "landscape", "portfolio", 2),
  g("p3", "portfolio-3", "salon", "square", "portfolio", 3),
];
