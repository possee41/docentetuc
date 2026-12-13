import { NEWS_BANK_IMAGES } from "./news-bank-data.ts";

const manifest = { images: NEWS_BANK_IMAGES };

export type NewsBankImage = {
  id: string;
  url: string;
  alt: string;
  credit: string;
  sourceUrl: string;
  rightsNote: string;
  rightsUrl: string;
  category: string;
  label: string;
};

export type NewsBankOption = NewsBankImage & { categoryLabel: string };

export type NewsBankImageRecord = (typeof NEWS_BANK_IMAGES)[number];

const ASSET_BASE = "/assets/news-bank/";
const MANIFEST_URL = `${ASSET_BASE}manifest.json`;
const RIGHTS_NOTE = "Imagen ilustrativa generada con IA para DocenteTuc; no es una fotografía ni representa el hecho informado.";

const categories = new Map<string, NewsBankImageRecord[]>();
for (const image of manifest.images) {
  const list = categories.get(image.category) || [];
  list.push(image);
  categories.set(image.category, list);
}

const fold = (value: string) => value
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const hash = (value: string) => {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
};

// Ordered from most specific to most generic. Primary text (topic + title)
// wins; the summary is only a fallback. Union stories use a narrower policy so
// a classroom image never implies a salary claim.
const rules: Array<[string, RegExp]> = [
  ["tecnologia-ia-educativa", /\b(inteligencia artificial|ia|tecnolog\w*|digital\w*|robot\w*|dron\w*|informatic\w*|programacion|electronica|laboratorio)\b/],
  ["salarios-paritarias", /\b(salario\w*|sueldo\w*|haberes|paritaria\w*|liquidacion\w*|aumento salarial)\b/],
  ["resoluciones-tramites", /\b(resolucion\w*|normativa\w*|decreto\w*|circular\w*|reglament\w*|tramite\w*|dossier|mercosur|junta\w*|padron\w*|comunicado\w*|llamado\w*)\b/],
  ["designaciones-inscripciones", /\b(inscripcion\w*|inscripciones|designacion\w*|vacante\w*|cobertura\w*|\bsime\b|padron\w*|convocatoria\w*|plazo)\b/],
  ["capacitaciones", /\b(capacitacion\w*|capacitaron|curso\w*|taller\w*|jornada\w*|formacion docente|seminario\w*|congreso\w*)\b/],
  ["infraestructura-escolar", /\b(infraestructura|obra\w*|edificio\w*|mantenimiento|accesibilidad|rampa\w*|patio\w*|centro comunitario)\b/],
  ["educacion-escuelas", /\b(escuela\w*|escolar\w*|jardin\w*|biblioteca\w*|lectura|lector\w*|alfabetiz\w*|estudiante\w*|nivel inicial|primaria|secundaria|feria de ciencias|educacion fisica|materiales|orquesta\w*|musica|gala)\b/],
  ["docentes-aulas", /\b(docente\w*|maestr\w*|aula\w*|ensenanza|pedagog\w*|evaluacion|directivo\w*|salud|bienestar|conflicto\w*|encuesta|gremial\w*|sindic\w*|ctera|atep|suteco|paro)\b/],
];
const unionSalary = /\b(salario\w*|sueldo\w*|haberes|paritaria\w*|liquidacion\w*|aumento salarial)\b/;
const unionTech = /\b(inteligencia artificial|ia|tecnolog\w*|digital\w*)\b/;
const unionTraining = /\b(capacitacion\w*|curso\w*|taller\w*|jornada\w*)\b/;
const unionEducation = /\b(educacion|escuela\w*|escolar\w*|publica|derecho social)\b/;

function firstRule(value: string): string | null {
  for (const [category, pattern] of rules) if (pattern.test(value)) return category;
  return null;
}

export function bankCategoryFor(primary: string, sourceType: string, secondary = ""): string {
  const head = fold(primary), tail = fold(secondary);
  if (sourceType === "union") {
    if (unionSalary.test(head)) return "salarios-paritarias";
    if (unionTech.test(head)) return "tecnologia-ia-educativa";
    if (unionTraining.test(head)) return "capacitaciones";
    if (unionEducation.test(head)) return "educacion-escuelas";
    return "docentes-aulas";
  }
  return firstRule(head) || firstRule(tail) || (sourceType === "union" ? "docentes-aulas" : "educacion-escuelas");
}

function toPublic(record: NewsBankImageRecord): NewsBankImage {
  const alt = `${record.alt_es}; imagen ilustrativa generada con IA, no representa el hecho informado.`.slice(0, 240);
  return {
    id: record.id,
    url: `${ASSET_BASE}${record.path}`,
    alt,
    credit: record.credit,
    sourceUrl: MANIFEST_URL,
    rightsNote: RIGHTS_NOTE,
    rightsUrl: MANIFEST_URL,
    category: record.category,
    label: record.display_label_es,
  };
}

export const NEWS_BANK_OPTIONS: NewsBankOption[] = manifest.images.map((record) => ({
  ...toPublic(record),
  categoryLabel: record.category_label,
}));

export type BankSelectionInput = {
  id: string;
  title?: string | null;
  summary?: string | null;
  topic?: string | null;
  sourceType?: string | null;
  avoidUrls?: Array<string | null | undefined>;
};

export function bankImageFor(input: BankSelectionInput): NewsBankImage {
  const primary = [input.topic, input.title].filter(Boolean).join(" ");
  const category = bankCategoryFor(primary, input.sourceType || "", input.summary || "");
  const pool = categories.get(category)?.length ? categories.get(category)! : manifest.images;
  const avoid = new Set((input.avoidUrls || []).filter(Boolean) as string[]);
  const start = hash(`${input.id}|${category}`) % pool.length;
  for (let offset = 0; offset < pool.length; offset++) {
    const candidate = toPublic(pool[(start + offset) % pool.length]);
    if (!avoid.has(candidate.url)) return candidate;
  }
  return toPublic(pool[start]);
}

export function isBankImageUrl(value: string | null | undefined): boolean {
  return typeof value === "string" && /^\/assets\/news-bank\/(?:manifest\.json|imagenes\/[A-Za-z0-9._/-]+\.webp)$/.test(value) && !value.includes("..") && !value.includes("//");
}
