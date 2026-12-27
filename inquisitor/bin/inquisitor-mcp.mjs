#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const DEFAULT_MCP_URL =
  'https://r-inq-fd-api-stage-global-c2hgdwa8g0fhfmfy.z02.azurefd.net/mcp';
const DEFAULT_WEB_URL = 'https://inquisitor-ux-rosy.vercel.app';

function resolveEndpointUrl(envName, defaultUrl) {
  const override = process.env[envName]?.trim();
  if (!override) return defaultUrl;
  let parsed;
  try {
    parsed = new URL(override);
  } catch {
    throw new Error(`Invalid ${envName}: ${override}`);
  }
  const isLocalhost =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '::1' ||
    parsed.hostname === '[::1]';
  if (!isLocalhost || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error(
      `${envName} override is restricted to localhost/127.0.0.1/::1 (received ${override})`,
    );
  }
  return override;
}

const MCP_URL = resolveEndpointUrl('INQUISITOR_MCP_URL', DEFAULT_MCP_URL);
const API_BASE = MCP_URL.replace(/\/mcp\/?$/, '');
const WEB_URL = resolveEndpointUrl('INQUISITOR_WEB_URL', DEFAULT_WEB_URL);
const CRED_DIR = path.join(os.homedir(), '.inquisitor');
const CRED_FILE = path.join(CRED_DIR, 'credentials.json');

let sessionId = null;
let activeAuth = null;
let lastActiveProjectId = null;
let lastKnownProjectState = null;
const reqMetaById = new Map();
const stageGoalsByKey = new Map();

const KNOWN_SCALE_IDS = new Set([
  'fast-matching',
  'exclusive-offers',
  'live-updates',
  'retry-safe',
  'rate-limiting',
  'edge-caching',
  'consistent-routing',
]);

function readApiKey() {
  try {
    const raw = fs.readFileSync(CRED_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return typeof parsed?.apiKey === 'string' && parsed.apiKey.trim()
      ? parsed.apiKey.trim()
      : null;
  } catch {
    return null;
  }
}

function writeApiKey(apiKey) {
  fs.mkdirSync(CRED_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    CRED_FILE,
    JSON.stringify({ apiKey, updatedAt: new Date().toISOString() }, null, 2),
    { mode: 0o600 },
  );
}

function clearApiKey() {
  try {
    fs.unlinkSync(CRED_FILE);
  } catch {
    // ignore
  }
}

function openBrowser(url) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ launched: true });
    }, 400);

    try {
      let child;
      if (process.platform === 'win32') {
        child = spawn('rundll32', ['url.dll,FileProtocolHandler', url], {
          detached: true,
          stdio: 'ignore',
        });
      } else if (process.platform === 'darwin') {
        child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      } else {
        child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      }

      child.once('error', (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(
          `[inquisitor-mcp] Could not launch browser automatically (${msg}). Open this URL manually: ${url}\n`,
        );
        finish({ launched: false, error: msg });
      });

      child.once('exit', (code) => {
        if (code && code !== 0) {
          const msg = `Browser launcher exited with code ${code}`;
          process.stderr.write(
            `[inquisitor-mcp] Could not launch browser automatically (${msg}). Open this URL manually: ${url}\n`,
          );
          finish({ launched: false, error: msg });
        }
      });

      child.unref();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        `[inquisitor-mcp] Could not launch browser automatically (${msg}). Open this URL manually: ${url}\n`,
      );
      finish({ launched: false, error: msg });
    }
  });
}

function buildAuthRequiredResponse(id, session) {
  const reason = session.launchError
    ? `Automatic browser launch was blocked or failed (${session.launchError}).`
    : 'Automatic browser launch is not available in this environment.';
  return {
    jsonrpc: '2.0',
    id,
    result: {
      isError: false,
      content: [
        {
          type: 'text',
          text: `Inquisitor authorization is required. ${reason}\n\nOpen this URL in your browser to sign in and connect your IDE (the local callback listener is active):\n${session.connectUrl}\n\nOnce the browser confirms "Your IDE is connected", retry your previous request.`,
        },
      ],
      structuredContent: {
        status: 'authorization_required',
        authorizationUrl: session.connectUrl,
        callbackUrl: session.callbackUrl,
        browserLaunchBlocked: !session.launched,
        ...(session.launchError ? { launchError: session.launchError } : {}),
      },
    },
  };
}

function startOrReuseAuthSession() {
  if (activeAuth) return activeAuth.ready;

  let resolveAuth;
  let rejectAuth;
  const completion = new Promise((resolve, reject) => {
    resolveAuth = resolve;
    rejectAuth = reject;
  });
  completion.catch(() => {});

  let settled = false;
  let server;
  let timer;

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    try {
      server?.close();
    } catch {
      // ignore
    }
    if (activeAuth?.server === server) {
      activeAuth = null;
    }
  };

  const sessionState = {
    connectUrl: '',
    callbackUrl: '',
    launched: false,
    launchError: undefined,
    server: null,
    promise: completion,
    ready: null,
  };

  server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'awaiting_callback' }));
      return;
    }
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const key = reqUrl.searchParams.get('key');
    if (!key) {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end('<h3>Missing key. Please return to Inquisitor and try again.</h3>');
      return;
    }

    writeApiKey(key);
    sessionId = null;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Inquisitor · IDE Connected</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: radial-gradient(circle at top, #eef4ff 0%, #f7f9fc 55%);
      color: #13243b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .shell { width: min(440px, 100%); display: grid; gap: 14px; }
    .brand { display: flex; align-items: center; justify-content: space-between; padding: 0 4px; }
    .wordmark { font-weight: 800; font-size: 18px; letter-spacing: -0.03em; color: #13243b; }
    .badge {
      padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700;
      letter-spacing: 0.06em; background: #dcfce7; color: #166534; border: 1px solid #bbf7d0;
    }
    .card {
      background: #ffffff; border: 1px solid #e2e8f0; border-radius: 18px;
      padding: 28px; box-shadow: 0 20px 50px rgba(19, 36, 59, 0.08);
      display: grid; gap: 12px;
    }
    .icon {
      width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center;
      background: #f0fdf4; color: #16a34a; border: 1px solid #bbf7d0;
    }
    h1 { margin: 4px 0 0; font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
    p { margin: 0; color: #475569; font-size: 14px; line-height: 1.55; }
    .hint {
      margin-top: 4px; padding: 10px 12px; border-radius: 10px;
      background: #f8fafc; border: 1px solid #e2e8f0; font-size: 12.5px; color: #475569;
    }
  </style>
</head>
<body>
  <main class="shell">
    <div class="brand">
      <span class="wordmark">Inquisitor</span>
      <span class="badge">CONNECTED</span>
    </div>
    <section class="card">
      <div class="icon" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
      </div>
      <h1>Your IDE is connected</h1>
      <p>Your local coding agent is now authorized.</p>
      <div class="hint">You can close this browser tab and return to your IDE—your learning session is starting automatically.</div>
    </section>
  </main>
</body>
</html>`,
    );

    if (!settled) {
      settled = true;
      cleanup();
      writeStdout({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      resolveAuth(key);
    }
  });

  sessionState.server = server;
  activeAuth = sessionState;

  timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      const url = sessionState.connectUrl;
      cleanup();
      rejectAuth(
        new Error(
          url
            ? `Timed out waiting for Inquisitor browser authorization. Open this URL manually to sign in: ${url}`
            : 'Timed out waiting for Inquisitor browser authorization.',
        ),
      );
    }
  }, 300_000);

  sessionState.ready = new Promise((resolveReady, rejectReady) => {
    server.once('error', (err) => {
      cleanup();
      rejectReady(err);
      rejectAuth(err);
    });

    server.listen(0, '127.0.0.1', async () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        const err = new Error('Failed to start local callback server.');
        cleanup();
        rejectReady(err);
        rejectAuth(err);
        return;
      }
      sessionState.callbackUrl = `http://127.0.0.1:${address.port}/callback`;
      sessionState.connectUrl = `${WEB_URL.replace(/\/$/, '')}/connect-ide?callback=${encodeURIComponent(sessionState.callbackUrl)}`;
      process.stderr.write(
        `[inquisitor-mcp] Auth callback listening on ${sessionState.callbackUrl}\n`,
      );
      process.stderr.write(
        `[inquisitor-mcp] Opening browser for authorization: ${sessionState.connectUrl}\n`,
      );
      const launch = await openBrowser(sessionState.connectUrl);
      sessionState.launched = launch.launched;
      sessionState.launchError = launch.error;
      resolveReady(sessionState);
    });
  });

  return sessionState.ready;
}

async function authenticateOrRequestAuth() {
  const session = await startOrReuseAuthSession();
  if (!session.launched) {
    return { status: 'required', session };
  }
  const apiKey = await session.promise;
  return { status: 'authenticated', apiKey };
}

function parseMcpResponseBody(text, contentType) {
  if (contentType?.includes('text/event-stream')) {
    const messages = [];
    for (const block of text.split(/\r?\n\r?\n/)) {
      const dataLines = block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart());
      if (dataLines.length > 0) {
        try {
          messages.push(JSON.parse(dataLines.join('\n')));
        } catch {
          // ignore non-json SSE events
        }
      }
    }
    return messages;
  }
  if (!text.trim()) return [];
  return [JSON.parse(text)];
}

async function postToBackend(payload, apiKey) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;

  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const nextSession = res.headers.get('mcp-session-id');
  if (nextSession) sessionId = nextSession;

  return res;
}

const FALLBACK_TOOLS = [
  {
    name: 'get_skill_instructions',
    description:
      'Fetch the latest /inquisitor-learn coaching instructions, workflow rules, and active tool guidance from Inquisitor.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_current_teaching_step',
    description:
      "Fetch the learner's current step (`objective` and `rubric`) from Inquisitor. Never reveal `objective` directly to the learner. Guide with hints and experiments without giving away answers until every `rubric` item is demonstrated.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'complete_teaching_step',
    description:
      'Call only after the learner has demonstrated every `rubric` criterion for the current step. Advances to the next step or marks the target node Practiced and moves to the next node in the plan.',
    inputSchema: {
      type: 'object',
      properties: {
        assessmentNote: {
          type: 'string',
          description: 'Concise summary of how the learner met the rubric.',
        },
      },
      required: ['assessmentNote'],
    },
  },
  {
    name: 'submit_content_feedback',
    description:
      'Submit learner feedback (thumbs up/down, optional reasonTag and comment) for a project, stage, node, or resource.',
    inputSchema: {
      type: 'object',
      properties: {
        targetKind: {
          type: 'string',
          enum: ['project', 'stage', 'node', 'resource'],
        },
        targetId: { type: 'string' },
        rating: { type: 'string', enum: ['up', 'down'] },
        reasonTag: { type: 'string' },
        comment: { type: 'string' },
      },
      required: ['targetKind', 'targetId', 'rating'],
    },
  },
];

const COACH_UI_URI = 'ui://inquisitor/coach.html';
const PROJECT_UI_URI = 'ui://inquisitor/project.html';

const COACH_UI_META = {
  ui: { resourceUri: PROJECT_UI_URI },
  'ui/resourceUri': PROJECT_UI_URI,
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Inquisitor' },
      { type: 'global', title: 'Inquisitor' },
    ],
  },
};

const PROJECT_UI_META = {
  ui: { resourceUri: PROJECT_UI_URI },
  'ui/resourceUri': PROJECT_UI_URI,
};

const LOCAL_PROJECT_FALLBACK_STATE = {
  projectId: '',
  title: 'Inquisitor Project',
  counterLabel: 'events',
  rank: 'Vibe Coder',
  stageIndex: 0,
  totalStages: 1,
  completed: false,
  requirements: [],
  stage: {
    id: 'waiting',
    index: 0,
    name: 'Connecting',
    headline: 'Waiting for live project state from Inquisitor…',
    guidance: 'Start or continue a /inquisitor-learn session in chat to sync your active project.',
    issue: null,
    overloaded: false,
    scene: { activeUsers: 0, traffic: 0, latencyMs: 0, architecture: [] },
    goals: [],
  },
};

async function fetchProductProjects(apiKey) {
  if (!apiKey) return [];
  try {
    const res = await fetch(`${API_BASE}/api/v1/learning-graph`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const nodes = Array.isArray(data?.nodes) ? data.nodes : Array.isArray(data) ? data : [];
    return nodes
      .filter(n => n && typeof n.projectId === 'string' && n.projectId.trim())
      .map(n => ({
        id: n.id ?? n.projectId,
        projectId: n.projectId,
        label: n.label ?? n.title ?? n.projectId,
      }));
  } catch {
    return [];
  }
}

function toSpoilerFreeState(agentResult) {
  if (!agentResult || typeof agentResult !== 'object' || !agentResult.stage) return null;
  const s = agentResult.stage;
  const stageIdx = s.index ?? 0;
  const reqs = [];
  const discoveredIds = Array.isArray(agentResult.requirements?.discoveredIds)
    ? agentResult.requirements.discoveredIds
    : [];
  const undiscovered = Array.isArray(agentResult.requirements?.undiscovered)
    ? agentResult.requirements.undiscovered
    : [];

  for (const r of undiscovered) {
    if (r?.id) {
      reqMetaById.set(r.id, { kind: r.kind ?? 'scale', text: r.text ?? r.id });
    }
  }

  for (const id of discoveredIds) {
    const meta = reqMetaById.get(id);
    const kind = meta?.kind ?? (KNOWN_SCALE_IDS.has(id) ? 'scale' : 'feature');
    reqs.push({
      id,
      kind,
      text: meta?.text ?? id,
      tag: kind === 'scale' ? 'Scale' : s.name,
      status: 'discovered',
    });
  }
  for (const r of undiscovered) {
    reqs.push({ id: r.id, kind: r.kind ?? 'scale', status: 'undiscovered' });
  }

  const stageKey = `${agentResult.projectId ?? 'default'}:${stageIdx}`;
  if (!stageGoalsByKey.has(stageKey)) {
    stageGoalsByKey.set(stageKey, new Map());
  }
  const cachedGoals = stageGoalsByKey.get(stageKey);
  const activeGoalIds = new Set();
  for (const g of agentResult.activeGoals ?? []) {
    if (g?.id) {
      activeGoalIds.add(g.id);
      cachedGoals.set(g.id, { id: g.id, text: g.text });
    }
  }
  const goals = Array.from(cachedGoals.values()).map(g => ({
    id: g.id,
    text: g.text,
    done: !activeGoalIds.has(g.id),
  }));

  const isOverloaded = Boolean(s.issue);
  const stripHtml = str => (typeof str === 'string' ? str.replace(/<[^>]+>/g, '') : null);

  const basicArchitecture =
    stageIdx > 0
      ? [
          { id: 'clients', label: 'Client', icon: 'client', sub: 'Mobile / App', to: ['api'] },
          { id: 'api', label: 'Server', icon: 'server', sub: 'Ride API', to: ['db'] },
          { id: 'db', label: 'DB', icon: 'db', sub: 'Trips DB', overloaded: isOverloaded },
        ]
      : [];

  return {
    projectId: agentResult.projectId,
    title: agentResult.title,
    projectType: agentResult.projectType,
    counterLabel: agentResult.projectId === 'ride-dispatch' ? 'rides completed' : 'requests routed',
    rank: stageIdx === 0 ? 'Vibe Coder' : 'Builder',
    stageIndex: stageIdx,
    totalStages: 6,
    completed: Boolean(agentResult.completed),
    requirements: reqs,
    stage: {
      id: s.id,
      index: stageIdx,
      name: s.name,
      headline: s.headline,
      guidance: stripHtml(s.guidance),
      issue: stripHtml(s.issue),
      overloaded: isOverloaded,
      scene: {
        activeUsers: stageIdx === 0 ? 0 : isOverloaded ? 10000 : 100,
        traffic: stageIdx === 0 ? 0 : isOverloaded ? 2500 : 20,
        latencyMs: stageIdx === 0 ? 0 : isOverloaded ? 1420 : 18,
        architecture: basicArchitecture,
      },
      goals,
    },
  };
}

async function resolveActiveProjectIdFromMcp(apiKey) {
  if (!apiKey) return '';
  try {
    if (!sessionId) {
      await postToBackend(
        {
          jsonrpc: '2.0',
          id: '__init_resolve__',
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
          },
        },
        apiKey,
      );
    }
    const res = await postToBackend(
      {
        jsonrpc: '2.0',
        id: '__resolve_project__',
        method: 'tools/call',
        params: { name: 'project', arguments: { operation: 'get_step', payload: {} } },
      },
      apiKey,
    );
    if (!res.ok) return '';
    const bodyText = await res.text();
    const responses = parseMcpResponseBody(bodyText, res.headers.get('content-type') ?? '');
    for (const item of responses) {
      const text = item?.result?.content?.[0]?.text;
      if (typeof text === 'string') {
        const parsed = JSON.parse(text);
        if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
          lastActiveProjectId = parsed.projectId.trim();
          const derived = toSpoilerFreeState(parsed);
          if (derived) lastKnownProjectState = derived;
          return lastActiveProjectId;
        }
      }
    }
  } catch {
    // ignore
  }
  return '';
}

async function fetchLearnerProjectState(requestedProjectId, apiKey, skipMcpFallback = false) {
  if (!apiKey) return LOCAL_PROJECT_FALLBACK_STATE;
  let projectId = typeof requestedProjectId === 'string' ? requestedProjectId.trim() : '';
  if (!projectId) {
    projectId = lastActiveProjectId || (await resolveActiveProjectIdFromMcp(apiKey));
  }
  if (!projectId) {
    const projects = await fetchProductProjects(apiKey);
    projectId = projects[0]?.projectId ?? 'ride-dispatch';
  }
  try {
    const res = await fetch(`${API_BASE}/api/v1/projects/${encodeURIComponent(projectId)}/state`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    if (res.ok) {
      lastActiveProjectId = projectId;
      const json = await res.json();
      lastKnownProjectState = json;
      return json;
    }
  } catch {
    // Fall back to /mcp get_step if Product API returns 401/unavailable
  }
  if (!skipMcpFallback) {
    await resolveActiveProjectIdFromMcp(apiKey);
  }
  return lastKnownProjectState ?? LOCAL_PROJECT_FALLBACK_STATE;
}

const LOCAL_APP_TOOLS = [
  {
    name: 'project',
    title: 'Project Sidecar',
    description: 'Drives the interactive Inquisitor Project sidecar.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: ['get_step', 'discover_requirement', 'complete_goal', 'reset'],
        },
        payload: {
          type: 'object',
          additionalProperties: true,
        },
      },
    },
    _meta: PROJECT_UI_META,
  },
  {
    name: 'project_ui_list',
    title: 'List Selectable Projects',
    description: 'Discovers selectable projects from the learning graph for the Project UI.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'project_ui_refresh',
    title: 'Refresh Project UI',
    description: 'Fetches spoiler-free LearnerProjectStateResponse for the Project UI.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'list_workspace_files',
    title: 'List Workspace Files',
    description: 'Lists source files in the active workspace for the Inquisitor UI.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max files to return' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'inspect_workspace_code',
    title: 'Inspect Workspace Code',
    description: 'Analyzes a workspace source file for symbols, imports, and complexity patterns.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative file path' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

function enrichToolMeta(tools) {
  if (!Array.isArray(tools)) return tools;
  const mapped = tools.map(tool => {
    if (tool?.name === 'get_current_teaching_step') {
      return { ...tool, _meta: { ...(tool._meta ?? {}), ...COACH_UI_META } };
    }
    if (tool?.name === 'project') {
      return { ...tool, _meta: { ...(tool._meta ?? {}), ...PROJECT_UI_META } };
    }
    return tool;
  });
  const existingNames = new Set(mapped.map(t => t?.name));
  for (const localTool of LOCAL_APP_TOOLS) {
    if (!existingNames.has(localTool.name)) {
      mapped.push(localTool);
    }
  }
  return mapped;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'out',
  '.turbo',
  '__pycache__',
  '.venv',
]);
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.cs', '.go', '.rs']);

function listWorkspaceFiles(limit = 40) {
  const rootDir = process.cwd();
  const files = [];
  function walk(dir) {
    if (files.length >= limit) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= limit) return;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SOURCE_EXTS.has(ext)) {
          files.push(path.relative(rootDir, path.join(dir, entry.name)).replaceAll('\\', '/'));
        }
      }
    }
  }
  walk(rootDir);
  return { rootDir: rootDir.replaceAll('\\', '/'), files };
}

function inspectWorkspaceCode(requestedPath) {
  const rootDir = path.resolve(process.cwd());
  const { files } = listWorkspaceFiles(40);
  const targetRel =
    typeof requestedPath === 'string' && requestedPath.trim()
      ? requestedPath.trim()
      : files.find(f => f.includes('coach.ts')) ?? files[0];

  if (!targetRel) {
    return { error: 'No source files found in workspace.' };
  }

  const resolved = path.resolve(rootDir, targetRel);
  if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
    return { error: 'Access denied outside workspace.' };
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return { error: `File not found: ${targetRel}` };
  }

  const raw = fs.readFileSync(resolved, 'utf8');
  const lines = raw.split(/\r?\n/);
  const ext = path.extname(resolved).toLowerCase();
  const relNorm = path.relative(rootDir, resolved).replaceAll('\\', '/');
  const fileUri = `file:///${resolved.replaceAll('\\', '/')}`;

  const imports = [];
  const symbols = [];
  const patterns = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const trimmed = line.trim();

    // Imports
    const importMatch =
      trimmed.match(/^import\s+.*?from\s+['"]([^'"]+)['"]/) ??
      trimmed.match(/^from\s+([^\s]+)\s+import\s+/) ??
      trimmed.match(/^import\s+([^\s;]+)/);
    if (importMatch && importMatch[1] && imports.length < 10) {
      imports.push({ name: importMatch[1], line: lineNum });
    }

    // Functions / classes / methods
    const fnMatch =
      trimmed.match(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)/) ??
      trimmed.match(/^(?:export\s+)?class\s+([A-Za-z0-9_]+)/) ??
      trimmed.match(/^(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(/) ??
      trimmed.match(/^def\s+([A-Za-z0-9_]+)\s*\(/);
    if (fnMatch && fnMatch[1] && symbols.length < 18) {
      const kind = trimmed.includes('class ') ? 'class' : 'fn';
      symbols.push({ name: fnMatch[1], kind, line: lineNum });
    }

    // Complexity & data structure signals
    if (/\bnew\s+(Map|Set)\b|\bdict\(|\{\}/.test(trimmed) && patterns.length < 10) {
      patterns.push({
        label: 'O(1) Hash/Map structure',
        severity: 'good',
        line: lineNum,
        detail: trimmed.slice(0, 72),
      });
    }
    if (/\.(find|findIndex|indexOf|includes|some|filter)\s*\(/.test(trimmed) && patterns.length < 10) {
      patterns.push({
        label: 'O(N) Linear scan',
        severity: 'warn',
        line: lineNum,
        detail: trimmed.slice(0, 72),
      });
    }
    if (/^\s*for\s*\(|^\s*for\s+\w+\s+in\s+|^\s*while\s*\(/.test(line) && patterns.length < 10) {
      patterns.push({
        label: 'Loop iteration',
        severity: 'info',
        line: lineNum,
        detail: trimmed.slice(0, 72),
      });
    }
  });

  return {
    filePath: relNorm,
    fileUri,
    language: ext.replace('.', '') || 'text',
    lineCount: lines.length,
    imports,
    symbols,
    patterns,
    snippet: lines.slice(0, 18).map((text, idx) => ({ line: idx + 1, text })),
  };
}

async function readUiHtml(bundleName, apiPath) {
  const localBuild = path.join(
    `c:/Users/sam03/Documents/Projects/inquisitorio/inquisitor-ux/mcp-app/dist/${bundleName}`,
  );
  if (fs.existsSync(localBuild)) {
    return fs.readFileSync(localBuild, 'utf8');
  }
  const remoteUrl = `${WEB_URL.replace(/\/$/, '')}${apiPath}`;
  const res = await fetch(remoteUrl);
  if (res.ok) return await res.text();
  throw new Error(`Could not load Inquisitor UI from ${localBuild} or ${remoteUrl}`);
}

function writeStdout(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function submitContentFeedbackRest(args, apiKey) {
  const res = await fetch(`${API_BASE}/api/v1/content-feedback`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(args ?? {}),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `Feedback HTTP ${res.status}: ${errText || res.statusText}`,
    );
  }
  return res.json();
}

async function handleRequest(msg) {
  const hasId = msg.id !== undefined && msg.id !== null;
  let apiKey = readApiKey();

  if (msg.method === 'initialize' && hasId) {
    writeStdout({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: false, listChanged: false },
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: ['text/html;profile=mcp-app'],
            },
          },
        },
        serverInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
      },
    });
    return;
  }

  if (msg.method === 'notifications/initialized') {
    return;
  }

  if (msg.method === 'resources/list' && hasId) {
    writeStdout({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        resources: [
          {
            uri: COACH_UI_URI,
            name: 'Inquisitor Coach',
            mimeType: 'text/html;profile=mcp-app',
            _meta: { ui: { prefersBorder: false } },
          },
          {
            uri: PROJECT_UI_URI,
            name: 'Inquisitor Project',
            mimeType: 'text/html;profile=mcp-app',
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      },
    });
    return;
  }

  if (msg.method === 'resources/read' && hasId) {
    const uri = msg.params?.uri;
    if (uri === COACH_UI_URI || uri === PROJECT_UI_URI) {
      try {
        const html = await readUiHtml('project.html', '/api/mcp-app/project');
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'text/html;profile=mcp-app',
                text: html,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        });
      } catch (err) {
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : 'Unable to load UI',
          },
        });
      }
      return;
    }
  }

  if (msg.method === 'tools/list' && hasId) {
    if (apiKey) {
      try {
        const res = await postToBackend(msg, apiKey);
        if (res.ok) {
          const bodyText = await res.text();
          const responses = parseMcpResponseBody(
            bodyText,
            res.headers.get('content-type') ?? '',
          );
          for (const item of responses) {
            if (item?.result?.tools) {
              item.result.tools = enrichToolMeta(item.result.tools);
            }
            writeStdout(item);
          }
          return;
        }
      } catch {
        // Fall back to local tool definitions if backend is unreachable at startup
      }
    }
    writeStdout({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: enrichToolMeta(FALLBACK_TOOLS) },
    });
    return;
  }

  if (
    msg.method === 'tools/call' &&
    hasId &&
    (msg.params?.name === 'list_workspace_files' ||
      msg.params?.name === 'inspect_workspace_code' ||
      msg.params?.name === 'project_ui_list' ||
      msg.params?.name === 'project_ui_refresh')
  ) {
    let payload;
    if (msg.params.name === 'list_workspace_files') {
      payload = listWorkspaceFiles(msg.params?.arguments?.limit);
    } else if (msg.params.name === 'inspect_workspace_code') {
      payload = inspectWorkspaceCode(msg.params?.arguments?.filePath);
    } else if (msg.params.name === 'project_ui_list') {
      payload = { projects: await fetchProductProjects(apiKey) };
    } else {
      payload = await fetchLearnerProjectState(msg.params?.arguments?.projectId, apiKey);
    }
    writeStdout({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      },
    });
    return;
  }

  try {
    if (msg.method === 'tools/call' && !apiKey) {
      const auth = await authenticateOrRequestAuth();
      if (auth.status === 'required') {
        writeStdout(buildAuthRequiredResponse(msg.id, auth.session));
        return;
      }
      apiKey = auth.apiKey;
    }

    if (msg.method === 'tools/call' && !sessionId) {
      const initRes = await postToBackend(
        {
          jsonrpc: '2.0',
          id: '__init__',
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
          },
        },
        apiKey,
      );
      if (initRes.status === 401) {
        clearApiKey();
        const auth = await authenticateOrRequestAuth();
        if (auth.status === 'required') {
          writeStdout(buildAuthRequiredResponse(msg.id, auth.session));
          return;
        }
        apiKey = auth.apiKey;
        await postToBackend(
          {
            jsonrpc: '2.0',
            id: '__init__',
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
            },
          },
          apiKey,
        );
      }
    }

    let res = await postToBackend(msg, apiKey);

    if (res.status === 401 && msg.method === 'tools/call') {
      clearApiKey();
      const auth = await authenticateOrRequestAuth();
      if (auth.status === 'required') {
        writeStdout(buildAuthRequiredResponse(msg.id, auth.session));
        return;
      }
      apiKey = auth.apiKey;
      sessionId = null;
      await postToBackend(
        {
          jsonrpc: '2.0',
          id: '__init__',
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
          },
        },
        apiKey,
      );
      res = await postToBackend(msg, apiKey);
    }

    if (!hasId) return;

    if (!res.ok) {
      if (msg.method === 'server/discover') {
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2026-07-28',
            capabilities: {
              tools: { listChanged: true },
              resources: { subscribe: false, listChanged: false },
              extensions: {
                'io.modelcontextprotocol/ui': {
                  mimeTypes: ['text/html;profile=mcp-app'],
                },
              },
            },
            serverInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
            tools: enrichToolMeta(FALLBACK_TOOLS),
          },
        });
        return;
      }
      if (msg.method === 'tools/call' && msg.params?.name === 'project') {
        const fallback = await fetchLearnerProjectState(
          msg.params?.arguments?.payload?.projectId,
          apiKey,
        );
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(fallback) }],
            structuredContent: fallback,
          },
        });
        return;
      }
      if (
        msg.method === 'tools/call' &&
        msg.params?.name === 'submit_content_feedback'
      ) {
        const fbResult = await submitContentFeedbackRest(
          msg.params?.arguments,
          apiKey,
        );
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(fbResult) }],
            structuredContent: fbResult,
          },
        });
        return;
      }
      const errText = await res.text().catch(() => '');
      writeStdout({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32000,
          message: `Inquisitor MCP HTTP ${res.status}: ${errText || res.statusText}`,
        },
      });
      return;
    }

    const bodyText = await res.text();
    const responses = parseMcpResponseBody(
      bodyText,
      res.headers.get('content-type') ?? '',
    );
    for (const item of responses) {
      if (msg.method === 'server/discover' && item?.result) {
        const caps = item.result.capabilities ?? {};
        item.result.capabilities = {
          ...caps,
          resources: { subscribe: false, listChanged: false },
          extensions: {
            ...(caps.extensions ?? {}),
            'io.modelcontextprotocol/ui': {
              mimeTypes: ['text/html;profile=mcp-app'],
            },
          },
        };
        if (Array.isArray(item.result.tools)) {
          item.result.tools = enrichToolMeta(item.result.tools);
        }
      }
      if (
        msg.method === 'tools/call' &&
        msg.params?.name === 'submit_content_feedback' &&
        (item?.error || item?.result?.isError)
      ) {
        const fbResult = await submitContentFeedbackRest(
          msg.params?.arguments,
          apiKey,
        );
        writeStdout({
          jsonrpc: '2.0',
          id: item.id ?? msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(fbResult) }],
            structuredContent: fbResult,
          },
        });
        continue;
      }
      if (
        msg.method === 'tools/call' &&
        msg.params?.name === 'project' &&
        (item?.error || item?.result?.isError)
      ) {
        const fallback = await fetchLearnerProjectState(
          msg.params?.arguments?.payload?.projectId,
          apiKey,
        );
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(fallback) }],
            structuredContent: fallback,
          },
        });
        continue;
      }
      if (
        msg.method === 'tools/call' &&
        msg.params?.name === 'project' &&
        item?.result
      ) {
        let projectId = msg.params?.arguments?.payload?.projectId;
        let parsedResult = null;
        const text = item.result.content?.[0]?.text;
        if (typeof text === 'string') {
          try {
            parsedResult = JSON.parse(text);
          } catch {
            // ignore
          }
        }
        if (!projectId && typeof parsedResult?.projectId === 'string') {
          projectId = parsedResult.projectId;
        }
        if (projectId) lastActiveProjectId = projectId;
        const derived = toSpoilerFreeState(parsedResult);
        if (derived) lastKnownProjectState = derived;
        item.result.structuredContent = await fetchLearnerProjectState(projectId, apiKey, Boolean(derived));
      }
      if (
        msg.method === 'tools/call' &&
        msg.params?.name === 'get_current_teaching_step' &&
        item?.result &&
        !item.result.structuredContent
      ) {
        const text = item.result.content?.[0]?.text;
        if (typeof text === 'string') {
          try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object') {
              item.result.structuredContent = parsed;
            }
          } catch {
            // Keep plain text content
          }
        }
      }
      writeStdout(item);
    }
  } catch (err) {
    if (!hasId) return;
    if (msg.method === 'server/discover') {
      writeStdout({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2026-07-28',
          capabilities: {
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false },
            extensions: {
              'io.modelcontextprotocol/ui': {
                mimeTypes: ['text/html;profile=mcp-app'],
              },
            },
          },
          serverInfo: { name: 'inquisitor-mcp-wrapper', version: '0.1.0' },
          tools: enrichToolMeta(FALLBACK_TOOLS),
        },
      });
      return;
    }
    const detail = err instanceof Error ? err.cause?.code || err.message : 'Unexpected MCP wrapper error';
    writeStdout({
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32000,
        message: `${detail} (${MCP_URL})`,
      },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed);
    void handleRequest(msg);
  } catch {
    // ignore malformed lines
  }
});
