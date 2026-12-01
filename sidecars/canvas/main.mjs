import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');

const STALE_RUNNING_MS = 180_000;   // Safety timeout if a turn crashes without firing Stop
const UNTRACKED_ACTIVE_MS = 20_000; // Fallback freshness window when Stop hooks aren't mounted

const STATIC = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const EXT_MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const SAFE_EXT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function resolveExtensionRoots() {
  const roots = [
    process.env.LIVE_CANVAS_EXTENSIONS_DIR || null,
    join(PLUGIN_ROOT, 'extensions'),
    join(homedir(), '.gemini', 'config', 'live-canvas-extensions'),
  ].filter(Boolean);
  return [...new Set(roots)];
}

// Generic plugin-of-a-plugin discovery with short TTL cache (avoids repeated dir scans during asset bursts)
const EXT_CACHE_TTL_MS = 2000;
let extCacheMap = null;
let extCacheAt = 0;

function discoverExtensions(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && extCacheMap && now - extCacheAt < EXT_CACHE_TTL_MS) {
    return extCacheMap;
  }
  const found = new Map();
  for (const root of resolveExtensionRoots()) {
    if (!existsSync(root)) continue;
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || !SAFE_EXT_ID_RE.test(ent.name)) continue;
      const extDir = join(root, ent.name);
      const manifestPath = join(extDir, 'extension.json');
      if (!existsSync(manifestPath)) continue;
      try {
        const raw = JSON.parse(readFileSync(manifestPath, 'utf-8'));
        if (!raw || raw.enabled === false) continue;
        const id = typeof raw.id === 'string' && SAFE_EXT_ID_RE.test(raw.id) ? raw.id : ent.name;
        const sanitizeList = (arr) =>
          (Array.isArray(arr) ? arr : [])
            .filter((p) => typeof p === 'string' && p.length > 0 && !p.includes('..') && !p.startsWith('/'))
            .map((p) => p.replace(/\\/g, '/'));
        found.set(id, {
          id,
          dir: resolve(extDir),
          name: String(raw.name || id),
          version: String(raw.version || '1.0.0'),
          description: String(raw.description || ''),
          styles: sanitizeList(raw.styles),
          scripts: sanitizeList(raw.scripts),
        });
      } catch {
        // Ignore malformed sub-plugin manifests so parent host never breaks
      }
    }
  }
  extCacheMap = found;
  extCacheAt = now;
  return found;
}

function resolveDataFile(filename) {
  const candidates = [
    filename === 'scenes.jsonl' ? process.env.LIVE_CANVAS_SCENES_PATH : null,
    process.env.PLUGIN_DATA ? join(process.env.PLUGIN_DATA, filename) : null,
    join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'live-canvas', filename),
    join(homedir(), '.gemini', 'antigravity-ide', 'plugin_data', 'live-canvas', filename),
    join(PLUGIN_ROOT, '.data', filename),
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0] || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'live-canvas', filename);
}

// Lightweight mtime-cached scenes reader
let cachePath = '';
let cacheMtime = -1;
let cacheSize = -1;
let cacheScenes = [];

function readAllScenes() {
  const filePath = resolveDataFile('scenes.jsonl');
  if (!existsSync(filePath)) return [];
  try {
    const st = statSync(filePath);
    if (filePath === cachePath && st.mtimeMs === cacheMtime && st.size === cacheSize) {
      return cacheScenes;
    }
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj.seq === 'number') parsed.push(obj);
      } catch {
        // Ignore partial line while writer flushes
      }
    }
    cachePath = filePath;
    cacheMtime = st.mtimeMs;
    cacheSize = st.size;
    cacheScenes = parsed;
    return parsed;
  } catch {
    return cacheScenes;
  }
}

// Lightweight mtime-cached turn_state.json reader
let tsPath = '';
let tsMtime = -1;
let tsSize = -1;
let tsMap = {};

function readTurnStates() {
  const filePath = resolveDataFile('turn_state.json');
  if (!existsSync(filePath)) return {};
  try {
    const st = statSync(filePath);
    if (filePath === tsPath && st.mtimeMs === tsMtime && st.size === tsSize) {
      return tsMap;
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    tsPath = filePath;
    tsMtime = st.mtimeMs;
    tsSize = st.size;
    tsMap = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    return tsMap;
  } catch {
    return tsMap;
  }
}

function evaluateAgentLifecycle(scopeConv, latestScene) {
  const now = Date.now();
  const states = readTurnStates();
  const latestSceneTs = Number(latestScene?.timestamp) || 0;

  let entry = null;
  if (scopeConv) {
    entry = states[scopeConv] || null;
  } else {
    let bestTs = -1;
    for (const val of Object.values(states)) {
      const u = Number(val?.updatedAt) || 0;
      if (u > bestTs) {
        bestTs = u;
        entry = val;
      }
    }
  }

  if (entry) {
    const activity = (entry.activity && typeof entry.activity === 'object') ? entry.activity : null;
    if (entry.status === 'stopped') {
      const stoppedAt = Number(entry.stoppedAt) || Number(entry.updatedAt) || 0;
      if (latestSceneTs > stoppedAt + 500 && now - latestSceneTs <= UNTRACKED_ACTIVE_MS) {
        return { agentActive: true, agentStatus: 'manual_scene', stoppedAt, activity };
      }
      return { agentActive: false, agentStatus: 'stopped', stoppedAt, activity: null };
    }
    if (entry.status === 'running') {
      const updatedAt = Number(entry.updatedAt) || 0;
      if (now - updatedAt <= STALE_RUNNING_MS) {
        return { agentActive: true, agentStatus: 'running', stoppedAt: null, activity };
      }
      if (latestSceneTs > updatedAt && now - latestSceneTs <= UNTRACKED_ACTIVE_MS) {
        return { agentActive: true, agentStatus: 'inferred_active', stoppedAt: null, activity };
      }
      return { agentActive: false, agentStatus: 'idle_timeout', stoppedAt: updatedAt, activity: null };
    }
  }

  if (latestSceneTs > 0 && now - latestSceneTs <= UNTRACKED_ACTIVE_MS) {
    return { agentActive: true, agentStatus: 'inferred_active', stoppedAt: null, activity: null };
  }
  return { agentActive: false, agentStatus: 'idle', stoppedAt: null, activity: null };
}

const app = new SidecarApp();

const NO_CACHE = { 'Cache-Control': 'no-store' };

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
  headers: NO_CACHE,
}));

for (const [route, [file, contentType]] of Object.entries(STATIC)) {
  app.api(
    route,
    () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType, headers: NO_CACHE }),
    'GET'
  );
}

// Generic Sub-Plugin Discovery API (parent has zero knowledge of what sub-plugins do)
app.api(
  '/api/extensions',
  () => {
    const map = discoverExtensions(true);
    const list = [];
    for (const ext of map.values()) {
      list.push({
        id: ext.id,
        name: ext.name,
        version: ext.version,
        description: ext.description,
        styles: ext.styles,
        scripts: ext.scripts,
      });
    }
    return new Response(JSON.stringify({ extensions: list }), {
      contentType: 'application/json; charset=utf-8',
      headers: NO_CACHE,
    });
  },
  'GET'
);

// Sandboxed Static Asset Server for Discovered Sub-Plugins
app.api(
  '/api/ext-asset',
  (data) => {
    const id = String(data?.id || '');
    const rel = String(data?.file || '');
    if (!SAFE_EXT_ID_RE.test(id) || !rel || rel.includes('..') || rel.startsWith('/')) {
      return new Response('Bad Request', { status: 400, contentType: 'text/plain', headers: NO_CACHE });
    }
    const ext = discoverExtensions().get(id);
    if (!ext) {
      return new Response('Extension Not Found', { status: 404, contentType: 'text/plain', headers: NO_CACHE });
    }
    const target = resolve(ext.dir, rel);
    const relCheck = relative(ext.dir, target);
    if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck) || !existsSync(target) || statSync(target).isDirectory()) {
      return new Response('Not Found', { status: 404, contentType: 'text/plain', headers: NO_CACHE });
    }
    const mime = EXT_MIME[extname(target).toLowerCase()] || 'application/octet-stream';
    const isText = mime.startsWith('text/') || mime.includes('javascript') || mime.includes('json') || mime.includes('svg');
    const body = isText ? readFileSync(target, 'utf-8') : readFileSync(target);
    return new Response(body, { contentType: mime, headers: NO_CACHE });
  },
  'GET'
);

// Primary polling route for live captured AI edits + authoritative turn lifecycle
app.api(
  '/api/scenes',
  (data) => {
    const afterSeq = Number(data?.afterSeq || 0);
    const scopeConv = String(data?.rootConversationId || data?.conversationId || '');
    const all = readAllScenes();

    const pool = scopeConv
      ? all.filter((s) => s.conversationId === scopeConv || s.rootConversationId === scopeConv)
      : all;

    const latestScene = pool.length > 0 ? pool[pool.length - 1] : null;
    // Prefer latest real edit scene for the finale view; fall back to inspect scene if conversation only read files
    let finaleScene = latestScene;
    for (let i = pool.length - 1; i >= 0; i--) {
      if (pool[i].sceneType !== 'inspect') {
        finaleScene = pool[i];
        break;
      }
    }
    const latestSeq = latestScene ? latestScene.seq : 0;
    const lifecycle = evaluateAgentLifecycle(scopeConv, latestScene);

    const now = Date.now();
    const recentUnplayed = afterSeq > 0
      ? pool.filter((s) => s.seq > afterSeq && (lifecycle.agentActive || now - (Number(s.timestamp) || 0) <= 15_000)).slice(-12)
      : (lifecycle.agentActive ? pool.slice(-1) : []);
    const fresh = recentUnplayed;

    return new Response(
      JSON.stringify({
        conversationId: scopeConv || null,
        latestSeq,
        agentActive: lifecycle.agentActive,
        agentStatus: lifecycle.agentStatus,
        activity: lifecycle.activity || null,
        stoppedAt: lifecycle.stoppedAt,
        finaleScene,
        scenes: fresh,
      }),
      { contentType: 'application/json; charset=utf-8', headers: NO_CACHE }
    );
  },
  'GET'
);

app.run();
