// Rules for what the user writes in file names and in info.txt.
// Pure functions: no disk, no network, so they are easy to test.
import { extname } from "node:path";

export const SIZES = ["S", "M", "L", "XL", "XXL"];

export const IMAGE_MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};
export const VIDEO_MIME = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export const fold = (text) =>
  text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const plain = (text) => fold(text).normalize("NFD").replace(/\p{M}/gu, "");

/** Names that say nothing about the photo, so Claude names it from the image. */
export function isGenericName(name) {
  const text = plain(name);
  return (
    /^[\d\s_().,-]*$/.test(text) ||
    /^(gemini|chatgpt|dall.?e|midjourney|whatsapp|screenshot|captura)/.test(
      text
    ) ||
    /^(image|imagem|img|foto|photo|picture|dsc|pxl|download|unnamed|untitled)[\d\s_().,-]*$/.test(
      text
    ) ||
    // One long token that keeps switching between letters and digits, such as
    // 2eae7a1a06a71ef8. "Spider-Man2099" switches once, so it is a real name.
    (/^[a-z0-9_-]{8,}$/.test(text) &&
      (text.match(/[a-z](?=\d)|\d(?=[a-z])/g) ?? []).length >= 3)
  );
}

/**
 * Reads one image name. Result: { kind: "cover", number }, or
 * { kind: "modelo", name, price }, with `ask` when only the user can tell the
 * price, or { kind: "error", error }.
 */
export function readImageName(file) {
  // Windows and Gemini add " (1)" to repeated downloads; it is not part of the price.
  const base = file
    .slice(0, -extname(file).length)
    .normalize("NFC")
    .replace(/\s*\(\d+\)\s*$/, "")
    .trim();

  // cover, cover2, cover 02 and cover-2. A bigger number after the hyphen is a price.
  const cover = base.match(/^cover[\s_-]*(0?\d|1\d|20)?$/i);
  if (cover) return { kind: "cover", number: cover[1] ? Number(cover[1]) : 1 };
  if (/^cover[\s_]*\d{0,2}\s*-/i.test(base))
    return { kind: "error", error: `"${file}": capa não pode ter preço` };

  const cut = base.lastIndexOf("-");
  const before = cut < 0 ? base : base.slice(0, cut).trim();
  const raw = cut < 0 ? "" : base.slice(cut + 1).trim();
  const unclear = (name, reason) => ({
    kind: "modelo",
    name,
    price: null,
    ask: `"${file}": ${reason}. Qual é o preço?`,
  });

  if (/(^|\D)(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}-\d{1,2}-\d{2,4})$/.test(base))
    return unclear(base, "o final parece uma data, não um preço");
  if (/^\d+([.,]\d{1,2})?$/.test(raw))
    return {
      kind: "modelo",
      name: before,
      price: Number(raw.replace(",", ".")),
    };
  if (/^[\d.,\sR$]+$/i.test(raw) && /\d/.test(raw))
    return unclear(before, `preço pouco claro "${raw}"`);
  return unclear(base, "sem preço no nome do arquivo");
}

const words = (text) => plain(text).match(/[a-z0-9]+/g) ?? [];

/** True when two sentences say almost the same thing with almost the same words. */
export function isSimilar(a, b) {
  const [x, y] = [new Set(words(a)), new Set(words(b))];
  if (Math.min(x.size, y.size) < 4) return false;
  const shared = [...x].filter((word) => y.has(word)).length;
  return shared / (x.size + y.size - shared) >= 0.7;
}

/** Sentences repeated between products: [{ folders: [a, b], texts: [x, y] }]. */
export function repeatedTexts(products) {
  const parts = products.map(({ folder, draft }) => {
    const sentences = draft.description.split(/(?<=[.!?])\s+/);
    return {
      folder,
      opening: words(sentences[0]).slice(0, 6).join(" "),
      first: sentences[0],
      texts: [
        ...sentences,
        ...draft.characteristics.map((item) => item.description),
        ...draft.benefits,
      ],
    };
  });
  const found = [];
  for (const [i, a] of parts.entries())
    for (const b of parts.slice(i + 1)) {
      const folders = [a.folder, b.folder];
      for (const text of a.texts) {
        const twin = b.texts.find((other) => isSimilar(text, other));
        if (twin) found.push({ folders, texts: [text, twin] });
      }
      if (a.opening === b.opening && !isSimilar(a.first, b.first))
        found.push({ folders, texts: [a.first, b.first] });
    }
  return found;
}

/** Reads info.txt. Throws an Error naming the line it does not understand. */
export function readInfoText(text) {
  const info = {
    franchise: "",
    specs: "",
    sizes: null,
    bestseller: false,
    videoPlacement: "",
  };
  const specs = [];
  let inSpecs = false;

  for (const line of text.split(/\r?\n/)) {
    const field = line.match(/^\s*([^:]{2,20}?)\s*:\s*(.*?)\s*$/);
    const key = field && plain(field[1]);
    const value = field?.[2] ?? "";
    const bad = (hint) =>
      new Error(`info.txt: "${line.trim()}" não entendido, use ${hint}`);

    if (key === "franquia") {
      info.franchise = value;
      inSpecs = false;
    } else if (key === "specs") {
      specs.push(value);
      inSpecs = true;
    } else if (key === "tamanhos") {
      const sizes = value
        .toUpperCase()
        .split(/[\s,;/]+/)
        .filter(Boolean);
      if (sizes.length === 0 || sizes.some((size) => !SIZES.includes(size)))
        throw bad(SIZES.join(", "));
      info.sizes = SIZES.filter((size) => sizes.includes(size));
      inSpecs = false;
    } else if (key === "mais vendido") {
      if (!["sim", "nao"].includes(plain(value))) throw bad('"sim" ou "não"');
      info.bestseller = plain(value) === "sim";
      inSpecs = false;
    } else if (key === "video") {
      const placement = { galeria: "gallery", descricao: "description" }[
        plain(value)
      ];
      if (!placement) throw bad('"galeria" ou "descrição"');
      info.videoPlacement = placement;
      inSpecs = false;
    } else if (inSpecs) {
      specs.push(line);
    } else if (line.trim()) {
      throw bad("Franquia:, Specs:, Tamanhos:, Mais vendido: ou Vídeo:");
    }
  }
  info.specs = specs.join("\n").trim();
  return info;
}
