// Run from the admin project root:
//   node --test .claude/skills/cadastrar-produtos/tests/scripts.test.mjs
// Every test has its own folder and its own fake API, so they run side by side.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  isGenericName,
  readImageName,
  readInfoText,
} from "../scripts/arquivos.mjs";
import { realApiIsRunning, startFakeApi } from "./fake-api.mjs";

if (await realApiIsRunning()) {
  console.error(
    "A API real está ligada na porta 5000. Desligue antes de testar."
  );
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "../scripts/cadastrar.mjs");
const guard = pathToFileURL(join(here, "guard.mjs")).href;
const testRoot = join(
  here,
  "../../../../node_modules/.tmp/cadastrar-produtos-tests",
  String(process.pid)
);
const guardLog = join(testRoot, "blocked.txt");
mkdirSync(testRoot, { recursive: true });
after(() => {
  // Read before the cleanup: no test may have tried an address other than the fake API.
  const blocked = existsSync(guardLog) ? readFileSync(guardLog, "utf8") : "";
  rmSync(testRoot, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
  assert.equal(blocked, "", "a test tried to leave the fake API");
});

// ---------- file names and info.txt ----------

describe("section 4 table", () => {
  const rows = [
    ["Pizza-79.90.png", "Pizza", 79.9, false],
    ["geminiImage-59,90.png", "geminiImage", 59.9, true],
    ["geminiImage-59,90 (1).png", "geminiImage", 59.9, true],
    ["4 Teclas Transparente-65,90.jpeg", "4 Teclas Transparente", 65.9, false],
    ["Homem-Aranha-49,90.png", "Homem-Aranha", 49.9, false],
    ["Pizza-59.png", "Pizza", 59, false],
    ["Pizza.png", "Pizza", null, false],
    ["Pizza-1.299.png", "Pizza", null, false],
  ];
  for (const [file, name, price, generic] of rows)
    test(file, () => {
      const read = readImageName(file);
      assert.equal(read.kind, "modelo");
      assert.equal(read.name, name);
      assert.equal(read.price, price);
      assert.equal(Boolean(read.ask), price === null);
      assert.equal(isGenericName(read.name), generic);
    });
});

test("names that are not a price", () => {
  for (const file of [
    "IMG-2025-12-22.png",
    "foto-22-12-2025.png",
    "Homem-Aranha.png",
    "Pizza-.png",
  ])
    assert.equal(readImageName(file).price, null, file);
});

test("cover names", () => {
  for (const [file, number] of [
    ["cover.jpeg", 1],
    ["cover1.png", 1],
    ["cover 01.png", 1],
    ["Cover02.PNG", 2],
    ["cover04 (1).png", 4],
    ["cover-2.jpeg", 2],
    ["cover-03.jpeg", 3],
  ])
    assert.deepEqual(readImageName(file), { kind: "cover", number }, file);
  assert.equal(readImageName("cover01-59,90.png").kind, "error");
  assert.equal(readImageName("cover-59,90.png").kind, "error");
  assert.equal(readImageName("cover-59.png").kind, "error");
  assert.equal(readImageName("cover-2-59,90.png").kind, "error");
});

test("generic names", () => {
  for (const name of [
    "Gemini_Generated_Image_2eae7a1a06a71ef8",
    "ChatGPT Image 22 de dez",
    "image",
    "IMG_2041",
    "20251222",
    "2eae7a1a06a71ef8",
  ])
    assert.equal(isGenericName(name), true, name);
  for (const name of [
    "Pizza",
    "rick",
    "negon",
    "t-shirt",
    "t-shirtGrey",
    "Imagem do Rick",
    "9 Teclas Transparente",
    "Homem-Aranha 2",
    "Spider-Man2099",
    "DoutorDestino",
    "BRANCO",
    "Hobie Brown",
  ])
    assert.equal(isGenericName(name), false, name);
});

test("info.txt", () => {
  const info = readInfoText(
    "Franquia: Marvel\r\nSpecs: PVC\r\n10 cm\r\nTamanhos: m, S\nMais vendido: sim\nVídeo: descrição\n"
  );
  assert.deepEqual(info, {
    franchise: "Marvel",
    specs: "PVC\n10 cm",
    sizes: ["S", "M"],
    bestseller: true,
    videoPlacement: "description",
  });
  assert.equal(readInfoText("").bestseller, false);
  assert.throws(() => readInfoText("Tamanhos: G"));
  assert.throws(() => readInfoText("Preço: 10"));
});

// ---------- helpers ----------

let count = 0;
async function sandbox(settings = {}) {
  const dir = join(testRoot, `t${++count}`);
  const base = join(dir, "meus produtos");
  mkdirSync(join(base, "awaiting"), { recursive: true });
  const api = await startFakeApi();
  writeFileSync(
    join(dir, "fake.env"),
    "ADMIN_EMAIL=fake@example.com\nADMIN_PASSWORD=fake-password\n"
  );
  const config = {
    base,
    storeUrl: api.url,
    backendEnv: join(dir, "fake.env"),
    workDir: join(dir, "work"),
    batchSize: 5,
    minPrice: 5,
    maxPrice: 500,
    franchiseReplacements: { marvel: "Marvel", dc: "DC" },
    directSave: null,
    moveRetryMs: 20,
    uploadTimeoutMs: 1500,
    ...settings,
  };
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify(config));

  const run = (...args) =>
    new Promise((done) => {
      const child = spawn(
        process.execPath,
        ["--import", guard, script, ...args],
        {
          env: {
            ...process.env,
            CADASTRAR_CONFIG: configPath,
            GUARD_ORIGIN: api.url,
            GUARD_LOG: guardLog,
          },
        }
      );
      let out = "";
      child.stdout.on("data", (data) => (out += data));
      child.stderr.on("data", (data) => (out += data));
      child.on("close", (code) => done({ code, out }));
    });

  let hue = 0;
  const photo = async (path) => {
    hue += 67;
    const file = sharp({
      create: {
        width: 60,
        height: 60,
        channels: 3,
        background: `hsl(${hue % 360}, 80%, 45%)`,
      },
    });
    writeFileSync(
      path,
      await (
        path.toLowerCase().endsWith("png") ? file.png() : file.jpeg()
      ).toBuffer()
    );
  };
  const folder = async (name, files, info) => {
    const path = join(base, "awaiting", name);
    mkdirSync(path, { recursive: true });
    for (const file of files) {
      if (file.startsWith("video."))
        writeFileSync(join(path, file), "fake video");
      else await photo(join(path, file));
    }
    if (info) writeFileSync(join(path, "info.txt"), info);
    return path;
  };
  const log = () =>
    JSON.parse(readFileSync(join(base, "registro.json"), "utf8"));
  const inReady = () =>
    existsSync(join(base, "ready")) ? readdirSync(join(base, "ready")) : [];
  return {
    base,
    api,
    run,
    folder,
    photo,
    log,
    inReady,
    configPath,
    awaiting: (name) => join(base, "awaiting", name),
  };
}

const sentence =
  "Leve este chaveiro divertido para todo lugar e deixe suas chaves com a sua cara. ";
function writeDraft(path, changes = {}) {
  const files = readdirSync(path)
    .filter((file) => /\.(png|jpe?g)$/i.test(file))
    .sort();
  const reads = files.map((file) => ({ file, ...readImageName(file) }));
  const draft = {
    name: "Chaveiro de Teste",
    description: sentence.repeat(5).trim(),
    category: "key-chains",
    franchise: "",
    sizes: [],
    bestseller: false,
    covers: reads
      .filter((r) => r.kind === "cover")
      .sort((a, b) => a.number - b.number)
      .map((r) => r.file),
    video: null,
    modelos: reads
      .filter((r) => r.kind === "modelo")
      .map((r) => ({ file: r.file, name: r.name, price: r.price })),
    characteristics: [1, 2, 3, 4].map((n) => ({
      title: `Título ${n}`,
      description: `Descrição ${n}`,
    })),
    benefits: ["Um", "Dois", "Três", "Quatro"],
    questions: [],
    notes: [],
    answers: {},
    ...changes,
  };
  writeFileSync(join(path, "produto.json"), JSON.stringify(draft));
  return draft;
}
const codeIn = (out, name) =>
  out.match(new RegExp(`VÁLIDO: (${name}@[0-9a-f]{6})`))?.[1];

/** One valid product, ready to register. */
async function approved(
  box,
  name = "pizza",
  files = ["cover01.png", "Pizza-79.90.png", "Luta-59,90.png"],
  changes
) {
  const path = await box.folder(name, files);
  writeDraft(path, changes);
  const { out } = await box.run("validate", name);
  const target = codeIn(out, name);
  assert.ok(target, out);
  return target;
}
const it = (name, body, settings) =>
  test(name, async () => {
    const box = await sandbox(settings);
    try {
      await body(box);
    } finally {
      box.api.close();
    }
  });

// ---------- the commands ----------

describe("prepare and validate", { concurrency: 6 }, () => {
  for (const [covers, expected] of [
    [0, "VÁLIDO"],
    [1, "VÁLIDO"],
    [4, "VÁLIDO"],
    [5, "PENDENTE"],
  ])
    it(`${covers} covers`, async (box) => {
      const names = Array.from(
        { length: covers },
        (_, i) => `cover0${i + 1}.png`
      );
      const path = await box.folder("p", [...names, "Pizza-59,90.png"]);
      const prepared = await box.run("prepare");
      assert.match(prepared.out, /GERAR/);
      assert.equal(
        prepared.out.includes("PERGUNTAR"),
        covers === 5,
        prepared.out
      );
      writeDraft(path);
      const { out } = await box.run("validate", "p");
      assert.ok(out.includes(`${expected}: p`), out);
      if (covers === 0) assert.match(out, /Sem capa/);
      if (covers === 5) {
        const chosen = ["cover05.png", "cover01.png"];
        writeDraft(path, { covers: chosen, answers: { covers: chosen } });
        const again = await box.run("validate", "p");
        assert.ok(codeIn(again.out, "p"), again.out);
        assert.match(again.out, /Capas não usadas/);
      }
    });

  it("repeated cover number asks for the order", async (box) => {
    await box.folder("p", ["cover.png", "cover01.png", "Pizza-59,90.png"]);
    assert.match(
      (await box.run("prepare")).out,
      /PERGUNTAR Capas com o mesmo número/
    );
  });

  it("cover with a price and folder without modelos are blocked", async (box) => {
    await box.folder("a", ["cover01-59,90.png", "Pizza-59,90.png"]);
    await box.folder("b", ["cover01.png"]);
    const { out } = await box.run("prepare");
    assert.match(out, /capa não pode ter preço/);
    assert.match(out, /nenhum modelo/);
    assert.doesNotMatch(out, /GERAR/);
  });

  it("missing price: asks, then accepts only the user's answer", async (box) => {
    const path = await box.folder("p", ["Pizza.png", "Luta-59,90.png"]);
    assert.match((await box.run("prepare")).out, /PERGUNTAR "Pizza.png"/);
    writeDraft(path);
    assert.match((await box.run("validate", "p")).out, /PENDENTE/);
    const rows = [
      { file: "Pizza.png", name: "Pizza", price: 49.9 },
      { file: "Luta-59,90.png", name: "Luta", price: 59.9 },
    ];
    writeDraft(path, { modelos: rows });
    assert.match(
      (await box.run("validate", "p")).out,
      /INVÁLIDO[^]*preço deve ser null/
    );
    writeDraft(path, {
      modelos: rows,
      answers: { prices: { "Pizza.png": 49.9 } },
    });
    const { out } = await box.run("validate", "p");
    assert.ok(codeIn(out, "p"), out);
    assert.match(out, /preço informado por você/);
  });

  it("wrong price, unusual price and changed names", async (box) => {
    const path = await box.folder("p", [
      "Pizza-59,90.png",
      "geminiImage-59,90.png",
    ]);
    const rows = (a, b, extra) => ({
      modelos: [
        { file: "Pizza-59,90.png", price: 59.9, ...a },
        { file: "geminiImage-59,90.png", price: 59.9, ...b },
      ],
      ...extra,
    });
    const result = async (changes) => {
      writeDraft(path, changes);
      return (await box.run("validate", "p")).out;
    };
    assert.match(
      await result(rows({ name: "Pizza", price: 58 }, { name: "Luta" })),
      /preço deve ser 59.9/
    );
    assert.match(
      await result(rows({ name: "Pizza" }, { name: "geminiImage" })),
      /nome genérico/
    );
    assert.match(
      await result(rows({ name: "Selfie" }, { name: "Luta" })),
      /mantenha ou explique/
    );
    assert.match(
      await result(rows({ name: "Pizza" }, { name: "pizza" })),
      /modelo repetido/
    );
    assert.match(
      await result(rows({ name: "Pizza" }, { name: "Uma Pose Muito Longa" })),
      /1 a 3 palavras/
    );
    assert.ok(
      codeIn(
        await result(
          rows(
            { name: "Selfie", reason: "confirmado por você" },
            { name: "Luta" }
          )
        ),
        "p"
      )
    );
    await box.folder("caro", ["Pizza-900.png"]);
    assert.match(
      (await box.run("prepare", "caro")).out,
      /BLOQUEADO[^]*preço incomum/
    );
  });

  it("limits, claims, category, franchise and sizes", async (box) => {
    const path = await box.folder("p", ["Pizza-59,90.png"]);
    const result = async (changes) => {
      writeDraft(path, changes);
      return (await box.run("validate", "p")).out;
    };
    const [long, short, claim, category, dc, sizes, clothes, twin, noCategory] =
      [
        await result({ name: "x".repeat(41) }),
        await result({ description: "curta" }),
        await result({ benefits: ["Acabamento premium", "b", "c", "d"] }),
        await result({ category: "roupas" }),
        await result({ franchise: "marvel" }),
        await result({ sizes: ["M"] }),
        await result({ sizes: ["S", "M", "L", "XL", "XXL"] }),
        await result({ name: "porta chave coruja - harry potter" }),
        await result({ category: "", questions: ["Qual categoria?"] }),
      ];
    assert.match(long, /máximo 40/);
    assert.match(short, /use 350 a 450/);
    assert.match(claim, /"premium" só com prova/);
    assert.match(category, /não existe/);
    assert.match(dc, /não pode ser usada/);
    assert.match(sizes, /Tamanhos: use/);
    assert.ok(codeIn(clothes, "p"), clothes);
    assert.match(twin, /PENDENTE[^]*já existe um produto/);
    assert.match(noCategory, /PENDENTE[^]*Qual categoria/);
  });

  it("info.txt decides franchise, sizes, best seller and video", async (box) => {
    const info =
      "Franquia: marvel\nTamanhos: S, M\nMais vendido: sim\nVídeo: galeria\nSpecs: acabamento premium";
    const path = await box.folder("p", ["Pizza-59,90.png", "video.mp4"], info);
    const { out } = await box.run("prepare");
    assert.match(out, /Franquia do info.txt: Marvel\n/);
    writeDraft(path);
    const wrong = (await box.run("validate", "p")).out;
    for (const part of [
      /Franquia: use "Marvel"/,
      /Tamanhos: use \["S","M"\]/,
      /bestseller: use true/,
      /video: use/,
    ])
      assert.match(wrong, part);
    writeDraft(path, {
      franchise: "Marvel",
      sizes: ["S", "M"],
      bestseller: true,
      video: { file: "video.mp4", placement: "gallery" },
      benefits: ["Premium", "b", "c", "d"],
    });
    const right = await box.run("validate", "p");
    assert.ok(codeIn(right.out, "p"), right.out);
  });

  it("dc is used, with a warning, until DC exists", async (box) => {
    const path = await box.folder("p", ["Pizza-59,90.png"], "Franquia: DC");
    assert.match((await box.run("prepare")).out, /Franquia do info.txt: dc\n/);
    writeDraft(path, { franchise: "dc" });
    const now = await box.run("validate", "p");
    assert.ok(codeIn(now.out, "p"), now.out);
    assert.match(now.out, /crie a franquia "DC"/);
    box.api.state.franchises.push("DC");
    assert.match((await box.run("validate", "p")).out, /use "DC"/);
    writeDraft(path, { franchise: "DC" });
    const later = await box.run("validate", "p");
    assert.ok(codeIn(later.out, "p"), later.out);
    assert.doesNotMatch(later.out, /Aviso/);
  });

  it("the first letter of a file name becomes a capital", async (box) => {
    const path = await box.folder("p", ["rick-59,90.png"]);
    assert.match((await box.run("prepare")).out, /nome "Rick"/);
    writeDraft(path, {
      modelos: [{ file: "rick-59,90.png", name: "Rick", price: 59.9 }],
    });
    const { out } = await box.run("validate", "p");
    assert.ok(codeIn(out, "p"), out);
    assert.doesNotMatch(out, /era "/);
  });

  it("points out sentences repeated between products", async (box) => {
    writeDraft(await box.folder("a", ["Pizza-59,90.png"]), {
      name: "A",
      benefits: [
        "Perfeito para fãs de The Walking Dead e colecionadores",
        "x",
        "y",
        "z",
      ],
    });
    writeDraft(await box.folder("b", ["Pizza-59,90.png"]), {
      name: "B",
      description:
        `${"Coloque teclas coloridas na mochila e mostre seu amor por jogos antigos. ".repeat(5)}`.trim(),
      benefits: [
        "Perfeito para fãs de The Walking Dead e para colecionadores",
        "x",
        "y",
        "z",
      ],
    });
    const { out } = await box.run("validate", "a", "b");
    assert.equal(out.match(/REPETIDO em a e b/g)?.length, 1, out);
    assert.doesNotMatch((await box.run("validate", "a")).out, /REPETIDO/);
  });

  it("unknown franchise and a video without a place are questions", async (box) => {
    await box.folder("p", ["Pizza-59,90.png", "video.mp4"], "Franquia: Disney");
    const { out } = await box.run("prepare");
    assert.match(out, /PERGUNTAR Franquia "Disney"/);
    assert.match(out, /PERGUNTAR O vídeo aparece/);
    assert.match(out, /Não usar: marvel \(/);
  });

  it("takes 5 folders and leaves the 6th", async (box) => {
    for (const name of ["a", "b", "c", "d", "e", "f"])
      await box.folder(name, ["Pizza-59,90.png"]);
    const { out } = await box.run("prepare");
    assert.equal(out.match(/GERAR/g).length, 5);
    assert.match(out, /próximo lote: f/);
  });

  it(
    "finds the real Documentos folder",
    async (box) => {
      const { out } = await box.run("prepare");
      assert.match(out, /pasta-que-nao-existe[\\/]awaiting/);
      assert.doesNotMatch(out, /^pasta-que/m);
      assert.match(out, /[A-Z]:\\/);
    },
    { base: "pasta-que-nao-existe" }
  );

  it("keeps a copy of the old skill's produto.json", async (box) => {
    const path = await box.folder("p", ["Pizza-59,90.png"]);
    writeFileSync(
      join(path, "produto.json"),
      '{"name":"antigo","stamp":{"inputs":"x"}}'
    );
    assert.match((await box.run("prepare")).out, /GERAR/);
    assert.match(
      readFileSync(join(path, "produto.antigo.json"), "utf8"),
      /antigo/
    );
  });
});

describe("register", { concurrency: 6 }, () => {
  it("success: sends the form's format, checks and moves", async (box) => {
    const path = await box.folder(
      "p",
      [
        "cover02.png",
        "cover01.png",
        "Pizza-79.90.png",
        "Luta-59,90.png",
        "video.mp4",
      ],
      "Mais vendido: sim\nVídeo: descrição"
    );
    writeDraft(path, {
      bestseller: true,
      sizes: ["S", "M", "L", "XL", "XXL"],
      franchise: "Marvel",
      video: { file: "video.mp4", placement: "description" },
    });
    const target = codeIn((await box.run("validate", "p")).out, "p");
    const { code, out } = await box.run("register", target);
    assert.equal(code, 0, out);
    const add = box.api.state.requests.find(
      (item) => item.path === "/api/products/add"
    );
    assert.deepEqual(
      add.files.map((file) => file.field),
      ["video", "image1", "image2", "modelImages", "modelImages"]
    );
    assert.equal(add.files[0].type, "video/mp4");
    assert.deepEqual(JSON.parse(add.fields.models), [
      { name: "Luta", price: 59.9 },
      { name: "Pizza", price: 79.9 },
    ]);
    assert.equal(add.fields.sizes, '["S","M","L","XL","XXL"]');
    assert.equal(add.fields.bestseller, "true");
    assert.equal(add.fields.videoPlacement, "description");
    assert.equal(add.fields.price, undefined);
    // Questions, notes and answers are for the user and never reach the store.
    assert.deepEqual(Object.keys(add.fields).sort(), [
      "benefits",
      "bestseller",
      "category",
      "characteristics",
      "description",
      "franchise",
      "models",
      "name",
      "sizes",
      "videoPlacement",
    ]);
    assert.deepEqual(box.inReady(), ["p"]);
    assert.equal(box.log().p.status, "registrado");
  });

  it("no cover: registers only the modelos", async (box) => {
    const target = await approved(box, "p", ["Pizza-79.90.png"]);
    assert.equal((await box.run("register", target)).code, 0);
    const add = box.api.state.requests.find(
      (item) => item.path === "/api/products/add"
    );
    assert.deepEqual(
      add.files.map((file) => file.field),
      ["modelImages"]
    );
    assert.deepEqual(box.inReady(), ["p"]);
  });

  it("refused product: nothing moves, can be sent again", async (box) => {
    const target = await approved(box);
    box.api.state.mode = "refuse";
    const { code, out } = await box.run("register", target);
    assert.equal(code, 1);
    assert.match(out, /Franquia inválida/);
    assert.deepEqual(box.inReady(), []);
    assert.equal(box.log().pizza.status, "falhou");
    box.api.state.mode = "ok";
    assert.equal((await box.run("register", target)).code, 0);
  });

  it("timeout after saving: finds the product, never sends twice", async (box) => {
    const target = await approved(box);
    box.api.state.mode = "saved-no-answer";
    assert.match((await box.run("register", target)).out, /sem resposta/);
    assert.deepEqual(box.inReady(), []);
    box.api.state.mode = "ok";
    const again = await box.run("register", target);
    assert.equal(again.code, 0, again.out);
    assert.equal(box.api.adds(), 1);
    assert.deepEqual(box.inReady(), ["pizza"]);
  });

  it("timeout, then the modelo name changes: still finds the product", async (box) => {
    const target = await approved(box, "p", ["geminiImage-59,90.png"], {
      modelos: [{ file: "geminiImage-59,90.png", name: "Luta", price: 59.9 }],
    });
    box.api.state.mode = "saved-no-answer";
    await box.run("register", target);
    box.api.state.mode = "ok";
    writeDraft(box.awaiting("p"), {
      modelos: [{ file: "geminiImage-59,90.png", name: "Selfie", price: 59.9 }],
    });
    const next = codeIn((await box.run("validate", "p")).out, "p");
    const { out } = await box.run("register", next);
    assert.match(out, /conferência falhou[^]*modelos/);
    assert.equal(box.api.adds(), 1);
    assert.deepEqual(box.inReady(), []);
  });

  it("timeout without saving: waits before sending again", async (box) => {
    const target = await approved(box);
    box.api.state.mode = "lost-no-answer";
    await box.run("register", target);
    box.api.state.mode = "ok";
    assert.match((await box.run("register", target)).out, /espere 10 minutos/);
    assert.equal(box.api.adds(), 1);
    box.api.state.mode = "empty-list";
    assert.match((await box.run("register", target)).out, /lista vazia/);
    assert.equal(box.api.adds(), 1);
  });

  it("error 500 counts as uncertain", async (box) => {
    const target = await approved(box);
    box.api.state.mode = "error500";
    await box.run("register", target);
    assert.equal(box.log().pizza.status, "incerto");
    assert.deepEqual(box.inReady(), []);
  });

  for (const mode of ["wrong-price", "wrong-photo"])
    it(`${mode} in the store: reports it, does not move or resend`, async (box) => {
      const target = await approved(box);
      box.api.state.mode = mode;
      const first = await box.run("register", target);
      assert.equal(first.code, 1, first.out);
      assert.deepEqual(box.inReady(), []);
      const second = await box.run("register", target);
      assert.equal(second.code, 1);
      assert.equal(box.api.state.products.length, 3);
      assert.deepEqual(box.inReady(), []);
    });

  it("locked folder: product stays registered once and moves later", async (box) => {
    const target = await approved(box);
    // Windows does not rename a folder that is another program's current folder.
    const holder = spawn(
      process.execPath,
      ["-e", "console.log(1);setInterval(()=>{},1000)"],
      { cwd: box.awaiting("pizza") }
    );
    await new Promise((done) => holder.stdout.once("data", done));
    const first = await box.run("register", target);
    holder.kill();
    await new Promise((done) => holder.once("close", done));
    assert.match(first.out, /pasta não foi movida/);
    assert.deepEqual(box.inReady(), []);
    const second = await box.run("register", target);
    assert.equal(second.code, 0, second.out);
    assert.equal(box.api.adds(), 1);
    assert.deepEqual(box.inReady(), ["pizza"]);
  });

  it("a change after approval needs a new approval", async (box) => {
    const target = await approved(box);
    const file = join(box.awaiting("pizza"), "produto.json");
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace("Um", "Outro"));
    assert.match(
      (await box.run("register", target)).out,
      /mudou depois da aprovação/
    );
    await box.run("validate", "pizza");
    assert.match(
      (await box.run("register", target)).out,
      /mudou depois da aprovação/
    );
    writeFileSync(file, original);
    await box.photo(join(box.awaiting("pizza"), "Pizza-79.90.png"));
    assert.match(
      (await box.run("register", target)).out,
      /mudou depois da aprovação/
    );
    assert.match((await box.run("register", "pizza")).out, /falta o código/);
    assert.equal(box.api.adds(), 0);
  });

  it("an open question cannot be registered", async (box) => {
    const path = await box.folder("p", ["Pizza-59,90.png"]);
    writeDraft(path, { questions: ["O chaveiro acende?"] });
    await box.run("validate", "p");
    assert.match((await box.run("register", "p@abcdef")).out, /ERRO/);
    assert.equal(box.api.adds(), 0);
  });

  it("same folder name again: new product gets the date, same photos are refused", async (box) => {
    await box.run("register", await approved(box));
    const target = await approved(
      box,
      "pizza",
      ["Pizza-79.90.png", "Selfie-59,90.png", "Jornal-59,90.png"],
      { name: "Outro Chaveiro" }
    );
    const second = await box.run("register", target);
    assert.equal(second.code, 0, second.out);
    assert.equal(box.inReady().length, 2);
    assert.ok(
      box.inReady().some((name) => /^pizza \(\d{4}-\d{2}-\d{2}\)$/.test(name))
    );
    assert.equal(Object.keys(box.log()).length, 2);

    const path = await box.folder("copia", []);
    const source = join(box.base, "ready", "pizza");
    for (const file of readdirSync(source))
      writeFileSync(join(path, file), readFileSync(join(source, file)));
    assert.match((await box.run("prepare")).out, /já foram enviadas/);
    assert.equal(box.api.adds(), 2);
  });

  it("direct-save only after a finished batch", async (box) => {
    assert.match((await box.run("direct-save", "sim")).out, /primeiro lote/);
    await box.run("register", await approved(box));
    assert.equal((await box.run("direct-save", "sim")).code, 0);
    assert.equal(
      JSON.parse(readFileSync(box.configPath, "utf8")).directSave,
      true
    );
  });
});

test("the guard blocks every address except the fake API", async () => {
  const log = join(testRoot, "guard-test.txt");
  const code = `
    const out = [];
    for (const url of ["http://localhost:5000/api/products/list", "https://api.cloudinary.com/"])
      await fetch(url).catch((e) => out.push(e.message));
    try { require("node:net").connect(27017, "example.mongodb.net"); } catch (e) { out.push(e.message); }
    console.log(out.join("|"));`;
  const out = await new Promise((done) => {
    const child = spawn(
      process.execPath,
      ["--import", guard, "-e", `(async()=>{${code}})()`],
      {
        env: {
          ...process.env,
          GUARD_ORIGIN: "http://127.0.0.1:1",
          GUARD_LOG: log,
        },
      }
    );
    let text = "";
    child.stdout.on("data", (data) => (text += data));
    child.on("close", () => done(text));
  });
  assert.equal(out.match(/guard: blocked/g)?.length, 3, out);
});
