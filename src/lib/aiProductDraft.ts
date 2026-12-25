// Shared by the Add Product page and .claude/skills/novo-produto/novo-produto.mjs,
// which Node runs directly: keep this file free of imports and TS-only runtime syntax.
export type AiProductDraft = {
  name: string;
  description: string;
  category: string;
  /** Empty means "no franchise", the same as leaving the select untouched. */
  franchise: string;
  characteristics: { title: string; description: string }[];
  benefits: string[];
};

export type AiProductDraftResult =
  { ok: true; draft: AiProductDraft } | { ok: false; errors: string[] };

export const NAME_MAX = 40;
export const DESCRIPTION_MIN = 350;
export const DESCRIPTION_MAX = 450;
export const LIST_SIZE = 4;

const FIELDS = [
  "name",
  "description",
  "category",
  "franchise",
  "characteristics",
  "benefits",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAiProductDraft(text: string): AiProductDraftResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["O texto não é um JSON válido."] };
  }
  if (!isRecord(data)) {
    return { ok: false, errors: ["O JSON precisa ser um objeto."] };
  }

  const errors: string[] = [];

  function readText(value: unknown, label: string): string {
    const result = typeof value === "string" ? value.trim() : "";
    if (!result) errors.push(`${label}: campo vazio ou inválido.`);
    return result;
  }

  function readList(value: unknown, label: string): unknown[] {
    if (Array.isArray(value) && value.length === LIST_SIZE) return value;
    const found = Array.isArray(value) ? value.length : "nenhuma lista";
    errors.push(`${label}: precisa de ${LIST_SIZE} itens (${found}).`);
    return [];
  }

  function rejectExtraFields(
    record: Record<string, unknown>,
    allowed: string[],
    label: string
  ) {
    const extra = Object.keys(record).filter((key) => !allowed.includes(key));
    if (extra.length > 0) {
      errors.push(`${label}: campos não permitidos (${extra.join(", ")}).`);
    }
  }

  rejectExtraFields(data, FIELDS, "JSON");

  const name = readText(data.name, "Nome");
  if (name.length > NAME_MAX) {
    errors.push(`Nome: ${name.length} caracteres, máximo ${NAME_MAX}.`);
  }

  const description = readText(data.description, "Descrição");
  if (
    description &&
    (description.length < DESCRIPTION_MIN ||
      description.length > DESCRIPTION_MAX)
  ) {
    errors.push(
      `Descrição: ${description.length} caracteres, use de ${DESCRIPTION_MIN} a ${DESCRIPTION_MAX}.`
    );
  }

  const category = readText(data.category, "Categoria");

  let franchise = "";
  if (typeof data.franchise === "string") {
    franchise = data.franchise.trim();
  } else {
    errors.push('Franquia: use um texto, ou "" para produto sem franquia.');
  }

  const characteristics = readList(data.characteristics, "Características").map(
    (item, index) => {
      const label = `Característica ${index + 1}`;
      const record = isRecord(item) ? item : {};
      rejectExtraFields(record, ["title", "description"], label);
      return {
        title: readText(record.title, `${label}, título`),
        description: readText(record.description, `${label}, descrição`),
      };
    }
  );

  const benefits = readList(data.benefits, "Benefícios").map((item, index) =>
    readText(item, `Benefício ${index + 1}`)
  );

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    draft: {
      name,
      description,
      category,
      franchise,
      characteristics,
      benefits,
    },
  };
}
