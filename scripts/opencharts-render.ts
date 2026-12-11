/**
 * Command-line client of the render service.
 *
 *   pnpm oc:render --exchange binance --par BTCUSDT --tf 4h --salida /tmp/oc
 *     → /tmp/oc/BTCUSDT_4h.png + /tmp/oc/BTCUSDT_4h.json
 *
 * Uses the running service (OC_RENDER_URL, default http://127.0.0.1:7420). If
 * it is not running, starts one in-process on a free port for this call only
 * (slower: Chromium launches each time). `pnpm oc:build` must have run once.
 *
 * Options (same names as capturar.py where they overlap):
 *   --exchange --par --tf          required. tf in ccxt names: 1m = minute, 1M = month (1S/W = week)
 *   --velas N                      visible bars (300)
 *   --mercado auto|spot|futuros    --simbolo <ccxt symbol>   --hasta "YYYY-MM-DD HH:MM"   --sesion auto|24h
 *   --ancho 2460 --alto 1425 --tema dark|light
 *   --indicadores EMA,EMA2,SQZMOM,DMI   --plugins volume-profile
 *   --perfil N                     volume profile over the last N bars (260)
 *   --sin-intrabar                 profile from the chart bars, not the finer intrabar ones
 *   --salida DIR  --nombre STEM    where to write STEM.png / STEM.json (cwd, PAR_TF)
 *   --solo-datos                   numbers only (POST /datos), no image
 *   --json                         also print the JSON (without the base64 image) to stdout
 *   --url URL  --token TOKEN       service address / X-OC-Token (env OC_RENDER_URL, OC_RENDER_TOKEN)
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { startService, type RenderRequest } from "../server/render-service.ts";

const { values: a } = parseArgs({
  options: {
    exchange: { type: "string" },
    par: { type: "string" },
    tf: { type: "string" },
    velas: { type: "string" },
    mercado: { type: "string" },
    simbolo: { type: "string" },
    hasta: { type: "string" },
    sesion: { type: "string" },
    ancho: { type: "string" },
    alto: { type: "string" },
    tema: { type: "string" },
    indicadores: { type: "string" },
    plugins: { type: "string" },
    perfil: { type: "string" },
    "sin-intrabar": { type: "boolean", default: false },
    salida: { type: "string" },
    nombre: { type: "string" },
    "solo-datos": { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    url: { type: "string" },
    token: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
});

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

if (a.help) {
  const src = fs.readFileSync(new URL(import.meta.url), "utf8");
  process.stdout.write(src.slice(src.indexOf("/**") + 3, src.indexOf("*/")).replace(/^ \* ?/gm, "") + "\n");
  process.exit(0);
}
if (!a.exchange || !a.par || !a.tf) die("--exchange, --par and --tf are required (--help)");

const num = (v: string | undefined) => (v == null ? undefined : Number(v));
const body: RenderRequest = {
  exchange: a.exchange,
  par: a.par,
  tf: a.tf,
  velas: num(a.velas),
  mercado: a.mercado as RenderRequest["mercado"],
  simbolo: a.simbolo,
  hasta: a.hasta,
  sesion: a.sesion as RenderRequest["sesion"],
  ancho: num(a.ancho),
  alto: num(a.alto),
  tema: a.tema as RenderRequest["tema"],
  indicadores: a.indicadores?.split(","),
  plugins: a.plugins?.split(","),
  perfil: num(a.perfil),
  perfil_intrabar: a["sin-intrabar"] ? false : undefined,
};
const route = a["solo-datos"] ? "/datos" : "/render";
const baseUrl = (a.url ?? process.env.OC_RENDER_URL ?? "http://127.0.0.1:7420").replace(/\/$/, "");
const token = a.token ?? process.env.OC_RENDER_TOKEN;

async function viaService(): Promise<Record<string, unknown> | null> {
  let res: Response;
  try {
    res = await fetch(baseUrl + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { "X-OC-Token": token } : {}) },
      body: JSON.stringify(body),
    });
  } catch {
    return null; // not running
  }
  const out = (await res.json()) as Record<string, unknown>;
  if (!res.ok) die(`service ${res.status}: ${String(out.error ?? "error")}`);
  return out;
}

async function inProcess(): Promise<Record<string, unknown>> {
  console.error(`(no service at ${baseUrl}: rendering in-process)`);
  const svc = await startService({ port: 0 });
  try {
    return (route === "/render" ? await svc.render(body) : await svc.data(body)) as unknown as Record<string, unknown>;
  } finally {
    await svc.close();
  }
}

try {
  const out = (await viaService()) ?? (await inProcess());
  const dir = path.resolve(a.salida ?? ".");
  const stem = (a.nombre ?? `${a.par}_${a.tf}`).replace(/[^A-Za-z0-9_.-]+/g, "");
  fs.mkdirSync(dir, { recursive: true });
  const imagen = out.imagen as { png_base64?: string; [k: string]: unknown } | undefined;
  let pngPath: string | null = null;
  if (imagen?.png_base64) {
    pngPath = path.join(dir, `${stem}.png`);
    fs.writeFileSync(pngPath, Buffer.from(imagen.png_base64, "base64"));
    delete imagen.png_base64;
    imagen.archivo = pngPath;
  }
  const jsonPath = path.join(dir, `${stem}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(out, null, 1));
  const o = out.origen as Record<string, unknown>;
  console.error(
    `${String(o.simbolo)} (${String(o.exchange)} ${String(o.mercado)}) ${String(o.tf)}: ` +
      `${(out.velas as unknown[]).length} visibles, última ${String(o.ultima_vela)}${o.ultima_abierta ? " (abierta)" : ""}`,
  );
  for (const w of (out.avisos as string[]) ?? []) console.error(`aviso: ${w}`);
  if (pngPath) console.error(`Imagen: ${pngPath}`);
  console.error(`Datos:  ${jsonPath}`);
  if (a.json) process.stdout.write(JSON.stringify(out) + "\n");
} catch (err) {
  die((err as Error).message);
}
