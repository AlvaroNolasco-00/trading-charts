/**
 * OpenCharts render service: a local HTTP API that downloads candles (ccxt),
 * draws them with the OpenCharts chart (headless Chromium + render.html) and
 * answers with the PNG, the indicator numbers and the pixel calibration.
 *
 *   pnpm oc:serve                     # build render.html + start on 127.0.0.1:7420
 *   GET  /health
 *   POST /render  {"exchange":"binance","par":"BTCUSDT","tf":"4h"}
 *   POST /datos   same body, numbers only (no browser)
 *
 * Non-ccxt providers (Yahoo, OANDA): the caller downloads the candles and sends them as
 * "barras" ([[ts_ms,o,h,l,c,v],…]), optionally "barras_perfil" + "tf_perfil" (finer bars for the
 * volume profile) and "origen" ({exchange, simbolo, id, base, mercado, sesion_aplicada}).
 * Nothing is downloaded then.
 *
 * Env: OC_RENDER_PORT (7420), OC_RENDER_TOKEN (optional; then send X-OC-Token).
 * Binds to 127.0.0.1 only and never writes files: callers save the PNG.
 */
import { chromium, type Browser, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INDICATOR_REGISTRY, type IndicatorType } from "../src/lib/indicators.ts";
import type { RenderCalibration, RenderOutput, RenderSpec } from "../src/render/types.ts";
import {
  closeExchanges,
  DEFAULT_PROFILE_BARS,
  type FetchRequest,
  fetchCandles,
  fetchProfile,
  MAX_VISIBLE,
  UpstreamError,
} from "./data.ts";
import { InputError } from "./market.ts";
import { buildData, buildRenderSpec, computeSeries, type DataPayload } from "./payload.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_PORT = 7420;
const BODY_LIMIT = 16 * 1024 * 1024; // local service; candles sent by the caller (barras) are ~0.5 MB
const RENDER_TIMEOUT_MS = 60_000;
const PLUGIN_IDS = ["volume-profile", "session-breaks", "session", "bands", "crosshair", "tooltip", "delta-tooltip"];
const INDICATOR_IDS = INDICATOR_REGISTRY.map((r) => r.type) as string[];

export interface RenderRequest extends FetchRequest {
  ancho?: number;
  alto?: number;
  tema?: "dark" | "light";
  indicadores?: string[];
  plugins?: string[];
  /** Volume profile: last N bars (capturar.py --perfil, 260). */
  perfil?: number;
  /** Spread the profile volume with finer intrabar bars (default true, as capturar.py). */
  perfil_intrabar?: boolean;
}

export interface Calibracion {
  unidad_tiempo: "epoch_s";
  ancho: number;
  alto: number;
  cabecera_px: number;
  eje_x0: number;
  panel_precio: [number, number];
  paneles: Record<string, [number, number]>;
  precio: { b: number; c: number };
  /** Squeeze histogram and ADX line: y = b * valor + c (image pixels). */
  escalas: { squeeze?: { b: number; c: number }; adx?: { b: number; c: number } };
  tiempo: { m: number; n: number; residuo_max_px: number };
  espaciado_px: number;
}

export type RenderResponse = DataPayload & {
  imagen: { formato: "png"; ancho: number; alto: number; png_base64: string };
  calibracion: Calibracion;
};

// ── Headless browser ─────────────────────────────────────────────────────────

class Renderer {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly pageUrl: string) {}

  get ready(): boolean {
    return !!this.page && !this.page.isClosed();
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) return this.page;
    await this.close();
    this.browser = await chromium.launch({ headless: true });
    const ctx = await this.browser.newContext({ deviceScaleFactor: 1, viewport: { width: 2460, height: 1425 } });
    const page = await ctx.newPage();
    page.on("pageerror", (err) => console.error(`[render page] ${err.message}`));
    await page.goto(this.pageUrl);
    await page.waitForFunction(() => window.__ocReady === true, null, { timeout: 30_000 });
    this.page = page;
    return page;
  }

  start(): Promise<void> {
    return this.enqueue(async () => {
      await this.ensurePage();
    });
  }

  /** Renders are serialized: one page, one chart at a time. */
  render(spec: RenderSpec): Promise<RenderOutput> {
    return this.enqueue(async () => {
      const page = await this.ensurePage();
      await page.setViewportSize({ width: spec.width, height: spec.height });
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("render timed out")), RENDER_TIMEOUT_MS);
      });
      try {
        return await Promise.race([page.evaluate((s) => window.__ocRender!(s), spec), timeout]);
      } catch (err) {
        // A hung or crashed page is replaced on the next call.
        await this.close();
        throw err;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    this.page = null;
    await b?.close().catch(() => undefined);
  }
}

// ── Request handling ─────────────────────────────────────────────────────────

function toCalibracion(c: RenderCalibration): Calibracion {
  const r1 = (v: number) => Number(v.toFixed(1));
  const band = (b: [number, number]): [number, number] => [r1(b[0]), r1(b[1])];
  return {
    unidad_tiempo: "epoch_s",
    ancho: c.imageWidth,
    alto: c.imageHeight,
    cabecera_px: c.headerPx,
    eje_x0: r1(c.priceAxisX),
    panel_precio: band(c.pricePane),
    paneles: Object.fromEntries(Object.entries(c.bands).map(([k, v]) => [k.toLowerCase(), band(v)])),
    precio: { b: c.price.b, c: c.price.c },
    escalas: {
      ...(c.scales.SQZMOM ? { squeeze: c.scales.SQZMOM } : {}),
      ...(c.scales.DMI ? { adx: c.scales.DMI } : {}),
    },
    tiempo: { m: c.time.m, n: c.time.n, residuo_max_px: Number(c.time.maxResidualPx.toFixed(2)) },
    espaciado_px: Number(c.barSpacingPx.toFixed(3)),
  };
}

function pickList(v: unknown, allowed: string[], what: string): string[] | undefined {
  if (v == null) return undefined;
  const list = Array.isArray(v) ? v : String(v).split(",");
  const out = list.map((s) => String(s).trim()).filter(Boolean);
  const bad = out.filter((s) => !allowed.includes(s));
  if (bad.length) throw new InputError(`unknown ${what}: ${bad.join(", ")}. Allowed: ${allowed.join(", ")}`);
  return out;
}

function intIn(v: unknown, lo: number, hi: number, name: string, def: number): number {
  if (v == null) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new InputError(`${name} must be an integer ${lo}..${hi}`);
  return n;
}

function fetchRequest(body: RenderRequest): FetchRequest & { velas: number } {
  return {
    exchange: String(body.exchange ?? ""),
    par: String(body.par ?? ""),
    tf: String(body.tf ?? ""),
    velas: intIn(body.velas, 10, MAX_VISIBLE, "velas", 300),
    mercado: body.mercado,
    simbolo: body.simbolo,
    hasta: body.hasta,
    sesion: body.sesion,
    barras: body.barras,
    barras_perfil: body.barras_perfil,
    tf_perfil: body.tf_perfil,
    origen: body.origen,
  };
}

function profileOptions(body: RenderRequest): { bars: number; intrabar: boolean } {
  if (body.perfil_intrabar != null && typeof body.perfil_intrabar !== "boolean") {
    throw new InputError("perfil_intrabar must be true or false");
  }
  return {
    bars: intIn(body.perfil, 10, MAX_VISIBLE + 300, "perfil", DEFAULT_PROFILE_BARS),
    intrabar: body.perfil_intrabar ?? true,
  };
}

export async function chartData(body: RenderRequest): Promise<DataPayload> {
  const req = fetchRequest(body);
  const po = profileOptions(body);
  const mc = await fetchCandles(req);
  const profile = await fetchProfile(mc, po.bars, po.intrabar);
  return buildData(mc, computeSeries(mc), { visible: req.velas, until: req.hasta, profile });
}

async function chartRender(renderer: Renderer, body: RenderRequest): Promise<RenderResponse> {
  const req = fetchRequest(body);
  if (body.tema != null && body.tema !== "dark" && body.tema !== "light") throw new InputError("tema must be dark or light");
  const opts = {
    visible: req.velas,
    width: intIn(body.ancho, 400, 4000, "ancho", 2460),
    height: intIn(body.alto, 300, 3000, "alto", 1425),
    theme: body.tema,
    indicators: pickList(body.indicadores, INDICATOR_IDS, "indicadores") as IndicatorType[] | undefined,
    plugins: pickList(body.plugins, PLUGIN_IDS, "plugins"),
  };
  const po = profileOptions(body);
  const mc = await fetchCandles(req);
  const profile = await fetchProfile(mc, po.bars, po.intrabar);
  const series = computeSeries(mc);
  const out = await renderer.render(buildRenderSpec(mc, series, { ...opts, profile }));
  const data = buildData(mc, series, { visible: req.velas, until: req.hasta, calibration: out.calibration, profile });
  return {
    ...data,
    imagen: { formato: "png", ancho: out.calibration.imageWidth, alto: out.calibration.imageHeight, png_base64: out.png },
    calibracion: toCalibracion(out.calibration),
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

function sendJson(res: http.ServerResponse, status: number, obj: unknown): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(new InputError("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new InputError("body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(distDir: string, urlPath: string, res: http.ServerResponse): void {
  const rel = decodeURIComponent(urlPath.replace(/^\/app\/?/, "")) || "render.html";
  const file = path.resolve(distDir, rel);
  if (!file.startsWith(distDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

// ── Service ──────────────────────────────────────────────────────────────────

export interface ServiceOptions {
  /** 0 picks a free port. */
  port?: number;
  token?: string;
  distDir?: string;
  /** Launch Chromium now instead of on the first render. */
  warm?: boolean;
}

export interface Service {
  url: string;
  port: number;
  render(body: RenderRequest): Promise<RenderResponse>;
  data(body: RenderRequest): Promise<DataPayload>;
  close(): Promise<void>;
}

export async function startService(opts: ServiceOptions = {}): Promise<Service> {
  const distDir = path.resolve(opts.distDir ?? path.join(ROOT, "dist-render"));
  if (!fs.existsSync(path.join(distDir, "render.html"))) {
    throw new Error(`${distDir}/render.html not found: run "pnpm oc:build" first`);
  }
  const token = opts.token || undefined;
  let port = opts.port ?? DEFAULT_PORT;
  let renderer: Renderer | null = null;

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      // DNS-rebinding guard: only our own host names.
      const host = req.headers.host ?? "";
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/app/")) {
        serveStatic(distDir, url.pathname, res);
        return;
      }
      // API: no cross-site callers (a web page could otherwise drive the service).
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
        sendJson(res, 403, { error: "forbidden origin" });
        return;
      }
      if (token && req.headers["x-oc-token"] !== token) {
        sendJson(res, 401, { error: "missing or bad X-OC-Token" });
        return;
      }
      try {
        if (req.method === "GET" && url.pathname === "/health") {
          sendJson(res, 200, { ok: true, browser: renderer?.ready ?? false, port });
          return;
        }
        if (req.method === "POST" && (url.pathname === "/render" || url.pathname === "/datos")) {
          if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
            sendJson(res, 415, { error: "Content-Type must be application/json" });
            return;
          }
          const body = (await readBody(req)) as RenderRequest;
          const t0 = Date.now();
          const out = url.pathname === "/render" ? await chartRender(renderer!, body) : await chartData(body);
          process.stdout.write(`${url.pathname} ${body.exchange} ${body.par} ${body.tf} ${Date.now() - t0} ms\n`);
          sendJson(res, 200, out);
          return;
        }
        sendJson(res, 404, { error: "not found" });
      } catch (err) {
        const status = err instanceof InputError ? 400 : err instanceof UpstreamError ? 502 : 500;
        if (status === 500) console.error(err);
        sendJson(res, status, { error: (err as Error).message });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  renderer = new Renderer(`${base}/app/render.html`);
  if (opts.warm) await renderer.start();

  return {
    url: base,
    port,
    render: (body) => chartRender(renderer!, body),
    data: (body) => chartData(body),
    async close() {
      await renderer?.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await closeExchanges();
    },
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.OC_RENDER_PORT ?? DEFAULT_PORT);
  startService({ port, token: process.env.OC_RENDER_TOKEN, warm: true })
    .then((svc) => {
      process.stdout.write(`OpenCharts render service on ${svc.url} (Chromium ready)\n`);
      const stop = () => void svc.close().then(() => process.exit(0));
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    })
    .catch((err) => {
      console.error((err as Error).message);
      process.exit(1);
    });
}
