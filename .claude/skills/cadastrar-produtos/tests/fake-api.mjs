// A stand-in for the store API. It keeps everything in memory and records every
// request, so tests never touch the real store.
// Alone: node fake-api.mjs <port> <requests.json>
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";

export const CATEGORIES = ["action-figures", "key-chains"];
export const FRANCHISES = ["Marvel", "GTAVI", "dc", "HarryPotter", "marvel"];
const EXISTING = [
  "Porta Chave Coruja - Harry Potter",
  "Action Figure Homem-Aranha",
];

/** True when something answers on the real API's port. */
export async function realApiIsRunning() {
  const tryHost = (host) =>
    new Promise((done) => {
      const socket = connect({ port: 5000, host, timeout: 1500 });
      const end = (value) => {
        socket.destroy();
        done(value);
      };
      socket.on("connect", () => end(true));
      socket.on("error", () => end(false));
      socket.on("timeout", () => end(false));
    });
  return (await Promise.all(["127.0.0.1", "::1"].map(tryHost))).some(Boolean);
}

/**
 * mode: ok | refuse | error500 | saved-no-answer | lost-no-answer |
 *       wrong-price | wrong-photo | empty-list
 */
export async function startFakeApi({ port = 0, logFile } = {}) {
  const state = {
    mode: "ok",
    requests: [],
    images: new Map(),
    categories: [...CATEGORIES],
    franchises: [...FRANCHISES],
    products: EXISTING.map((name) => ({
      _id: randomBytes(12).toString("hex"),
      name,
      models: [],
      date: Date.now() - 1e9,
    })),
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fake");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const record = { method: req.method, path: url.pathname };
    state.requests.push(record);
    const saveLog = () =>
      logFile &&
      writeFileSync(logFile, JSON.stringify(state.requests, null, 2));
    const json = (status, data, headers = {}) => {
      saveLog();
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(data));
    };

    const types = (list) => list.map((type) => ({ type }));
    if (url.pathname === "/api/categories/list")
      return json(200, { success: true, categories: types(state.categories) });
    if (url.pathname === "/api/franchises/list")
      return json(200, { success: true, franchises: types(state.franchises) });
    if (url.pathname === "/api/products/list")
      return json(200, {
        success: true,
        products: state.mode === "empty-list" ? [] : state.products,
      });
    if (url.pathname.startsWith("/api/products/detail/")) {
      const product = state.products.find(
        (item) => item._id === url.searchParams.get("productId")
      );
      return json(
        200,
        product ? { success: true, product } : { success: false }
      );
    }
    if (url.pathname.startsWith("/img/")) {
      const image = state.images.get(url.pathname);
      res.writeHead(image ? 200 : 404);
      return res.end(image);
    }
    if (url.pathname === "/api/users/admin" && req.method === "POST") {
      const { email, password } = JSON.parse(body);
      const ok = email === "fake@example.com" && password === "fake-password";
      return json(
        ok ? 200 : 401,
        { success: ok },
        ok ? { "Set-Cookie": "authToken=fake; Path=/" } : {}
      );
    }
    if (url.pathname === "/api/products/add" && req.method === "POST") {
      if (req.headers.cookie !== "authToken=fake")
        return json(401, { message: "sem login" });
      const form = await new Response(body, {
        headers: { "Content-Type": req.headers["content-type"] },
      }).formData();
      record.fields = Object.fromEntries(
        [...form.entries()].filter(([, value]) => typeof value === "string")
      );
      record.files = [...form.entries()]
        .filter(([, value]) => typeof value !== "string")
        .map(([field, file]) => ({
          field,
          name: file.name,
          type: file.type,
          size: file.size,
        }));

      if (state.mode === "refuse")
        return json(400, { success: false, message: "Franquia inválida" });
      if (state.mode === "error500")
        return json(500, { success: false, message: "Erro interno" });
      if (state.mode === "lost-no-answer") return saveLog();

      const host = `http://${req.headers.host}`;
      const store = async (file) => {
        const path = `/img/${randomBytes(6).toString("hex")}`;
        state.images.set(path, Buffer.from(await file.arrayBuffer()));
        return host + path;
      };
      const image = [];
      for (const n of [1, 2, 3, 4])
        if (form.get(`image${n}`))
          image.push(await store(form.get(`image${n}`)));
      const photos = await Promise.all(form.getAll("modelImages").map(store));
      const drafts = JSON.parse(form.get("models"));
      if (photos.length !== drafts.length)
        return json(400, {
          success: false,
          message: "Cada modelo precisa de uma foto",
        });
      const models = drafts.map((item, i) => ({ ...item, image: photos[i] }));
      if (state.mode === "wrong-price") models[0].price += 1;
      if (state.mode === "wrong-photo") models[0].image = models.at(-1).image;
      const text = (key) => form.get(key);
      state.products.push({
        _id: randomBytes(12).toString("hex"),
        name: text("name"),
        description: text("description"),
        category: text("category"),
        ...(text("franchise") && { franchise: text("franchise") }),
        sizes: JSON.parse(text("sizes")),
        bestseller: text("bestseller") === "true",
        characteristics: JSON.parse(text("characteristics")),
        benefits: JSON.parse(text("benefits")),
        image,
        models,
        ...(form.get("video") && {
          video: {
            url: await store(form.get("video")),
            placement: text("videoPlacement"),
          },
        }),
        date: Date.now(),
      });
      if (state.mode === "saved-no-answer") return saveLog();
      return json(200, {
        success: true,
        message: "Produto adicionado com sucesso",
      });
    }
    return json(404, { message: "rota desconhecida" });
  });

  await new Promise((done, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", done)
  );
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    adds: () =>
      state.requests.filter((item) => item.path === "/api/products/add").length,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [port, logFile] = process.argv.slice(2);
  if (Number(port) === 5000) throw new Error("5000 is the real API");
  if (await realApiIsRunning())
    throw new Error("the real API is running on port 5000; stop it first");
  const api = await startFakeApi({ port: Number(port), logFile });
  console.log(`fake API on ${api.url}`);
}
