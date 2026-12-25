// Loaded with `node --import`: lets a script talk only to the fake API.
// Any other address is written to GUARD_LOG and refused.
import { appendFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";

const allowed = new URL(process.env.GUARD_ORIGIN);
if (allowed.port === "5000") throw new Error("guard: 5000 is the real API");

function refuse(target) {
  if (process.env.GUARD_LOG)
    appendFileSync(process.env.GUARD_LOG, `${target}\n`);
  throw new Error(`guard: blocked ${target}`);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url
  );
  if (url.origin !== allowed.origin) refuse(url.origin);
  return realFetch(input, { ...init, redirect: "error" });
};

// Second lock, for anything that does not use fetch (a database driver, for example).
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options && typeof options === "object" && options.path)
    return realConnect.apply(this, args);
  const port = String(typeof options === "object" ? options?.port : options);
  const host =
    typeof options === "object"
      ? (options?.host ?? "localhost")
      : (args[1] ?? "localhost");
  if (port !== allowed.port || host !== allowed.hostname)
    refuse(`${host}:${port}`);
  return realConnect.apply(this, args);
};
tls.connect = () => refuse("tls");
