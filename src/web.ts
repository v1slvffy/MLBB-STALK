import fs from "node:fs";
import path from "node:path";
import {
  applyFandomSkinPortraits,
  applyHeroAssets,
  applySkinAssets,
  collectUnresolvedSkinIds,
  fetchHeroAssets,
  fetchSkinAssets,
  findDefaultPcap,
  gameLogin,
  resolveFandomSkinPortraits,
  type GameSession,
  type HeroAsset,
  type PlayerAlbum,
  type PlayerPresence,
  type SearchPlayerResult,
  type SkinAsset,
  type StalkResult,
  type CareerRecords,
} from "./game.ts";

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 8080);
const STALK_CACHE_TTL_MS = 3 * 60 * 1000;
const STALK_CACHE_MAX = 100;
const HERO_CACHE_TTL_MS = 60 * 60 * 1000;
const SKIN_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SESSION_IDLE_TTL_MS = 90 * 1000;

const PUBLIC_DIR = path.join(import.meta.dir, "public");

interface CachedStalk {
  data: StalkResult;
  fetchedAt: string;
  expiresAt: number;
}

const stalkCache = new Map<string, CachedStalk>();
let heroCache: { map: Map<number, HeroAsset>; expiresAt: number } | null = null;
let skinCache: { map: Map<number, SkinAsset>; expiresAt: number } | null = null;

let activeSession: GameSession | null = null;
let sessionLastUsed = 0;
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function resetSession(): void {
  if (activeSession) {
    try {
      activeSession.close();
    } catch {}
    activeSession = null;
  }
}

async function getSession(): Promise<GameSession> {
  if (activeSession && Date.now() - sessionLastUsed > SESSION_IDLE_TTL_MS) {
    resetSession();
  }
  if (!activeSession) {
    activeSession = await gameLogin();
  }
  sessionLastUsed = Date.now();
  return activeSession;
}

async function getHeroAssetsCached(): Promise<Map<number, HeroAsset> | null> {
  if (heroCache && Date.now() < heroCache.expiresAt) return heroCache.map;
  try {
    const map = await fetchHeroAssets("id");
    heroCache = { map, expiresAt: Date.now() + HERO_CACHE_TTL_MS };
    return map;
  } catch {
    return heroCache?.map ?? null;
  }
}

async function getSkinAssetsCached(): Promise<Map<number, SkinAsset> | null> {
  if (skinCache && Date.now() < skinCache.expiresAt) return skinCache.map;
  try {
    const map = await fetchSkinAssets();
    skinCache = { map, expiresAt: Date.now() + SKIN_CACHE_TTL_MS };
    return map;
  } catch {
    return skinCache?.map ?? null;
  }
}

async function queryOnce(roleId: number, zoneId: number): Promise<StalkResult> {
  const session = await getSession();
  const errors: Record<string, string> = {};
  const profile = await session.profile(roleId, zoneId);
  const stats = await session.stats(roleId, zoneId);
  let presence: PlayerPresence | null = null;
  try {
    presence = await session.presence(roleId, zoneId);
    if (presence) {
      if (!profile.lastLogin && presence.lastLogin) {
        profile.lastLogin = presence.lastLogin;
        profile.lastLoginAt = presence.lastLoginAt;
      }
      if (presence.charisma > profile.charisma) {
        profile.charisma = presence.charisma;
      }
    }
  } catch (err) {
    errors.presence = err instanceof Error ? err.message : String(err);
  }
  let album: PlayerAlbum | null = null;
  try {
    album = await session.album(roleId, zoneId);
  } catch (err) {
    errors.album = err instanceof Error ? err.message : String(err);
  }
  let career: CareerRecords | null = null;
  try {
    career = await session.career(roleId, zoneId);
  } catch (err) {
    errors.career = err instanceof Error ? err.message : String(err);
  }
  let history: string[] = [];
  try {
    history = await session.history(roleId, zoneId);
  } catch (err) {
    errors.history = err instanceof Error ? err.message : String(err);
  }
  sessionLastUsed = Date.now();
  return { roleId, zoneId, profile, stats, presence, album, career, history, errors };
}

async function runSearch(query: string): Promise<SearchPlayerResult[]> {
  return enqueue(async () => {
    try {
      const session = await getSession();
      const res = await session.search(query);
      sessionLastUsed = Date.now();
      return res;
    } catch {
      resetSession();
      const session = await getSession();
      const res = await session.search(query);
      sessionLastUsed = Date.now();
      return res;
    }
  });
}

async function runStalk(roleId: number, zoneId: number, refresh: boolean): Promise<{
  cached: boolean;
  fetchedAt: string;
  data: StalkResult;
}> {
  const key = `${roleId}:${zoneId}`;
  const now = Date.now();
  if (!refresh) {
    const hit = stalkCache.get(key);
    if (hit && hit.expiresAt > now) {
      return { cached: true, fetchedAt: hit.fetchedAt, data: hit.data };
    }
  }

  const [result, heroAssets, skinAssets] = await Promise.all([
    enqueue(async () => {
      try {
        return await queryOnce(roleId, zoneId);
      } catch {
        resetSession();
        return await queryOnce(roleId, zoneId);
      }
    }),
    getHeroAssetsCached(),
    getSkinAssetsCached(),
  ]);

  if (heroAssets) {
    applyHeroAssets(result, heroAssets);
  } else {
    result.errors.heroes = "gagal memuat aset hero GMS";
  }
  if (skinAssets) {
    applySkinAssets(result, skinAssets);
  } else {
    result.errors.skins = "gagal memuat katalog skin";
  }

  const missingSkins = collectUnresolvedSkinIds(result);
  if (missingSkins.length) {
    const portraits = await resolveFandomSkinPortraits(missingSkins);
    applyFandomSkinPortraits(result, portraits);
  }

  const fetchedAt = new Date().toISOString();
  if (stalkCache.size >= STALK_CACHE_MAX) {
    const oldest = stalkCache.keys().next().value;
    if (oldest) stalkCache.delete(oldest);
  }
  stalkCache.set(key, {
    data: result,
    fetchedAt,
    expiresAt: Date.now() + STALK_CACHE_TTL_MS,
  });

  return { cached: false, fetchedAt, data: result };
}

function parsePositiveInt(raw: string | null, max: number): number | null {
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 1 || n > max) return null;
  return n;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function staticResponse(fileName: string, contentType: string): Response {
  const filePath = path.join(PUBLIC_DIR, fileName);
  if (!fs.existsSync(filePath)) return new Response("Not Found", { status: 404 });
  return new Response(Bun.file(filePath), {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function authSourceMode(): string {
  if (process.env.MLBB_AUTH_FILE || fs.existsSync(path.join(process.cwd(), ".mlbb-auth.json"))) {
    return "auth-file";
  }
  if (process.env.MLBB_AUTH_PCAP || findDefaultPcap(process.cwd())) {
    return "pcap";
  }
  return "guest-fallback";
}

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  idleTimeout: 60,
  async fetch(req) {
    const url = new URL(req.url);
    const { pathname } = url;

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      return staticResponse("index.html", "text/html; charset=utf-8");
    }
    if (req.method === "GET" && pathname === "/styles.css") {
      return staticResponse("styles.css", "text/css; charset=utf-8");
    }
    if (req.method === "GET" && pathname === "/app.js") {
      return staticResponse("app.js", "application/javascript; charset=utf-8");
    }

    if (req.method === "GET" && pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        authMode: authSourceMode(),
        sessionConnected: activeSession !== null,
        cachedProfiles: stalkCache.size,
        heroAssetsLoaded: heroCache !== null,
        skinAssetsLoaded: skinCache !== null,
        skinCatalogSize: skinCache?.map.size ?? 0,
      });
    }

    if (req.method === "GET" && pathname === "/api/search") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q || q.length > 48) {
        return jsonResponse({ ok: false, error: "Masukkan nickname yang valid (1–48 karakter)." }, 400);
      }
      try {
        const results = await runSearch(q);
        return jsonResponse({ ok: true, query: q, results });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return jsonResponse({ ok: false, error: message }, 502);
      }
    }

    if (req.method === "GET" && pathname === "/api/stalk") {
      const roleId = parsePositiveInt(url.searchParams.get("id"), 999_999_999_999);
      const zoneId = parsePositiveInt(url.searchParams.get("zone"), 999_999);
      if (!roleId || !zoneId) {
        return jsonResponse(
          { ok: false, error: "Parameter id dan zone harus berupa angka positif yang valid." },
          400,
        );
      }
      const refresh = url.searchParams.get("refresh") === "1";
      try {
        const res = await runStalk(roleId, zoneId, refresh);
        if (!res.data.profile?.name && res.data.stats.totalMatches === 0 && res.data.profile.level === 0) {
          return jsonResponse(
            { ok: false, error: `Akun ${roleId} (${zoneId}) tidak ditemukan atau data kosong.` },
            404,
          );
        }
        return jsonResponse({ ok: true, ...res });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return jsonResponse({ ok: false, error: message }, 502);
      }
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  },
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    resetSession();
    server.stop(true);
    process.exit(0);
  });
}

console.log(`ml-stalk web listening on http://${server.hostname}:${server.port} (auth: ${authSourceMode()})`);
