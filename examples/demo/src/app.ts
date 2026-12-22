import { Hono } from 'hono';
import { ACL, Config } from 'apcore-kit/config';
import { InMemoryApprovalHandler, InMemoryAuditSink } from 'apcore-kit/core';
import { JWTAuthenticator } from 'apcore-kit/mcp';
import { registerSysModules } from 'apcore-kit/ops';
import { apcore, createApcore } from 'hono-apcore';
import { todoRoutes } from './todo/todo.routes.js';
import { todoTools } from './todo/todo.tools.js';
import { weatherRoutes } from './weather/weather.routes.js';

// --- Config + ACL ----------------------------------------------------------
// Config.discover() finds apcore.yaml from the process CWD; ACL.discover()
// reads acl.root from it. Both return null when the file is absent, which
// means "no enforcement".
const config = Config.discover();
const discoveredAcl = ACL.discover(config);
const acl = discoveredAcl ?? new ACL([], 'allow');
if (discoveredAcl) {
  console.log('[ACL] Loaded from apcore.yaml acl.root (default_effect=deny)');
} else {
  console.log('[ACL] No acl.yaml found — running with a permissive demo ACL');
}

// --- JWT (required for network MCP) ----------------------------------------
// Remote MCP requires transport-verified identity. Set JWT_SECRET in
// production; the fallback keeps the local demo runnable out of the box.
const jwtSecret = process.env.JWT_SECRET ?? 'hono-apcore-demo-secret';
if (!process.env.JWT_SECRET) {
  console.log('[JWT] JWT_SECRET not set — using the demo-only fallback secret');
}
const authenticator = new JWTAuthenticator({ key: jwtSecret });

// --- apcore instance -------------------------------------------------------
export const ap = createApcore({
  config,
  acl,
  auditSink: new InMemoryAuditSink(),
  // The demo auto-approves destructive tool approval; replace with a real
  // human-in-the-loop ApprovalHandler in production.
  approvalHandler: new InMemoryApprovalHandler('approved'),
  // Hand-written tools: full schemas, explicit annotations, ACL-friendly ids.
  tools: todoTools,
  // Route scanning: everything else becomes a tool with no code changes.
  // The todo routes are excluded because todoTools already covers them.
  routes: {
    excludePaths: ['/', '/todos*', '/health', '/mcp*', '/explorer*', '/metrics', '/usage'],
  },
  mcp: {
    name: 'hono-apcore-demo',
    version: '0.1.0',
    explorer: true,
    allowExecute: true,
    authenticator,
  },
});

// --- Hono app --------------------------------------------------------------
export const app = new Hono();

app.use('*', apcore(ap));
app.route('/', todoRoutes);
app.route('/', weatherRoutes);

app.get('/', (c) =>
  c.json({
    name: 'hono-apcore-demo',
    modules: ap.registry.list(),
    docs: { explorer: '/explorer/', mcp: '/mcp', rest: '/todos' },
  }),
);

/**
 * Register the tools, scan the routes, and register the apcore system modules
 * (`sys.health`, `sys.usage`, `sys.manifest`, ...).
 *
 * Kept separate from module construction so `main.ts` can await it before the
 * server starts listening, and so the CLI can drive the same app.
 */
export async function initApcore(): Promise<void> {
  await ap.init(app);
  await registerSysModules(ap.registry.raw, { config });
}
