// Builds one isolated project per evaluation run and keeps their fake APIs on.
// node setup-evals.mjs <iteration> [case...]   (stop it when the runs are done)
// "case*3" prepares 3 runs of the same case, in run-1, run-2 and run-3.
//
// <workspace>/iteration-N/<case>/<with_skill|old_skill>/
//   outputs/           what the run writes for the review page
//   project/           copy of the skill, photos, fake .env and run.mjs
//   requests.json      everything the fake API received
//   blocked.txt        only exists if something tried another address
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realApiIsRunning, startFakeApi } from "./fake-api.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const skills = join(here, "../..");
const evals = join(here, "../evals");
const workspace = join(
  skills,
  "../../node_modules/.tmp/cadastrar-produtos-workspace"
);
const [iteration, ...picked] = process.argv.slice(2);
const repeats = new Map(
  picked.map((item) => {
    const [name, times = "1"] = item.split("*");
    return [name, Number(times)];
  })
);

if (!/^\d+$/.test(iteration ?? ""))
  throw new Error("Use: setup-evals.mjs <iteration> [case...]");
if (await realApiIsRunning())
  throw new Error("the real API is running on port 5000; stop it first");

const CONFIGS = {
  with_skill: {
    skill: "cadastrar-produtos",
    script: "scripts/cadastrar.mjs",
    env: "CADASTRAR_CONFIG",
  },
  old_skill: {
    skill: "registrar-produtos",
    script: "registrar.mjs",
    env: "REGISTRAR_CONFIG",
  },
};

const cases = readdirSync(evals).filter(
  (name) => repeats.size === 0 || repeats.has(name)
);
for (const name of cases) {
  const prompt = readFileSync(join(evals, name, "prompt.md"), "utf8")
    .split(/^---$/m)[2]
    .trim();
  const caseDir = join(workspace, `iteration-${iteration}`, name);
  const times = repeats.get(name) ?? 1;
  const runs = Object.entries(CONFIGS).flatMap(([config, settings]) =>
    Array.from({ length: times }, (_, i) => [
      times > 1 ? join(config, `run-${i + 1}`) : config,
      settings,
    ])
  );
  for (const [folder, { skill, script, env }] of runs) {
    // The old skill was retired; it is compared only if its folder is put back.
    if (!existsSync(join(skills, skill))) continue;
    const run = join(caseDir, folder);
    if (existsSync(run)) throw new Error(`already exists: ${run}`);
    const project = join(run, "project");
    const copy = join(project, "skill", skill);
    mkdirSync(join(run, "outputs"), { recursive: true });
    cpSync(join(skills, skill), copy, {
      recursive: true,
      filter: (path) => !/[\\/](evals|tests)$/.test(path),
    });
    cpSync(
      join(evals, name, "files"),
      join(project, "meus produtos/awaiting"),
      { recursive: true }
    );

    const api = await startFakeApi({ logFile: join(run, "requests.json") });
    const fakeEnv = join(project, "fake.env");
    writeFileSync(
      fakeEnv,
      "ADMIN_EMAIL=fake@example.com\nADMIN_PASSWORD=fake-password\n"
    );
    const settings = {
      ...JSON.parse(readFileSync(join(copy, "config.json"), "utf8")),
      base: join(project, "meus produtos"),
      storeUrl: api.url,
      backendEnv: fakeEnv,
      workDir: join(project, "work"),
    };
    writeFileSync(join(copy, "config.json"), JSON.stringify(settings, null, 2));

    // The only way a run starts the script: always guarded, always this copy.
    const runner = join(project, "run.mjs");
    const child = {
      [env]: join(copy, "config.json"),
      GUARD_ORIGIN: api.url,
      GUARD_LOG: join(run, "blocked.txt"),
    };
    writeFileSync(
      runner,
      `import { spawnSync } from "node:child_process";
const { status } = spawnSync(process.execPath, ["--import", ${JSON.stringify(pathToFileURL(join(here, "guard.mjs")).href)}, ${JSON.stringify(join(copy, script))}, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, ...${JSON.stringify(child)} } });
process.exit(status ?? 1);
`
    );
    const doc = join(copy, "SKILL.md");
    const command = `node "${runner.replaceAll("\\", "/")}"`;
    const text = readFileSync(doc, "utf8").replaceAll(
      `node .claude/skills/${skill}/${script}`,
      command
    );
    if (text.includes(`.claude/skills/${skill}`))
      throw new Error(`${skill}: a path still points to the real skill`);
    writeFileSync(doc, text);
  }
  writeFileSync(
    join(caseDir, "eval_metadata.json"),
    JSON.stringify({ eval_name: name, prompt, assertions: [] }, null, 2)
  );
  console.log(`ready: ${caseDir}`);
}
console.log("fake APIs on; stop this process when the runs are done");
