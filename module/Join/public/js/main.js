import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createShelf } from "./shelf.js";
import { startApi } from "./apiServer.js";
const DEFAULT_HOST = "127.0.0.1";
function flag(argv, key) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === `--${key}`) return argv[i + 1];
    if (a.startsWith(`--${key}=`)) return a.slice(key.length + 3);
  }
  return void 0;
}
const HERE = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
function nodeRefFromDisk() {
  for (const p of ["C:/AI/hydra-local/module/Menu/data/node.json", "C:/AI/hydra-local/module/Core/data/node.json"]) {
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (j.ref) return String(j.ref).toLowerCase();
    } catch {
    }
  }
  return "local";
}
async function main(argv = process.argv.slice(2), env = process.env) {
  const opts = {
    shelfRoot: flag(argv, "shelf") ?? env.JOIN_SHELF_ROOT ?? path.resolve(HERE, ".."),
    port: Number(flag(argv, "port") ?? env.JOIN_PORT ?? 8131),
    host: flag(argv, "host") ?? env.JOIN_HOST ?? DEFAULT_HOST,
    token: flag(argv, "token") ?? env.JOIN_TOKEN,
    dry: (flag(argv, "dry") ?? "") === "true" || env.JOIN_DRY === "1",
    stateUrl: flag(argv, "state") ?? env.JOIN_STATE_URL ?? "http://127.0.0.1:8127",
    nodeRef: flag(argv, "node-ref") ?? env.HYDRA_REF ?? nodeRefFromDisk()
  };
  const shelf = createShelf({
    shelfRoot: opts.shelfRoot,
    pwUrl: env.JOIN_PW_URL ?? "http://127.0.0.1:8125",
    servicesUrl: env.JOIN_SERVICES_URL ?? "http://127.0.0.1:8128",
    dry: opts.dry
  });
  const { port } = await startApi({
    shelf,
    port: opts.port,
    host: opts.host ?? DEFAULT_HOST,
    ...opts.token ? { token: opts.token } : {},
    publicRoot: path.join(HERE, "public"),
    // gate 3: the membership is published at the node rung, so readers scan state
    state: { stateUrl: opts.stateUrl, ref: opts.nodeRef }
  });
  const decls = shelf.declarations();
  console.log(shelf.describe());
  console.log(`  shelf       ${opts.shelfRoot}`);
  console.log(`  modules     ${decls.length} (${decls.filter((d) => d.missing.length === 0).length} fully declared)`);
  console.log(`  wired@boot  ${decls.filter((d) => d.wiredAtBoot).map((d) => d.name).join(", ") || "(none declared)"}`);
  console.log(`  door        http://${opts.host}:${port}/`);
  console.log(`  agent door  POST http://${opts.host}:${port}/mcp`);
  console.log(`  resolve     http://${opts.host}:${port}/api/resolve/State`);
  console.log(`  state       node_state.join.members -> ${opts.stateUrl} (ref ${opts.nodeRef})`);
  if (opts.dry) console.log("  DRY         Join will not start anything (--dry)");
  console.log("  close this window to stop it.");
  const shutdown = () => {
    process.exitCode = 0;
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/").replace(/^\/+/, "")}`) {
  void main();
}
export {
  main
};
//# sourceMappingURL=main.js.map
