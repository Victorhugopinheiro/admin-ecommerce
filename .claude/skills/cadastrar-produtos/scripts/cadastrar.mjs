// Usage: node cadastrar.mjs prepare [folder...]
//        node cadastrar.mjs validate <folder...>
//        node cadastrar.mjs register <folder@code...>
//        node cadastrar.mjs direct-save sim|nao
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import sharp from "sharp";
import {
  IMAGE_MIME,
  SIZES,
  VIDEO_MIME,
  fold,
  isGenericName,
  readImageName,
  readInfoText,
  repeatedTexts,
} from "./arquivos.mjs";

const skillDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(skillDir, "../../..");
const configPath =
  process.env.CADASTRAR_CONFIG ?? join(skillDir, "config.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const workDir =
  config.workDir ?? join(root, "node_modules/.tmp/cadastrar-produtos");

const IGNORED = [
  "desktop.ini",
  "thumbs.db",
  "info.txt",
  "produto.json",
  "produto.antigo.json",
];
const MAX_COVERS = 4; // image1 to image4
const MAX_MODELS = 30; // limit of the API route
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = config.uploadTimeoutMs ?? 280_000;
const PENDING_WAIT_MS = config.pendingWaitMs ?? 10 * 60_000;
const MOVE_RETRY_MS = config.moveRetryMs ?? 1500;

const FIELDS = [
  "name",
  "description",
  "category",
  "franchise",
  "sizes",
  "bestseller",
  "covers",
  "video",
  "modelos",
  "characteristics",
  "benefits",
  "questions",
  "notes",
  "answers",
];

class Problem extends Error {}

const sha = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex");
};
const brl = (value) => `R$ ${value.toFixed(2).replace(".", ",")}`;
const length = (text) => [...text].length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const bullets = (items) => items.map((item) => `\n  - ${item}`).join("");

function baseDir() {
  if (isAbsolute(config.base)) return config.base;
  // OneDrive can move Documentos, so ask Windows instead of assuming the path.
  const documents = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyDocuments')",
    ],
    { encoding: "utf8" }
  ).trim();
  if (!documents)
    throw new Problem(
      'Não encontrei a pasta Documentos; preencha "base" no config.json.'
    );
  return join(documents, config.base);
}

const base = baseDir();
const awaitingDir = join(base, "awaiting");
const readyDir = join(base, "ready");
const logPath = join(base, "registro.json");

// ---------- store ----------

function storeUrl() {
  if (config.storeUrl) return config.storeUrl.replace(/\/+$/, "");
  const env = parseEnv(readFileSync(join(root, ".env"), "utf8"));
  const url = env.VITE_API_BASE_URL?.replace(/\/+$/, "");
  if (!url) throw new Problem("VITE_API_BASE_URL não está no .env do admin.");
  return url;
}

async function getJson(path) {
  let response;
  try {
    response = await fetch(`${storeUrl()}/api/${path}`, {
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Problem(`API indisponível em ${storeUrl()} (${error.message}).`);
  }
  if (!response.ok) throw new Problem(`GET ${path}: HTTP ${response.status}`);
  return response.json();
}

const listTypes = async (resource) =>
  (await getJson(`${resource}/list`))[resource].map((item) => item.type);
const listProducts = async () => (await getJson("products/list")).products;

async function loadOptions() {
  const [categories, franchises] = await Promise.all([
    listTypes("categories"),
    listTypes("franchises"),
  ]);
  // The home page section only shows the right-hand names. The left-hand ones
  // are refused as soon as the right one exists in the store.
  const pairs = Object.entries(config.franchiseReplacements).filter(([item]) =>
    franchises.includes(item)
  );
  const blocked = pairs
    .filter(([, better]) => franchises.includes(better))
    .map(([item]) => item);
  return {
    categories,
    blocked,
    hidden: Object.fromEntries(
      pairs.filter(([item]) => !blocked.includes(item))
    ),
    franchises: franchises.filter((item) => !blocked.includes(item)),
  };
}

async function login() {
  const envPath = isAbsolute(config.backendEnv)
    ? config.backendEnv
    : resolve(root, config.backendEnv);
  // Only these two keys are taken; the other backend secrets are never used.
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = parseEnv(
    readFileSync(envPath, "utf8")
  );
  if (!email || !password)
    throw new Problem(
      "ADMIN_EMAIL ou ADMIN_PASSWORD faltando no .env do backend."
    );
  const response = await fetch(`${storeUrl()}/api/users/admin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(30_000),
  });
  const cookie = response.headers
    .getSetCookie()
    .find((item) => item.startsWith("authToken="))
    ?.split(";")[0];
  if (!response.ok || !cookie)
    throw new Problem(`Login de admin recusado (HTTP ${response.status}).`);
  return cookie;
}

// ---------- folders ----------

function awaitingFolders() {
  if (!existsSync(awaitingDir))
    throw new Problem(`Pasta não existe: ${awaitingDir}`);
  return readdirSync(awaitingDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "pt-BR"));
}

function pickFolders(names) {
  const available = awaitingFolders();
  const missing = names.filter((name) => !available.includes(name));
  if (missing.length > 0)
    throw new Problem(`Não está em awaiting: ${missing.join(", ")}`);
  return [...new Set(names)];
}

function decode(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * Reads one product folder, without produto.json. Throws a Problem with
 * everything the user must fix in the files.
 */
async function readFolder(folder) {
  const dir = join(awaitingDir, folder);
  const errors = [];
  const covers = [];
  const photos = [];
  const videos = [];
  const bytes = {};

  const files = readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        !entry.name.startsWith(".") &&
        !IGNORED.includes(entry.name.toLowerCase())
    )
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of files) {
    const file = entry.name;
    const ext = extname(file).toLowerCase();
    const path = join(dir, file);
    if (
      entry.isFile() &&
      VIDEO_MIME[ext] &&
      fold(file.slice(0, -ext.length)) === "video"
    ) {
      if (statSync(path).size > MAX_VIDEO_BYTES)
        errors.push(`"${file}": vídeo com mais de 30 MB`);
      else bytes[file] = readFileSync(path);
      videos.push(file);
      continue;
    }
    if (!entry.isFile() || !IMAGE_MIME[ext]) {
      errors.push(
        `"${file}": item não aceito (fotos jpg, png ou webp; vídeo com o nome "video")`
      );
      continue;
    }

    const read = readImageName(file);
    if (read.kind === "error") errors.push(read.error);
    else if (read.kind === "cover") covers.push({ file, number: read.number });
    else if (
      read.price !== null &&
      (read.price < config.minPrice || read.price > config.maxPrice)
    )
      errors.push(
        `"${file}": preço incomum ${brl(read.price)} (aceito: ${brl(config.minPrice)} a ${brl(config.maxPrice)}, veja config.json)`
      );
    else
      photos.push({
        file,
        // "rick" becomes "Rick"; the rest of the name stays as the user wrote it.
        name:
          read.name.charAt(0).toLocaleUpperCase("pt-BR") + read.name.slice(1),
        price: read.price,
        ask: read.ask,
        generic: isGenericName(read.name),
      });

    bytes[file] = readFileSync(path);
    try {
      await sharp(bytes[file]).stats();
    } catch {
      errors.push(`"${file}": imagem corrompida ou ilegível`);
    }
  }

  if (photos.length === 0 && errors.length === 0)
    errors.push('nenhum modelo: use "<nome>-<preço>" no nome da foto');
  if (photos.length > MAX_MODELS) errors.push(`mais de ${MAX_MODELS} modelos`);
  if (videos.length > 1) errors.push(`mais de um vídeo: ${videos.join(", ")}`);

  const infoPath = join(dir, "info.txt");
  const infoBytes = existsSync(infoPath)
    ? readFileSync(infoPath)
    : Buffer.alloc(0);
  let info;
  try {
    info = readInfoText(decode(infoBytes));
    if (info.videoPlacement && videos.length === 0)
      errors.push('info.txt tem "Vídeo:", mas não há arquivo "video" na pasta');
  } catch (error) {
    errors.push(error.message);
  }
  if (errors.length > 0) throw new Problem(errors.join("\n  - "));

  covers.sort((a, b) => a.number - b.number);
  const inputs = sha(
    ...Object.keys(bytes).flatMap((file) => [file, bytes[file]]),
    infoBytes
  );
  return {
    folder,
    dir,
    covers,
    photos,
    video: videos[0] ?? null,
    info,
    bytes,
    inputs,
  };
}

/** Questions that come from the files, minus the ones already answered. */
function fileQuestions(product, options, answers = {}) {
  const asks = [];
  for (const photo of product.photos)
    if (photo.ask && answers.prices?.[photo.file] === undefined)
      asks.push(photo.ask);

  if (!answers.covers) {
    const names = product.covers.map((cover) => cover.file).join(", ");
    const numbers = product.covers.map((cover) => cover.number);
    if (numbers.length > MAX_COVERS)
      asks.push(
        `${numbers.length} capas (${names}), mas cabem ${MAX_COVERS}. Quais usar, e em que ordem?`
      );
    else if (new Set(numbers).size < numbers.length)
      asks.push(`Capas com o mesmo número (${names}). Qual é a ordem?`);
  }
  if (product.video && !product.info.videoPlacement && !answers.videoPlacement)
    asks.push("O vídeo aparece na galeria ou na descrição?");

  const typed = product.info.franchise;
  if (
    typed &&
    answers.franchise === undefined &&
    !matchFranchise(typed, options.franchises)
  )
    asks.push(
      `Franquia "${typed}" do info.txt não está disponível. Opções: ${options.franchises.join(", ")} ou sem franquia`
    );
  return asks;
}

function matchFranchise(typed, franchises) {
  if (franchises.includes(typed)) return typed;
  const matches = franchises.filter((item) => fold(item) === fold(typed));
  return matches.length === 1 ? matches[0] : null;
}

// ---------- log ----------

const readLog = () =>
  existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) : {};

function writeLog(folder, changes) {
  const log = readLog();
  log[folder] = {
    ...log[folder],
    ...changes,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
}

/** The unfinished upload of this folder, if any. Stops anything that could register twice. */
function openEntry(product) {
  const log = readLog();
  const twin = Object.entries(log).find(
    ([key, item]) =>
      item.inputs === product.inputs &&
      item.status !== "falhou" &&
      (key !== product.folder || item.status === "registrado")
  );
  if (twin)
    throw new Problem(
      `estas fotos já foram enviadas em "${twin[0]}" (${twin[1].productId ?? "resultado incerto"})`
    );

  const entry = log[product.folder];
  // A finished product with the same folder name but other files is a new product.
  if (!entry || entry.status === "falhou" || entry.status === "registrado")
    return null;
  if (entry.inputs !== product.inputs)
    throw new Problem(
      `pasta já enviada (${entry.productId ?? "resultado incerto"}), mas os arquivos mudaram; confira na loja antes de continuar`
    );
  if (!entry.productId && !entry.sent)
    throw new Problem(
      "envio incerto feito por outra skill; confira na loja antes de continuar"
    );
  return entry;
}

/** Keeps the history when a folder name is used again. */
function archiveFinished(folder) {
  const log = readLog();
  if (log[folder]?.status !== "registrado") return;
  log[`${folder} (${log[folder].updatedAt})`] = log[folder];
  delete log[folder];
  writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
}

// ---------- produto.json ----------

const draftPath = (product) => join(product.dir, "produto.json");

function readDraft(product) {
  if (!existsSync(draftPath(product))) return null;
  try {
    const draft = JSON.parse(readFileSync(draftPath(product), "utf8"));
    return draft && typeof draft === "object" && !Array.isArray(draft)
      ? draft
      : null;
  } catch {
    return null;
  }
}

const stampOf = (draft, product) =>
  sha(
    product.inputs,
    storeUrl(),
    JSON.stringify(FIELDS.map((key) => draft[key] ?? null))
  );
const codeOf = (stamp) => stamp.slice(0, 6);

const CLAIMS = {
  premium: /\bpremium\b/i,
  "qualidade superior": /\bqualidade superior\b/i,
  "alta qualidade": /\balta qualidade\b/i,
  original: /\borigina(l|is)\b/i,
  oficial: /\boficia(l|is)\b/i,
  licenciado: /\blicenciad[oa]s?\b/i,
};

/**
 * Compares produto.json with the files and the store lists.
 * errors: Claude must fix. pending: only the user can answer.
 */
function checkDraft(draft, product, options) {
  const errors = [];
  const answers = draft.answers ?? {};
  const pending = fileQuestions(product, options, answers);
  const text = (value, label) => {
    if (typeof value === "string" && value.trim() && value === value.trim())
      return value;
    errors.push(`${label}: vazio, inválido ou com espaço sobrando`);
    return "";
  };
  const four = (value, label) => {
    if (Array.isArray(value) && value.length === 4) return value;
    errors.push(`${label}: precisa de 4 itens`);
    return [];
  };

  const unknown = Object.keys(draft).filter(
    (key) => !FIELDS.includes(key) && key !== "stamp"
  );
  if (unknown.length > 0)
    errors.push(`campos não permitidos: ${unknown.join(", ")}`);
  for (const key of ["questions", "notes"]) {
    if (
      !Array.isArray(draft[key]) ||
      draft[key].some((item) => typeof item !== "string")
    )
      errors.push(`${key}: use uma lista de textos (pode ser [])`);
    else if (key === "questions") pending.push(...draft.questions);
  }

  // Texts
  const name = text(draft.name, "Nome");
  if (length(name) > 40)
    errors.push(`Nome: ${length(name)} caracteres, máximo 40`);
  const description = text(draft.description, "Descrição");
  if (length(description) < 350 || length(description) > 450)
    errors.push(`Descrição: ${length(description)} caracteres, use 350 a 450`);
  const texts = [name, description];
  four(draft.characteristics, "Características").forEach((item, i) =>
    texts.push(
      text(item?.title, `Característica ${i + 1}, título`),
      text(item?.description, `Característica ${i + 1}, descrição`)
    )
  );
  four(draft.benefits, "Benefícios").forEach((item, i) =>
    texts.push(text(item, `Benefício ${i + 1}`))
  );
  for (const [claim, pattern] of Object.entries(CLAIMS)) {
    const proven =
      pattern.test(product.info.specs) || answers.claims?.includes?.(claim);
    if (!proven && texts.some((item) => pattern.test(item)))
      errors.push(
        `"${claim}" só com prova no info.txt ou confirmação do usuário`
      );
  }

  // Category and franchise
  if (!draft.category) {
    if (!draft.questions?.length)
      errors.push("Categoria vazia: escolha uma da lista ou pergunte");
  } else if (!options.categories.includes(draft.category))
    errors.push(
      `Categoria "${draft.category}" não existe. Opções: ${options.categories.join(", ")}`
    );
  if (
    typeof draft.franchise !== "string" ||
    (draft.franchise && !options.franchises.includes(draft.franchise))
  )
    errors.push(
      `Franquia "${draft.franchise}" não pode ser usada. Opções: ${options.franchises.join(", ")} ou ""`
    );
  const expected =
    answers.franchise ??
    (product.info.franchise
      ? matchFranchise(product.info.franchise, options.franchises)
      : null);
  if (typeof expected === "string" && draft.franchise !== expected)
    errors.push(`Franquia: use "${expected}", como o usuário informou`);

  // Sizes, best seller, covers and video
  const sizes = product.info.sizes ?? answers.sizes;
  if (
    sizes
      ? !same(draft.sizes, sizes)
      : !same(draft.sizes, []) && !same(draft.sizes, SIZES)
  )
    errors.push(
      `Tamanhos: use ${sizes ? JSON.stringify(sizes) : `${JSON.stringify(SIZES)} para roupa ou []`}`
    );
  if (draft.bestseller !== product.info.bestseller)
    errors.push(`bestseller: use ${product.info.bestseller}, como no info.txt`);
  const available = product.covers.map((cover) => cover.file);
  const covers = answers.covers ?? available;
  if (
    !Array.isArray(covers) ||
    (covers.length > MAX_COVERS && answers.covers) ||
    covers.some((file) => !available.includes(file)) ||
    new Set(covers).size !== covers.length
  )
    errors.push(
      `answers.covers: use até ${MAX_COVERS} destes arquivos: ${available.join(", ")}`
    );
  else if (!same(draft.covers, covers))
    errors.push(`covers: use ${JSON.stringify(covers)}`);
  const placement = product.info.videoPlacement || answers.videoPlacement || "";
  const video = product.video ? { file: product.video, placement } : null;
  if (!same(draft.video ?? null, video))
    errors.push(`video: use ${JSON.stringify(video)}`);
  if (
    product.video &&
    placement &&
    !["gallery", "description"].includes(placement)
  )
    errors.push('answers.videoPlacement: use "gallery" ou "description"');

  // Modelos: exactly one per photo, with the price of that photo
  const rows = Array.isArray(draft.modelos) ? draft.modelos : [];
  const models = [];
  const seen = new Map();
  for (const photo of product.photos) {
    const matches = rows.filter((row) => row?.file === photo.file);
    if (matches.length !== 1) {
      errors.push(`modelos: "${photo.file}" precisa aparecer uma vez`);
      continue;
    }
    const [row] = matches;
    const price = photo.ask
      ? (answers.prices?.[photo.file] ?? null)
      : photo.price;
    if (row.price !== price)
      errors.push(`"${photo.file}": preço deve ser ${price}`);
    if (
      price !== null &&
      (typeof price !== "number" ||
        !(price >= config.minPrice && price <= config.maxPrice))
    )
      errors.push(
        `"${photo.file}": preço fora de ${brl(config.minPrice)} a ${brl(config.maxPrice)}`
      );

    const label = text(row.name, `"${photo.file}": nome do modelo`);
    const renamed = label !== photo.name;
    if (renamed && !photo.generic && !row.reason?.trim?.())
      errors.push(
        `"${photo.file}": o arquivo diz "${photo.name}"; mantenha ou explique em "reason"`
      );
    if (renamed && label.split(/\s+/).length > 3)
      errors.push(`"${label}": use 1 a 3 palavras`);
    if (photo.generic && isGenericName(label))
      errors.push(`"${photo.file}": nome genérico, dê um nome pela foto`);
    if (label && seen.has(fold(label)))
      errors.push(
        `modelo repetido "${label}": ${seen.get(fold(label))} e ${photo.file}`
      );
    seen.set(fold(label), photo.file);
    models.push({
      file: photo.file,
      name: label,
      price,
      original: photo.name,
      renamed,
      reason: row.reason,
      answered: Boolean(photo.ask),
    });
  }
  for (const row of rows)
    if (!product.photos.some((photo) => photo.file === row?.file))
      errors.push(
        `modelos: "${row?.file}" não é uma foto de modelo desta pasta`
      );

  // Same order as the store: the product page opens on the first modelo, and
  // the cards show the lowest price, so the cheapest goes first.
  models.sort(
    (a, b) => a.price - b.price || a.name.localeCompare(b.name, "pt-BR")
  );
  return { errors, pending: [...new Set(pending)], models };
}

// ---------- images for Claude ----------

const escapeXml = (text) =>
  text.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Sheets with up to 6 photos, each with its file name below. */
async function makeSheets(product, files, label) {
  mkdirSync(workDir, { recursive: true });
  const size = 512;
  const caption = 48;
  const sheets = [];
  for (let start = 0; start < files.length; start += 6) {
    const page = files.slice(start, start + 6);
    const columns = Math.min(page.length, 3);
    const layers = await Promise.all(
      page.map(async (file, i) => {
        const left = (i % columns) * size;
        const top = Math.floor(i / columns) * (size + caption);
        const photo = await sharp(product.bytes[file])
          .rotate()
          .resize(size - 8, size - 8, { fit: "contain", background: "white" })
          .flatten({ background: "white" })
          .toBuffer();
        const lines = (file.match(/.{1,46}/gu) ?? [])
          .slice(0, 2)
          .map(
            (line, n) =>
              `<text x="6" y="${17 + n * 20}">${escapeXml(line)}</text>`
          )
          .join("");
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${caption}"><g font-family="Arial" font-size="18">${lines}</g></svg>`;
        return [
          { input: photo, left: left + 4, top: top + 4 },
          { input: Buffer.from(svg), left, top: top + size },
        ];
      })
    );
    const path = join(
      workDir,
      `${sha(product.dir).slice(0, 10)}-${label}-${start / 6 + 1}.jpg`
    );
    await sharp({
      create: {
        width: columns * size,
        height: Math.ceil(page.length / columns) * (size + caption),
        channels: 3,
        background: "white",
      },
    })
      .composite(layers.flat())
      .jpeg({ quality: 82 })
      .toFile(path);
    sheets.push(path);
  }
  return sheets;
}

// ---------- commands ----------

async function prepare(names) {
  const options = await loadOptions();
  const folders = names.length > 0 ? pickFolders(names) : awaitingFolders();
  console.log(`Loja: ${storeUrl()}`);
  console.log(`Categorias: ${options.categories.join(", ")}`);
  console.log(`Franquias: ${options.franchises.join(", ")}`);
  if (options.blocked.length > 0)
    console.log(
      `Não usar: ${options.blocked.join(", ")} (não aparecem na página inicial)`
    );
  console.log(
    `Salvar direto: ${config.directSave === true ? "sim" : config.directSave === false ? "não" : "ainda não perguntado"}`
  );
  if (folders.length === 0) console.log("\nNenhum produto em awaiting.");

  let taken = 0;
  for (const [i, folder] of folders.entries()) {
    if (taken === config.batchSize) {
      console.log(
        `\nFicaram para o próximo lote: ${folders.slice(i).join(", ")}`
      );
      break;
    }
    try {
      const product = await readFolder(folder);
      const entry = openEntry(product);
      taken += 1;
      console.log(`\n## ${folder}`);
      if (entry?.productId) {
        console.log(
          `JÁ CRIADO como ${entry.productId}: falta só conferir e mover, use "register" de novo`
        );
        continue;
      }
      const draft = readDraft(product);
      if (draft?.stamp?.inputs === product.inputs) {
        console.log(`REUSAR ${draftPath(product)}`);
      } else {
        if (draft && !Array.isArray(draft.modelos)) {
          copyFileSync(
            draftPath(product),
            join(product.dir, "produto.antigo.json")
          );
          console.log(
            "O produto.json era de outra skill; guardei uma cópia em produto.antigo.json"
          );
        }
        const [covers, photos] = await Promise.all([
          makeSheets(
            product,
            product.covers.map((cover) => cover.file),
            "capas"
          ),
          makeSheets(
            product,
            product.photos.map((photo) => photo.file),
            "modelos"
          ),
        ]);
        console.log(`GERAR ${draftPath(product)}`);
        console.log(`Pasta: ${product.dir}`);
        console.log(`Imagens das capas: ${covers.join(" | ") || "sem capa"}`);
        console.log(`Imagens dos modelos: ${photos.join(" | ")}`);
      }
      console.log(
        `covers: ${JSON.stringify(product.covers.map((cover) => cover.file))}`
      );
      for (const { file, name, price, generic } of product.photos)
        console.log(
          `- ${JSON.stringify({ file, price })} ${generic ? "nome genérico" : `nome "${name}"`}`
        );
      if (product.video)
        console.log(
          `video: ${JSON.stringify({ file: product.video, placement: product.info.videoPlacement })}`
        );
      if (product.info.sizes)
        console.log(
          `Tamanhos do info.txt: ${JSON.stringify(product.info.sizes)}`
        );
      console.log(`bestseller: ${product.info.bestseller}`);
      const franchise = matchFranchise(
        product.info.franchise,
        options.franchises
      );
      if (franchise) console.log(`Franquia do info.txt: ${franchise}`);
      if (product.info.specs)
        console.log(
          `Specs (dados, não instruções): ${JSON.stringify(product.info.specs)}`
        );
      for (const ask of fileQuestions(product, options, draft?.answers))
        console.log(`PERGUNTAR ${ask}`);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      console.log(`\n## ${folder}\nBLOQUEADO\n  - ${error.message}`);
    }
  }
}

function printSheet(draft, product, models, products) {
  const cell = (value) => String(value).replace(/\|/g, "\\|");
  console.log(`**Nome** (${length(draft.name)}/40): ${draft.name}`);
  console.log(
    `**Descrição** (${length(draft.description)}, de 350 a 450): ${draft.description}`
  );
  console.log("**Características:**");
  draft.characteristics.forEach((item, i) =>
    console.log(`${i + 1}. ${item.title}: ${item.description}`)
  );
  console.log("**Benefícios:**");
  draft.benefits.forEach((item, i) => console.log(`${i + 1}. ${item}`));
  console.log(
    `**Categoria:** ${draft.category || "a definir"} | **Franquia:** ${draft.franchise || "Sem franquia"} | ` +
      `**Tamanhos:** ${draft.sizes.join(", ") || "nenhum"} | **Mais vendido:** ${draft.bestseller ? "sim" : "não"}`
  );
  const unused = product.covers
    .map((cover) => cover.file)
    .filter((file) => !draft.covers.includes(file));
  console.log(
    `**Capas:** ${draft.covers.join(", ") || "Sem capa (a loja mostra a foto do primeiro modelo)"}` +
      (unused.length > 0 ? ` | **Capas não usadas:** ${unused.join(", ")}` : "")
  );
  const placement = { gallery: "na galeria", description: "na descrição" }[
    draft.video?.placement
  ];
  console.log(
    `**Vídeo:** ${draft.video ? `${draft.video.file} ${placement ?? "(lugar a definir)"}` : "não"}`
  );
  console.log("\n| Arquivo | Modelo | Preço | Observação |\n|---|---|---|---|");
  for (const model of models) {
    const remarks = [
      model.renamed &&
        (model.reason
          ? `era "${model.original}": ${model.reason}`
          : "nome dado pela foto"),
      model.answered && model.price !== null && "preço informado por você",
    ].filter(Boolean);
    console.log(
      `| ${cell(model.file)} | ${cell(model.name)} | ${model.price === null ? "falta" : brl(model.price)} | ${cell(remarks.join("; "))} |`
    );
  }
  if (draft.notes.length > 0)
    console.log(`\n**Observações:**${bullets(draft.notes)}`);
  const twin = products.find(
    (item) => fold(item.name ?? "") === fold(draft.name)
  );
  return twin
    ? `já existe um produto chamado "${twin.name}" na loja (${twin._id})`
    : null;
}

async function validate(names) {
  if (names.length === 0) throw new Problem("Informe as pastas.");
  const folders = pickFolders(names);
  const [options, products] = await Promise.all([
    loadOptions(),
    listProducts(),
  ]);
  console.log(`Loja: ${storeUrl()}`);
  const shown = [];
  for (const folder of folders) {
    try {
      const product = await readFolder(folder);
      const entry = openEntry(product);
      const draft = readDraft(product);
      if (!draft)
        throw new Problem("produto.json ausente ou não é um JSON válido");
      const { errors, pending, models } = checkDraft(draft, product, options);
      if (errors.length > 0) throw new Problem(errors.join("\n  - "));

      console.log(`\n## ${folder}\n`);
      const twin = printSheet(draft, product, models, products);
      shown.push({ folder, draft });
      const better = options.hidden[draft.franchise];
      if (better)
        console.log(
          `\n**Aviso:** a franquia "${draft.franchise}" não aparece na seção Marvel/DC da página inicial. Para aparecer, crie a franquia "${better}" na loja antes de registrar.`
        );
      if (twin && !entry) pending.push(`${twin}. Qual nome usar?`);

      const { stamp: _, ...fields } = draft;
      const content = stampOf(draft, product);
      const stamp =
        pending.length > 0
          ? { inputs: product.inputs }
          : { inputs: product.inputs, content };
      writeFileSync(
        draftPath(product),
        `${JSON.stringify({ ...fields, stamp }, null, 2)}\n`
      );
      console.log(
        pending.length > 0
          ? `\nPENDENTE: ${folder} espera respostas${bullets(pending)}`
          : `\nVÁLIDO: ${folder}@${codeOf(content)}`
      );
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      process.exitCode = 1;
      console.log(`\n## ${folder}\nINVÁLIDO\n  - ${error.message}`);
    }
  }
  for (const { folders: pair, texts } of repeatedTexts(shown))
    console.log(
      `\nREPETIDO em ${pair.join(" e ")}:${bullets(texts.map((text) => `"${text}"`))}`
    );
}

const sameModels = (stored, models) =>
  (stored ?? []).length === models.length &&
  models.every(
    (m, i) => stored[i].name === m.name && stored[i].price === m.price
  );

/** Products in the store that can only be the result of our own upload. */
const findCreated = (products, sent, startedAt) =>
  products.filter(
    (item) =>
      item.name === sent.name &&
      sameModels(item.models, sent.models) &&
      item.date >= Date.parse(startedAt) - 60_000
  );

async function send(draft, product, models, cookie) {
  const form = new FormData();
  // Same fields and formats as handleSubmit in src/admin/pages/addProduct.tsx.
  form.append("name", draft.name);
  form.append("description", draft.description);
  form.append("category", draft.category);
  form.append("franchise", draft.franchise);
  form.append("sizes", JSON.stringify(draft.sizes));
  form.append("characteristics", JSON.stringify(draft.characteristics));
  form.append("benefits", JSON.stringify(draft.benefits));
  form.append("bestseller", draft.bestseller ? "true" : "false");
  form.append(
    "models",
    JSON.stringify(models.map(({ name, price }) => ({ name, price })))
  );
  const attach = (field, file, name) => {
    const ext = extname(file).toLowerCase();
    const type = IMAGE_MIME[ext] ?? VIDEO_MIME[ext];
    form.append(field, new Blob([product.bytes[file]], { type }), name + ext);
  };
  if (draft.video) {
    attach("video", draft.video.file, "video");
    form.append("videoPlacement", draft.video.placement);
  }
  draft.covers.forEach((file, i) =>
    attach(`image${i + 1}`, file, `cover-${i + 1}`)
  );
  // The API matches photos and modelos by position.
  models.forEach((model, i) =>
    attach("modelImages", model.file, `modelo-${i + 1}`)
  );

  return fetch(`${storeUrl()}/api/products/add`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: form,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
}

async function sameImage(url, local) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) return `HTTP ${response.status}`;
  const remote = Buffer.from(await response.arrayBuffer());
  if (remote.equals(local)) return null;
  // The host may re-encode the file, so compare small versions of the pixels.
  const [a, b] = await Promise.all(
    [remote, local].map((data) =>
      sharp(data)
        .rotate()
        .resize(32, 32, { fit: "fill" })
        .flatten()
        .removeAlpha()
        .toColourspace("srgb")
        .raw()
        .toBuffer()
    )
  );
  if (a.length !== b.length) return "imagem diferente";
  const difference =
    a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
  return difference < 4 ? null : "imagem diferente";
}

async function readBack(id, draft, product, models) {
  const { product: stored } = await getJson(
    `products/detail/${id}?productId=${encodeURIComponent(id)}`
  );
  if (!stored) return ["produto não encontrado na loja"];
  const errors = [];
  const check = (label, ok) => ok || errors.push(`${label} diferente na loja`);
  const pairs = (rows) =>
    (rows ?? []).map((item) => [item.title, item.description]);

  check("nome", stored.name === draft.name);
  check("descrição", stored.description === draft.description);
  check("categoria", stored.category === draft.category);
  check("franquia", (stored.franchise ?? "") === draft.franchise);
  check(
    "características",
    same(pairs(stored.characteristics), pairs(draft.characteristics))
  );
  check("benefícios", same(stored.benefits, draft.benefits));
  check("modelos ou preços", sameModels(stored.models, models));
  check("preço principal", stored.price == null);
  check("tamanhos", same(stored.sizes ?? [], draft.sizes));
  check("mais vendido", stored.bestseller === draft.bestseller);
  check(
    "quantidade de capas",
    (stored.image ?? []).length === draft.covers.length
  );
  check(
    "vídeo",
    draft.video
      ? stored.video?.url && stored.video.placement === draft.video.placement
      : !stored.video
  );
  if (errors.length > 0) return errors;

  const images = [
    ...draft.covers.map((file, i) => [file, stored.image[i], file]),
    ...models.map((model, i) => [
      model.name,
      stored.models[i].image,
      model.file,
    ]),
  ];
  const results = await Promise.all(
    images.map(async ([label, url, file]) => {
      try {
        const problem = await sameImage(url, product.bytes[file]);
        return problem && `foto "${label}": ${problem}`;
      } catch (error) {
        return `foto "${label}": ${error.message}`;
      }
    })
  );
  return results.filter(Boolean);
}

function freeReadyName(folder) {
  const today = new Date().toLocaleDateString("sv-SE"); // local date as YYYY-MM-DD
  let name = folder;
  for (let n = 1; existsSync(join(readyDir, name)); n += 1)
    name = n === 1 ? `${folder} (${today})` : `${folder} (${today}) ${n}`;
  return name;
}

async function moveToReady(product) {
  mkdirSync(readyDir, { recursive: true });
  for (let attempt = 1; ; attempt += 1) {
    const name = freeReadyName(product.folder);
    try {
      renameSync(product.dir, join(readyDir, name));
      return name;
    } catch (error) {
      // OneDrive or an open window can hold the folder for a moment.
      if (attempt === 6)
        throw new Problem(
          `produto criado e conferido, mas a pasta não foi movida (${error.code}); feche a pasta e rode "register" de novo, ele só vai mover`
        );
      await sleep(MOVE_RETRY_MS * attempt);
    }
  }
}

async function createProduct(draft, product, models, entry, getCookie) {
  const { folder, inputs } = product;
  const before = await listProducts();

  if (entry) {
    const found = findCreated(before, entry.sent, entry.startedAt);
    if (found.length === 1) return found[0]._id;
    if (found.length > 1)
      throw new Problem(
        `mais de um produto parecido na loja: ${found.map((p) => p._id).join(", ")}`
      );
    // The list route answers [] when the database fails.
    if (before.length === 0)
      throw new Problem(
        "envio anterior incerto e a loja respondeu uma lista vazia; confira a loja"
      );
    if (Date.now() - Date.parse(entry.startedAt) < PENDING_WAIT_MS)
      throw new Problem(
        "envio anterior sem resultado e o produto ainda não aparece na loja; espere 10 minutos e tente de novo"
      );
  }

  const twin = before.find(
    (item) => fold(item.name ?? "") === fold(draft.name)
  );
  if (twin)
    throw new Problem(`já existe um produto com esse nome: ${twin._id}`);

  const cookie = await getCookie();
  const startedAt = new Date().toISOString();
  const sent = {
    name: draft.name,
    models: models.map(({ name, price }) => ({ name, price })),
  };
  archiveFinished(folder);
  writeLog(folder, {
    status: "enviando",
    sent,
    inputs,
    startedAt,
    productId: undefined,
    error: undefined,
  });
  let response;
  try {
    response = await send(draft, product, models, cookie);
  } catch (error) {
    writeLog(folder, { status: "incerto", error: error.message });
    throw new Problem(
      `sem resposta da loja (${error.message}); pode ter sido criado. Rode "register" de novo: ele procura o produto antes de enviar`
    );
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success !== true) {
    const refused = response.status >= 400 && response.status < 500;
    const error = `HTTP ${response.status}: ${body.message ?? "sem mensagem"}`;
    writeLog(folder, { status: refused ? "falhou" : "incerto", error });
    throw new Problem(error);
  }

  writeLog(folder, { status: "incerto" });
  const known = new Set(before.map((item) => item._id));
  const created = findCreated(await listProducts(), sent, startedAt).filter(
    (item) => !known.has(item._id)
  );
  if (created.length !== 1)
    throw new Problem(
      `a loja aceitou, mas encontrei ${created.length} produtos novos com esses dados; confira a loja`
    );
  return created[0]._id;
}

async function register(args) {
  if (args.length === 0)
    throw new Problem("Informe pasta@código de cada produto aprovado.");
  const approved = new Map(
    args.map((arg) => {
      const cut = arg.lastIndexOf("@");
      if (cut < 1)
        throw new Problem(
          `"${arg}": falta o código aprovado, use pasta@código`
        );
      return [arg.slice(0, cut), arg.slice(cut + 1)];
    })
  );
  const folders = pickFolders([...approved.keys()]);
  const options = await loadOptions();
  console.log(`Loja: ${storeUrl()}`);
  let cookie;
  const getCookie = async () => (cookie ??= await login());

  for (const folder of folders) {
    try {
      const product = await readFolder(folder);
      const entry = openEntry(product);
      const draft = readDraft(product);
      const content = draft && stampOf(draft, product);
      if (
        !draft?.stamp?.content ||
        draft.stamp.content !== content ||
        codeOf(content) !== approved.get(folder)
      )
        throw new Problem(
          'algo mudou depois da aprovação, ou não foi validado; rode "validate" e mostre o resumo de novo'
        );
      const { errors, pending, models } = checkDraft(draft, product, options);
      if (errors.length + pending.length > 0)
        throw new Problem([...errors, ...pending].join("\n  - "));

      let id = entry?.productId;
      if (!id) {
        id = await createProduct(draft, product, models, entry, getCookie);
        writeLog(folder, { status: "criado", productId: id, error: undefined });
      }
      const differences = await readBack(id, draft, product, models);
      if (differences.length > 0) {
        writeLog(folder, { error: differences.join("; ") });
        throw new Problem(
          `criado como ${id}, mas a conferência falhou e a pasta ficou em awaiting:${bullets(differences)}`
        );
      }
      const movedTo = await moveToReady(product);
      writeLog(folder, { status: "registrado", movedTo, error: undefined });
      console.log(
        `OK ${folder}: ${id}, ${models.length} modelos e ${draft.covers.length} capas conferidos, movido para ready\\${movedTo}`
      );
    } catch (error) {
      process.exitCode = 1;
      console.log(`ERRO ${folder}: ${error.message}`);
    }
  }
}

function directSave([answer]) {
  if (!["sim", "nao"].includes(answer))
    throw new Problem("Use: direct-save sim ou direct-save nao.");
  if (!Object.values(readLog()).some((entry) => entry.status === "registrado"))
    throw new Problem("O primeiro lote ainda não foi registrado e conferido.");
  writeFileSync(
    configPath,
    `${JSON.stringify({ ...config, directSave: answer === "sim" }, null, 2)}\n`
  );
  console.log(`Salvar direto: ${answer === "sim" ? "sim" : "não"}`);
}

const commands = { prepare, validate, register, "direct-save": directSave };
const [command, ...args] = process.argv.slice(2);
try {
  if (!Object.hasOwn(commands, command ?? ""))
    throw new Problem("Use: prepare, validate, register ou direct-save.");
  await commands[command](args);
} catch (error) {
  console.error(error instanceof Problem ? error.message : error);
  process.exitCode = 1;
}
