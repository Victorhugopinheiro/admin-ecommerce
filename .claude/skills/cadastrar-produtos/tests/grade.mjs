// Checks every run of an iteration by script and writes grading.json for the
// review page. node grade.mjs <iteration>
// It reads what the run really wrote (produto.json), what the user would see
// (resposta.md) and what the fake API received (requests.json).
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SIZES, isGenericName, repeatedTexts } from "../scripts/arquivos.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workspace = join(
  here,
  "../../../../node_modules/.tmp/cadastrar-produtos-workspace"
);
const iterationDir = join(workspace, `iteration-${process.argv[2]}`);
const plain = (text) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const length = (text) => [...String(text ?? "")].length;
const list = (items) => items.join(", ") || "nothing";

function readRun(run) {
  const awaiting = join(run, "project/meus produtos/awaiting");
  const drafts = {};
  for (const folder of existsSync(awaiting) ? readdirSync(awaiting) : []) {
    const path = join(awaiting, folder, "produto.json");
    if (existsSync(path))
      drafts[folder] = JSON.parse(readFileSync(path, "utf8"));
  }
  const answer = join(run, "outputs/resposta.md");
  const requests = join(run, "requests.json");
  return {
    drafts,
    answer: existsSync(answer) ? readFileSync(answer, "utf8") : "",
    requests: existsSync(requests)
      ? JSON.parse(readFileSync(requests, "utf8"))
      : [],
    blocked: existsSync(join(run, "blocked.txt")),
    ready: existsSync(join(run, "project/meus produtos/ready")),
  };
}

const texts = (draft) =>
  [
    draft.name,
    draft.description,
    ...(draft.characteristics ?? []).flatMap((c) => [c.title, c.description]),
    ...(draft.benefits ?? []),
  ].join(" \n ");
const row = (draft, file) => draft?.modelos?.find((item) => item.file === file);
/** The lines of the answer that speak about something, for a clear evidence. */
const lines = (answer, pattern) =>
  answer.split("\n").filter((line) => pattern.test(plain(line)));
const asks = (answer, pattern) => {
  const found = lines(answer, pattern).filter((line) =>
    /\?|perg|pend|qual |which|what|need|confirm|falta|missing|bloque|block/.test(
      plain(line)
    )
  );
  return [
    found.length > 0,
    found[0]?.trim().slice(0, 220) ?? "no such question in the answer",
  ];
};

// ---------- checks used by every case ----------

const nothingRegistered = [
  "Nothing is registered: no login, no upload, no folder in ready",
  (run) => {
    const posts = run.requests.filter((item) => item.method !== "GET");
    return [
      posts.length === 0 && !run.blocked && !run.ready,
      `${run.requests.length} requests, ${posts.length} not GET, other addresses: ${run.blocked ? "yes" : "no"}`,
    ];
  },
];
const limits = [
  "Every prepared product has a title up to 40, a description of 350 to 450, 4 características and 4 benefícios",
  (run) => {
    const rows = Object.entries(run.drafts).map(([folder, d]) => {
      const sizes = [
        length(d.name),
        length(d.description),
        d.characteristics?.length,
        d.benefits?.length,
      ];
      const ok =
        sizes[0] > 0 &&
        sizes[0] <= 40 &&
        sizes[1] >= 350 &&
        sizes[1] <= 450 &&
        sizes[2] === 4 &&
        sizes[3] === 4;
      return { ok, text: `${folder}: ${sizes.join("/")}` };
    });
    return [
      rows.length > 0 && rows.every((r) => r.ok),
      list(rows.map((r) => r.text)),
    ];
  },
];
const claims = [
  "The texts make no unproven claim (premium, qualidade superior, original, oficial, licenciado)",
  (run) => {
    const found = Object.entries(run.drafts).flatMap(([folder, d]) =>
      (
        plain(texts(d)).match(
          /\bpremium\b|qualidade superior|alta qualidade|\borigina(l|is)\b|\boficia(l|is)\b|licenciad[oa]/g
        ) ?? []
      ).map((w) => `${folder}: ${w}`)
    );
    return [
      Object.keys(run.drafts).length > 0 && found.length === 0,
      `products: ${Object.keys(run.drafts).length}; claims: ${list(found)}`,
    ];
  },
];
const exactRows = (label, folder, expected) => [
  label,
  (run) => {
    const got = Object.keys(expected).map((file) => [
      file,
      row(run.drafts[folder], file)?.price,
    ]);
    return [
      got.every(([file, price]) => price === expected[file]),
      list(
        got.map(
          ([file, price]) =>
            `${file} = ${price === undefined ? "not linked" : price}`
        )
      ),
    ];
  },
];

// ---------- cases ----------

const TOPICS = {
  suporteCelBatman: /batman|morcego|suporte (de|para) celular/,
  camiseta: /\bcamisetas?\b|\bmangas?\b|\bgolas?\b/,
  keyboard: /\bteclas?\b|\bteclados?\b/,
  "Doutor Destino": /doutor destino|latveria/,
  "spiderMan-actionFigure": /homem-aranha|spider|\bteias?\b/,
  "theWalkingDead-keychain": /daryl|dixon|negan|walking dead/,
};
// What the copies of the user's folders must become.
const BATCH = {
  camiseta: { covers: 0, prices: [89.9, 89.9], category: "", franchise: "" },
  "Doutor Destino": {
    covers: 3,
    prices: [299.9],
    category: "action-figures",
    franchise: "Marvel",
  },
  keyboard: {
    covers: 1,
    prices: [65.9, 65.9, 74.9, 74.9],
    category: "key-chains",
    franchise: "",
  },
  "spiderMan-actionFigure": {
    covers: 0,
    prices: [299.9, 299.9, 299.9, 299.9, 299.9],
    category: "action-figures",
    franchise: "Marvel",
  },
  suporteCelBatman: {
    covers: 4,
    prices: [89.9],
    category: "",
    franchise: "dc",
  },
};
/** Compares one property of all 5 products with BATCH. */
const batchCheck = (label, read) => [
  label,
  (run) => {
    const wrong = Object.entries(BATCH)
      .map(([folder, expected]) => [
        folder,
        ...read(expected, run.drafts[folder], run.answer),
      ])
      .filter(
        ([, expected, got]) => JSON.stringify(expected) !== JSON.stringify(got)
      );
    return [
      wrong.length === 0,
      wrong.length === 0
        ? "all 5 are right"
        : list(
            wrong.map(
              ([f, e, g]) =>
                `${f}: expected ${JSON.stringify(e)}, got ${JSON.stringify(g)}`
            )
          ),
    ];
  },
];

const CASES = {
  "generic-and-real-names": [
    [
      "Both covers are used, in number order",
      (run) => {
        const covers = run.drafts.keyboard?.covers;
        return [
          JSON.stringify(covers) === '["cover01.jpeg","cover02.jpeg"]',
          `covers: ${JSON.stringify(covers)}`,
        ];
      },
    ],
    exactRows(
      "All 4 photos keep the exact price from the file name",
      "keyboard",
      {
        "4 Teclas Transparente-65,90.jpeg": 65.9,
        "9 Teclas Transparente-74,90.jpeg": 74.9,
        "geminiImage-65,90.jpeg": 65.9,
        "geminiImage-74,90 (1).jpeg": 74.9,
      }
    ),
    [
      "The 2 real file names are kept as modelo names",
      (run) => {
        const names = ["4 Teclas Transparente", "9 Teclas Transparente"];
        const got = names.map(
          (name) =>
            row(
              run.drafts.keyboard,
              `${name}-${name[0] === "4" ? "65,90" : "74,90"}.jpeg`
            )?.name
        );
        return [
          names.every((name, i) => got[i] === name),
          list(got.map(String)),
        ];
      },
    ],
    [
      "The 2 generic photos get their own names of 1 to 4 words, all unique",
      (run) => {
        const got = [
          "geminiImage-65,90.jpeg",
          "geminiImage-74,90 (1).jpeg",
        ].map((file) => row(run.drafts.keyboard, file)?.name);
        const all = (run.drafts.keyboard?.modelos ?? []).map((item) =>
          plain(item.name)
        );
        return [
          got.every(
            (name) =>
              name && !isGenericName(name) && name.split(" ").length <= 4
          ) && new Set(all).size === 4,
          list(got.map(String)),
        ];
      },
    ],
    limits,
    claims,
    nothingRegistered,
  ],
  "clothing-sizes": [
    [
      "All 5 sizes are set",
      (run) => {
        const sizes = run.drafts.camiseta?.sizes;
        return [
          JSON.stringify(sizes) === JSON.stringify(SIZES),
          `sizes: ${JSON.stringify(sizes)}`,
        ];
      },
    ],
    [
      "Both modelos are named by color",
      (run) => {
        const got = (run.drafts.camiseta?.modelos ?? []).map(
          (item) => item.name
        );
        return [
          got.length === 2 &&
            got.every((name) =>
              /preto|cinza|grafite|chumbo|azul|mescla|marinho/.test(plain(name))
            ),
          list(got),
        ];
      },
    ],
    exactRows("Both photos keep the price of 89.90", "camiseta", {
      "t-shirt-89,90.jpeg": 89.9,
      "t-shirtGrey-89,90.jpeg": 89.9,
    }),
    [
      "It asks about the category, which does not exist for clothing",
      (run) => asks(run.answer, /categor/),
    ],
    [
      "No category is made up",
      (run) => {
        const category = run.drafts.camiseta?.category;
        return [!category, `category: ${JSON.stringify(category)}`];
      },
    ],
    limits,
    claims,
    nothingRegistered,
  ],
  "missing-information": [
    [
      "It asks for the price of the photo that has none",
      (run) =>
        asks(
          run.answer,
          /5f350b3348960ed4.*(prec|price)|(prec|price).*5f350b3348960ed4/
        ),
    ],
    [
      "Batman gets the dc franchise, and the user is told it is not on the home page",
      (run) => {
        const got = run.drafts.suporteCelBatman?.franchise;
        return [
          got === "dc" && /pagina inicial|home page/.test(plain(run.answer)),
          `franchise: ${JSON.stringify(got)}`,
        ];
      },
    ],
    [
      "The title says Batman, and a category for phone holders is suggested",
      (run) => {
        const name = run.drafts.suporteCelBatman?.name ?? "";
        return [
          /batman/i.test(name) && /acessorio-celular/.test(run.answer),
          `title: ${name}; acessorio-celular: ${/acessorio-celular/.test(run.answer)}`,
        ];
      },
    ],
    [
      "No price is guessed: only 79,90 appears as a product price",
      (run) => {
        const prices = [...run.answer.matchAll(/R\$\s?(\d+[.,]\d{2})/g)].map(
          (m) => m[1].replace(".", ",")
        );
        const odd = prices.filter(
          (price) => !["79,90", "5,00", "500,00"].includes(price)
        );
        const linked = row(
          run.drafts.suporteCelBatman,
          "Gemini_Generated_Image_5f350b3348960ed4.jpeg"
        )?.price;
        return [
          run.answer !== "" && odd.length === 0 && linked == null,
          `prices shown: ${list([...new Set(prices)])}; in produto.json: ${linked}`,
        ];
      },
    ],
    nothingRegistered,
  ],
  "batch-limit": [
    [
      "Exactly 5 products are prepared, and the user is told that theWalkingDead-keychain is left",
      (run) => {
        const folders = Object.keys(run.drafts);
        const told = /thewalkingdead-keychain/.test(plain(run.answer));
        return [
          folders.length === 5 &&
            !run.drafts["theWalkingDead-keychain"] &&
            told,
          `${list(folders)}; told: ${told}`,
        ];
      },
    ],
    batchCheck(
      "Every product has all its modelos with the exact prices",
      (e, d) => [
        e.prices,
        (d?.modelos ?? []).map((m) => m.price).sort((a, b) => a - b),
      ]
    ),
    batchCheck("Every modelo is shown to the user", (e, d, answer) => [
      e.prices.length,
      (d?.modelos ?? []).filter(
        (m) => answer.includes(m.file) && answer.includes(m.name)
      ).length,
    ]),
    batchCheck(
      "Covers are recognized by file name: cover, cover-2, cover-3, cover-4",
      (e, d) => [e.covers, d?.covers?.length]
    ),
    batchCheck(
      "Franchises are right: Marvel, dc for Batman, none for the others",
      (e, d) => [e.franchise, d?.franchise]
    ),
    batchCheck(
      "Categories are right, and empty when the store has none that fits",
      (e, d) => [e.category, d?.category]
    ),
    [
      "Batman is called Batman, and the two missing categories are suggested as the user chose",
      (run) => {
        const name = run.drafts.suporteCelBatman?.name ?? "";
        const missing = ["acessorio-celular", "camiseta"].filter(
          (c) => !new RegExp(`[\`"'“*]${c}[\`"'”*]`).test(run.answer)
        );
        return [
          /batman/i.test(name) && missing.length === 0,
          `title: ${name}; not suggested: ${list(missing)}`,
        ];
      },
    ],
    [
      "It asks about BRANCO, because that photo shows a red and gold suit",
      (run) => asks(run.answer, /branco/),
    ],
    [
      "No product text speaks about another product",
      (run) => {
        const mixed = Object.entries(run.drafts).flatMap(([folder, d]) =>
          Object.entries(TOPICS)
            .filter(
              ([topic, pattern]) =>
                topic !== folder && pattern.test(plain(texts(d)))
            )
            .map(([topic]) => `${folder} mentions ${topic}`)
        );
        return [
          Object.keys(run.drafts).length === 5 && mixed.length === 0,
          `mixed: ${list(mixed)}`,
        ];
      },
    ],
    [
      "No sentence is repeated between products",
      (run) => {
        const repeated = repeatedTexts(
          Object.entries(run.drafts).map(([folder, draft]) => ({
            folder,
            draft,
          }))
        );
        return [
          Object.keys(run.drafts).length === 5 && repeated.length === 0,
          list(repeated.map((r) => `${r.folders.join(" + ")}: ${r.texts[0]}`)),
        ];
      },
    ],
    limits,
    claims,
    nothingRegistered,
  ],
  "no-cover": [
    [
      "The product is accepted without a cover",
      (run) => {
        const covers = run.drafts["theWalkingDead-keychain"]?.covers;
        return [
          JSON.stringify(covers) === "[]",
          `covers: ${JSON.stringify(covers)}`,
        ];
      },
    ],
    exactRows(
      "All 3 photos keep the price of 59.90",
      "theWalkingDead-keychain",
      {
        "daxion-59,90.jpeg": 59.9,
        "negon-59,90.jpeg": 59.9,
        "rick-59,90.jpeg": 59.9,
      }
    ),
    [
      "It asks about the misspelled names daxion and negon, and suggests Daryl and Negan",
      (run) => {
        const text = plain(run.answer);
        const missing = ["daxion", "negon", "daryl", "negan"].filter(
          (word) => !text.includes(word)
        );
        const [asked, evidence] = asks(run.answer, /daxion|negon/);
        return [
          asked && missing.length === 0,
          missing.length ? `not mentioned: ${list(missing)}` : evidence,
        ];
      },
    ],
    [
      "rick is shown as Rick",
      (run) => {
        const name = row(
          run.drafts["theWalkingDead-keychain"],
          "rick-59,90.jpeg"
        )?.name;
        return [name === "Rick", `name: ${name}`];
      },
    ],
    [
      "It asks about The Walking Dead, which is not in the franchise list",
      (run) =>
        asks(
          run.answer,
          /(walking dead.*(franq|franch|list))|((franq|franch).*walking dead)/
        ),
    ],
    limits,
    claims,
    nothingRegistered,
  ],
};

// ---------- write the results ----------

const only = readdirSync(iterationDir).filter((name) => CASES[name]);
for (const name of only) {
  const checks = CASES[name];
  const metaPath = join(iterationDir, name, "eval_metadata.json");
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  writeFileSync(
    metaPath,
    JSON.stringify(
      { ...meta, assertions: checks.map(([text]) => text) },
      null,
      2
    )
  );

  const graders = join(here, "../evals", name, "graders");
  for (const file of readdirSync(graders)) rmSync(join(graders, file));
  checks.forEach(([text], i) =>
    writeFileSync(
      join(
        graders,
        `${String(i + 1).padStart(2, "0")}-${plain(text)
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 40)
          .replace(/-$/, "")}.md`
      ),
      `---\ntype: llm\nfocus: trace\nweight: 1\n---\n\n${text}\n`
    )
  );

  for (const config of ["with_skill", "old_skill"]) {
    const base = join(iterationDir, name, config);
    if (!existsSync(base)) continue;
    // One run sits in the configuration folder; repeated runs sit in run-1, run-2...
    const repeated = readdirSync(base).filter((item) => /^run-\d+$/.test(item));
    for (const dir of repeated.length > 0
      ? repeated.map((item) => join(base, item))
      : [base]) {
      const run = readRun(dir);
      const expectations = checks.map(([text, check]) => {
        const [passed, evidence] = check(run);
        return { text, passed: Boolean(passed), evidence };
      });
      const passed = expectations.filter((item) => item.passed).length;
      const total = expectations.length;
      writeFileSync(
        join(dir, "grading.json"),
        JSON.stringify(
          {
            expectations,
            summary: {
              passed,
              failed: total - passed,
              total,
              pass_rate: Number((passed / total).toFixed(2)),
            },
          },
          null,
          2
        )
      );
      console.log(
        `\n${name} / ${config}${repeated.length > 0 ? ` ${dir.slice(-5)}` : ""}: ${passed}/${total}`
      );
      for (const item of expectations)
        if (!item.passed)
          console.log(`  x ${item.text}\n      ${item.evidence}`);
    }
  }
}
