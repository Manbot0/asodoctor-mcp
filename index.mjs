#!/usr/bin/env node
/*
 * ASO Doctor MCP server (stdio).
 *
 * Four tools for AI coding agents working on App Store / Google Play listings:
 *   - audit_app_listing          AI-estimated 0–100 ASO grade + top fixes (via asodoctor.app)
 *   - check_live_app_store_rank  live US/other-storefront positions for an app's own core terms (via asodoctor.app)
 *   - optimize_ios_keyword_field deterministic, local: dedupe + de-stopword + fit 100 chars
 *   - validate_store_character_limits  deterministic, local: App Store & Google Play field limits
 *
 * The two AI/live tools call the public asodoctor.app API, so no API keys ship
 * in this package. The two deterministic tools run entirely offline.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const BASE = process.env.ASODOCTOR_BASE_URL || "https://asodoctor.app";
const SITE = "https://asodoctor.app";

/* ---------------- deterministic helpers (local, no network) ------------- */

// Words Apple's search ignores — keeping them in the 100-char field is wasted space.
const STOPWORDS = new Set([
  "the", "a", "an", "app", "apps", "and", "or", "for", "to", "of", "your", "my",
  "with", "free", "pro", "plus", "lite", "best", "new", "get", "now", "all",
]);
const stem = (w) => w.replace(/s$/, "");

function contentStems(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .map(stem);
}

function optimizeKeywordField({ keywords = "", title = "", subtitle = "" }) {
  const used = new Set([...contentStems(title), ...contentStems(subtitle)]);
  const raw = String(keywords).toLowerCase().split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
  const kept = [];
  const dropped = [];
  const seen = new Set();
  for (const w of raw) {
    const clean = w.replace(/[^a-z0-9]/g, "");
    if (!clean) continue;
    const st = stem(clean);
    if (seen.has(st)) { dropped.push({ word: w, reason: "duplicate" }); continue; }
    if (STOPWORDS.has(clean)) { dropped.push({ word: w, reason: "stop word — Apple ignores it" }); continue; }
    if (used.has(st)) { dropped.push({ word: w, reason: "already in title/subtitle — double-indexing wastes space" }); continue; }
    seen.add(st);
    kept.push(clean);
  }
  const overflow = [];
  let field = kept.join(",");
  while (field.length > 100 && kept.length) {
    overflow.push(kept.pop());
    field = kept.join(",");
  }
  return {
    optimizedField: field,
    charsUsed: field.length,
    charsRemaining: 100 - field.length,
    keptCount: kept.length,
    removed: dropped,
    droppedForLength: overflow.reverse(),
    note: "Deterministic. No spaces after commas (every space is a wasted character). Order does not affect ranking.",
  };
}

const STORE_LIMITS = {
  "app store": { title: 30, subtitle: 30, keywords: 100, description: 4000 },
  "google play": { title: 30, shortDescription: 80, description: 4000 },
};

function normStore(s) {
  return /google|play|android/i.test(String(s || "")) ? "google play" : "app store";
}

function validateLimits({ store, title = "", subtitle = "", shortDescription = "", keywords = "", description = "" }) {
  const s = normStore(store);
  const checks = [];
  const add = (field, value, limit) => {
    const used = String(value || "").length;
    checks.push({ field, used, limit, ok: used <= limit, over: Math.max(0, used - limit) });
  };
  if (s === "app store") {
    add("title", title, 30);
    add("subtitle", subtitle, 30);
    add("keywords", keywords, 100);
    add("description", description, 4000);
  } else {
    add("title", title, 30);
    add("shortDescription", shortDescription || subtitle, 80);
    add("description", description, 4000);
  }
  return { store: s, allPass: checks.every((c) => c.ok), checks };
}

/* ---------------- live/AI helpers (call asodoctor.app) ------------------ */

async function apiPost(path, body, timeoutMs = 70000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "asodoctor-mcp" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { error: text.slice(0, 200) }; }
    if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`);
    return json;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("asodoctor.app timed out — try again.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const scan = (url) => apiPost("/api/scan", { url }, 45000).then((j) => j.listing);

async function auditAppListing(input) {
  let listing;
  if (input.url) {
    listing = await scan(input.url);
  } else if (input.title || input.description) {
    listing = {
      platform: normStore(input.store) === "google play" ? "Google Play" : "App Store",
      category: input.category || "",
      title: input.title || "",
      subtitle: input.subtitle || "",
      description: input.description || "",
    };
  } else {
    throw new Error("Provide a store `url`, or at least `title` and `description`.");
  }
  const grade = await apiPost("/api/grade", { listing });
  const limits = validateLimits({
    store: listing.platform,
    title: listing.title,
    subtitle: listing.subtitle,
    keywords: input.keywords || "",
    description: listing.description,
  });
  return {
    app: { title: listing.title, subtitle: listing.subtitle, platform: listing.platform },
    grade: {
      overall: grade.overall,
      projectedIfFixed: grade.projected ?? null,
      verdict: grade.verdict,
      topFixes: (grade.problems || []).slice(0, 3).map((p) => ({ severity: p.severity, title: p.title, detail: p.detail })),
      note: "The 0–100 grade is an AI estimate of listing quality, not a guarantee of store performance.",
    },
    characterLimits: limits,
    fullReportUrl: SITE,
  };
}

async function checkLiveRank(input) {
  let url = input.url;
  const country = (input.country && /^[a-z]{2}$/i.test(input.country) ? input.country : "us").toLowerCase();
  if (!url && input.appId) {
    url = `https://apps.apple.com/${country}/app/id${String(input.appId).replace(/\D/g, "")}`;
  }
  if (!url) throw new Error("Provide an App Store `url` or a numeric `appId`.");
  const listing = await scan(url);
  const j = await apiPost("/api/rank", { listing, country }, 30000);
  if (!j.supported) {
    return {
      supported: false,
      note: "Live rank is App Store–only and needs an app id. Google Play, websites and manual entries aren't supported.",
    };
  }
  return {
    supported: true,
    app: j.yourApp,
    country: j.country,
    rankings: j.rankings, // [{ term, rank|null }] — the app's own core terms
    topCompetitors: (j.competitors || []).slice(0, 5).map((c) => c.name),
    note: "Live App Store search positions for the app's own core descriptor terms (rank null = beyond the top 50).",
  };
}

/* ---------------- tool registry ----------------------------------------- */

const TOOLS = [
  {
    name: "audit_app_listing",
    description:
      "Grade an App Store or Google Play listing with ASO Doctor. Returns a 0–100 ASO grade (AI estimate), a one-line verdict, the top fixes, and a character-limit check. Pass a store `url`, or the raw `title`/`subtitle`/`description` (+ `store`). Free; rate-limited.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "App Store or Google Play listing URL. If given, the other fields are ignored." },
        title: { type: "string", description: "App name / title (used when no url)." },
        subtitle: { type: "string", description: "App Store subtitle / Google Play short description." },
        description: { type: "string", description: "Full listing description." },
        keywords: { type: "string", description: "iOS 100-char keyword field, for the limit check (not graded)." },
        store: { type: "string", enum: ["app store", "google play"], description: "Store for raw input. Default: app store." },
      },
    },
  },
  {
    name: "check_live_app_store_rank",
    description:
      "Live App Store search rank for an app's own core terms, plus the apps outranking it. Pass an App Store `url` or numeric `appId` and an optional 2-letter `country` (default us). App Store only. Uses real, live search data.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "App Store listing URL." },
        appId: { type: "string", description: "Numeric App Store app id (alternative to url)." },
        country: { type: "string", description: "2-letter storefront code, e.g. us, gb, de. Default us." },
      },
    },
  },
  {
    name: "optimize_ios_keyword_field",
    description:
      "Deterministic, local. Clean an iOS 100-character keyword field: dedupe, drop stop words Apple ignores, drop words already in the title/subtitle (double-indexing wastes space), remove spaces after commas, and fit 100 chars. Returns the optimized field and what was removed and why.",
    inputSchema: {
      type: "object",
      properties: {
        keywords: { type: "string", description: "Comma- or space-separated keyword list." },
        title: { type: "string", description: "App title — its words are removed from the field." },
        subtitle: { type: "string", description: "App subtitle — its words are removed from the field." },
      },
      required: ["keywords"],
    },
  },
  {
    name: "validate_store_character_limits",
    description:
      "Deterministic, local. Validate listing fields against store limits — App Store (title 30, subtitle 30, keywords 100, description 4000) and Google Play (title 30, short description 80, description 4000). Returns per-field used/limit/over and whether all pass. Good for CI / pre-release checks.",
    inputSchema: {
      type: "object",
      properties: {
        store: { type: "string", enum: ["app store", "google play"], description: "Default: app store." },
        title: { type: "string" },
        subtitle: { type: "string", description: "App Store subtitle." },
        shortDescription: { type: "string", description: "Google Play short description." },
        keywords: { type: "string", description: "App Store 100-char keyword field." },
        description: { type: "string" },
      },
    },
  },
];

async function dispatch(name, args) {
  switch (name) {
    case "audit_app_listing": return auditAppListing(args || {});
    case "check_live_app_store_rank": return checkLiveRank(args || {});
    case "optimize_ios_keyword_field": return optimizeKeywordField(args || {});
    case "validate_store_character_limits": return validateLimits(args || {});
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

/* ---------------- server wiring ----------------------------------------- */

const server = new Server(
  { name: "asodoctor", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    const result = await dispatch(name, args);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (e) {
    return {
      isError: true,
      content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("ASO Doctor MCP server running on stdio");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
