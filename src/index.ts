#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import dotenv from "dotenv";
import crypto from "crypto";
import axios from "axios";
import { registerAllTools } from "./tools.js";
import { PRECEPT_INSTRUCTIONS } from "./instructions.js";
import { apiKeyStorage } from "./context.js";
import { SERVER_VERSION } from "./version.js";
import {
  MemoryTokenStore,
  RedisTokenStore,
  verifyJwt,
  signJwt,
  encrypt,
  decrypt,
  generateCodeChallenge,
  escapeHtml,
  generateCsrfToken,
  verifyCsrfToken,
  ITokenStore,
} from "./auth.js";

dotenv.config();

const server = new McpServer(
  {
    name: "precept-mcp-server",
    version: SERVER_VERSION,
  },
  {
    instructions: PRECEPT_INSTRUCTIONS,
  }
);

// Register all Precept tools
registerAllTools(server, SERVER_VERSION);

const transportType = (process.env.MCP_TRANSPORT || "stdio").toLowerCase();

// In stdio mode, stdout is strictly reserved for JSON-RPC protocol messages.
// Redirect all console.log calls to stderr so logs do not corrupt the MCP protocol stream.
if (transportType === "stdio") {
  console.log = (...args: any[]) => console.error(...args);
}

// ──────────────────────────────────────────
// Helper: resolve base URL from request
// ──────────────────────────────────────────
function getBaseUrl(req: express.Request): string {
  const host = req.headers.host || "localhost";
  const protocol =
    req.secure || req.headers["x-forwarded-proto"] === "https"
      ? "https"
      : "http";
  return `${protocol}://${host}`;
}

// ──────────────────────────────────────────
// Redirect URI Validation (prevents open redirect)
// ──────────────────────────────────────────
const DEFAULT_ALLOWED_REDIRECT_DOMAINS = [
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "openai.com",
  "oauth-redirect.googleusercontent.com",
  "oauth-redirect-sandbox.googleusercontent.com",
  "oauth-redirect-test.googleusercontent.com",
  "antigravity.google",
  "antigravity.com",
  "cursor.com",
  "agent.meta.ai",
  "vscode.dev",
  "localhost",
  "127.0.0.1",
].join(",");

// Exact custom deep-link callbacks for desktop MCP clients that use non-HTTP schemes
const ALLOWED_CUSTOM_REDIRECT_URIS = new Set([
  "cursor://anysphere.cursor-mcp/oauth/callback",
]);

function isRedirectUriAllowed(redirectUri: string): boolean {
  if (ALLOWED_CUSTOM_REDIRECT_URIS.has(redirectUri.trim())) {
    return true;
  }

  // Parse allowed patterns from env (comma-separated domain prefixes)
  // Defaults to known MCP client callback domains + localhost for dev
  const allowedPatternsRaw =
    process.env.ALLOWED_REDIRECT_DOMAINS || DEFAULT_ALLOWED_REDIRECT_DOMAINS;
  const allowedDomains = allowedPatternsRaw
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

  try {
    const parsed = new URL(redirectUri);
    const hostname = parsed.hostname.toLowerCase();

    // Enforce HTTPS in production (allow HTTP only for localhost/127.0.0.1)
    const isLocal = hostname === "localhost" || hostname === "127.0.0.1";
    if (!isLocal && parsed.protocol !== "https:") {
      return false;
    }

    // Check if the hostname matches any allowed domain (exact or subdomain)
    return allowedDomains.some((domain) => {
      return hostname === domain || hostname.endsWith(`.${domain}`);
    });
  } catch {
    return false;
  }
}

// Premium HTML Consent / Authorization Template
const AUTHORIZE_HTML_TEMPLATE = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect Precept to Claude / ChatGPT</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg-color: #faf9f6;
      --card-bg: #ffffff;
      --card-border: #e5e7eb;
      --text-main: #111827;
      --text-muted: #4b5563;
      --accent: #ea580c;
      --accent-purple: #7c3aed;
      --input-bg: #ffffff;
      --input-border: #d1d5db;
      --error-color: #ef4444;
    }
    
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    
    body {
      background-color: var(--bg-color);
      color: var(--text-main);
      font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      min-height: 100vh;
      display: flex;
      justify-content: center;
      align-items: center;
      overflow-x: hidden;
      position: relative;
      background-image: 
        radial-gradient(circle at 10% 20%, rgba(254, 215, 170, 0.15) 0%, transparent 40%),
        radial-gradient(circle at 90% 80%, rgba(221, 214, 254, 0.15) 0%, transparent 50%);
    }
    
    .container {
      width: 100%;
      max-width: 440px;
      padding: 20px;
      z-index: 10;
    }
    
    .card {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 24px;
      padding: 36px;
      box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.03), 0 10px 10px -5px rgba(0, 0, 0, 0.01);
      animation: fadeIn 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }
    
    @keyframes fadeIn {
      from {
        opacity: 0;
        transform: translateY(16px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }
    
    .header {
      text-align: center;
      margin-bottom: 28px;
    }
    
    .logo-container {
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 12px;
      margin-bottom: 20px;
    }
    
    .logo-img {
      width: 42px;
      height: 42px;
      border-radius: 50%;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
      border: 1px solid #e5e7eb;
      object-fit: cover;
    }
    
    .logo-connection {
      color: #9ca3af;
      font-size: 14px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    
    .logo-claude {
      width: 42px;
      height: 42px;
      border-radius: 11px;
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      display: flex;
      justify-content: center;
      align-items: center;
    }
    
    .logo-claude svg {
      width: 22px;
      height: 22px;
    }
    
    h1 {
      font-size: 20px;
      font-weight: 700;
      margin-bottom: 8px;
      letter-spacing: -0.4px;
      color: #111827;
    }
    
    .subtitle {
      color: var(--text-muted);
      font-size: 13.5px;
      line-height: 1.5;
    }
    
    .permissions {
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 16px;
      padding: 16px;
      margin-bottom: 24px;
    }
    
    .permissions-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.8px;
      color: #6b7280;
      margin-bottom: 10px;
    }
    
    .permission-item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      font-size: 12.5px;
      line-height: 1.5;
      margin-bottom: 8px;
      color: #374151;
    }
    
    .permission-item:last-child {
      margin-bottom: 0;
    }
    
    .permission-icon {
      color: #10b981;
      font-weight: bold;
      flex-shrink: 0;
    }
    
    .form-group {
      margin-bottom: 20px;
      position: relative;
    }
    
    label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: #374151;
      margin-bottom: 6px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    
    input[type="password"] {
      width: 100%;
      padding: 12px 14px;
      background: var(--input-bg);
      border: 1px solid var(--input-border);
      border-radius: 10px;
      color: var(--text-main);
      font-family: monospace;
      font-size: 14px;
      transition: all 0.2s ease;
      outline: none;
    }
    
    input[type="password"]:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(234, 88, 12, 0.12);
    }
    
    .error-msg {
      color: var(--error-color);
      font-size: 12px;
      margin-top: 6px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    
    .btn-submit {
      width: 100%;
      padding: 14px;
      border: none;
      border-radius: 10px;
      background: #111827;
      color: white;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s ease;
    }
    
    .btn-submit:hover {
      background: #1f2937;
    }
    
    .btn-submit:active {
      transform: scale(0.98);
    }
    
    .footer-text {
      text-align: center;
      font-size: 11px;
      color: #6b7280;
      margin-top: 20px;
      line-height: 1.5;
    }
    
    .footer-text a {
      color: #4f46e5;
      text-decoration: none;
      font-weight: 500;
    }
    
    .footer-text a:hover {
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <div class="header">
        <div class="logo-container">
          <img src="https://www.preceptai.co.uk/precept.png" alt="Precept Logo" class="logo-img">
          <div class="logo-connection">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 12h14M12 5l7 7-7 7"/>
            </svg>
          </div>
          <div class="logo-claude">
            <svg viewBox="0 0 24 24" fill="none" stroke="#ea580c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/>
              <path d="M22 12H2"/>
            </svg>
          </div>
        </div>
        <h1>Connect Precept AI</h1>
        <p class="subtitle">Grant your AI assistant permissions to query Precept B2B intelligence tools.</p>
      </div>
      
      <div class="permissions">
        <div class="permissions-title">Requested Access</div>
        <div class="permission-item">
          <span class="permission-icon">✓</span>
          <span>Search and discover leads/contacts</span>
        </div>
        <div class="permission-item">
          <span class="permission-icon">✓</span>
          <span>Retrieve verified emails and phone numbers</span>
        </div>
        <div class="permission-item">
          <span class="permission-icon">✓</span>
          <span>Analyze company technology stacks, funding, and revenue</span>
        </div>
      </div>
      
      <form method="POST" action="/authorize">
        <input type="hidden" name="client_id" value="{{client_id}}">
        <input type="hidden" name="redirect_uri" value="{{redirect_uri}}">
        <input type="hidden" name="state" value="{{state}}">
        <input type="hidden" name="code_challenge" value="{{code_challenge}}">
        <input type="hidden" name="code_challenge_method" value="{{code_challenge_method}}">
        <input type="hidden" name="_csrf" value="{{csrf_token}}">
        
        <div class="form-group">
          <label for="apiKey">Precept API Key</label>
          <input type="password" id="apiKey" name="apiKey" required placeholder="pt_..." value="{{apiKey}}">
          {{error}}
        </div>
        
        <button type="submit" class="btn-submit">Authorize Connector</button>
      </form>
      
      <div class="footer-text">
        Need an API key? <a href="https://app.preceptai.co.uk/auth" target="_blank" rel="noopener noreferrer">Sign up for Precept</a> or find your key on the <a href="https://app.preceptai.co.uk/developer" target="_blank" rel="noopener noreferrer">Developer Dashboard</a>.<br>
        By authorizing, you agree to Precept's <a href="https://www.preceptai.co.uk/terms" target="_blank" rel="noopener noreferrer">Terms of Service</a> and <a href="https://www.preceptai.co.uk/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.<br>
        Support: <a href="mailto:support@preceptai.co.uk">support@preceptai.co.uk</a>
      </div>
    </div>
  </div>
</body>
</html>
`;

function renderAuthorizeHtml(params: {
  client_id: string;
  redirect_uri: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
  csrf_token: string;
  apiKey?: string;
  error?: string;
}) {
  let errorHtml = "";
  if (params.error) {
    errorHtml = `
      <div class="error-msg">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        ${escapeHtml(params.error)}
      </div>
    `;
  }

  // All user-controlled values are HTML-escaped to prevent XSS
  return AUTHORIZE_HTML_TEMPLATE.replace(
    "{{client_id}}",
    escapeHtml(params.client_id || ""),
  )
    .replace("{{redirect_uri}}", escapeHtml(params.redirect_uri || ""))
    .replace("{{state}}", escapeHtml(params.state || ""))
    .replace("{{code_challenge}}", escapeHtml(params.code_challenge || ""))
    .replace(
      "{{code_challenge_method}}",
      escapeHtml(params.code_challenge_method || ""),
    )
    .replace("{{csrf_token}}", escapeHtml(params.csrf_token || ""))
    .replace("{{apiKey}}", escapeHtml(params.apiKey || ""))
    .replace("{{error}}", errorHtml);
}

// Validate API Key using Precept API endpoint
async function validateApiKey(apiKey: string): Promise<boolean> {
  try {
    const preceptApiUrl =
      process.env.PRECEPT_API_URL || "https://api.preceptai.co.uk";
    await axios.get(`${preceptApiUrl}/v1/jobs`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      params: { limit: 1 },
    });
    return true;
  } catch (error: any) {
    if (
      error.response &&
      (error.response.status === 401 || error.response.status === 403)
    ) {
      return false;
    }
    // For other connection issues, allow proceeding so that temporary downtime doesn't brick setup
    return true;
  }
}

// Precept web app that handles sign-in / sign-up for the OAuth flow
const WEB_APP_URL = (
  process.env.WEB_APP_URL || "https://app.preceptai.co.uk"
).replace(/\/$/, "");

// How long a user has to sign in or sign up on the web app (incl. org setup)
const PENDING_AUTH_TTL = 30 * 60; // 30 minutes

// Display name for the connecting client, shown on the web app's connect page
function getClientLabel(redirectUri: string, clientId?: string): string {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol === "cursor:") return "Cursor";
    const hostname = parsed.hostname.toLowerCase();
    const matches = (domain: string) =>
      hostname === domain || hostname.endsWith(`.${domain}`);
    if (matches("claude.ai") || matches("claude.com")) return "Claude";
    if (matches("chatgpt.com") || matches("openai.com")) return "ChatGPT";
    if (
      matches("oauth-redirect.googleusercontent.com") ||
      matches("oauth-redirect-sandbox.googleusercontent.com") ||
      matches("oauth-redirect-test.googleusercontent.com")
    ) {
      return "Gemini";
    }
    if (matches("antigravity.google") || matches("antigravity.com")) {
      return "Antigravity";
    }
    if (matches("cursor.com")) return "Cursor";
    if (matches("agent.meta.ai") || matches("meta.ai")) return "Meta AI";
    if (matches("vscode.dev")) return "VS Code";
  } catch {
    // fall through
  }

  const cid = (clientId || "").toLowerCase();
  if (cid.includes("claude")) return "Claude";
  if (cid.includes("anthropic")) return "Anthropic";
  if (cid.includes("chatgpt") || cid.includes("openai")) return "ChatGPT";
  if (cid.includes("antigravity")) return "Antigravity";
  if (cid.includes("gemini")) return "Gemini";
  if (cid.includes("cursor")) return "Cursor";
  if (cid.includes("meta") || cid.includes("muse")) return "Meta AI";
  if (cid.includes("vscode")) return "VS Code";

  return "your AI assistant";
}

function renderMessageHtml(title: string, message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Precept</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; padding: 16px; box-sizing: border-box; }
    .card { max-width: 420px; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 32px; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 12px; }
    p { font-size: 14px; line-height: 1.6; color: #475569; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`;
}

const EXPIRED_REQUEST_MESSAGE =
  "This connection request has expired or was already used. Please start connecting Precept again from your AI assistant.";

// Issue a short-lived auth code for a validated API key and redirect back to the client.
// redirectUri must already be validated against the allowlist.
async function issueAuthCodeAndRedirect(
  res: express.Response,
  tokenStore: ITokenStore,
  jwtSecret: string,
  params: {
    apiKey: string;
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
  },
) {
  const authCode = crypto.randomBytes(24).toString("hex");

  // Encrypt the API key before storing (so it's never plaintext in Redis/memory)
  const encryptedApiKey = encrypt(params.apiKey, jwtSecret);

  await tokenStore.setAuthCode(
    authCode,
    {
      encryptedApiKey,
      codeChallenge: params.codeChallenge,
      clientId: params.clientId,
      redirectUri: params.redirectUri,
    },
    300, // 5 minutes TTL
  );

  const safeRedirectUri = new URL(params.redirectUri);
  safeRedirectUri.searchParams.set("code", authCode);
  safeRedirectUri.searchParams.set("state", params.state);
  res.redirect(safeRedirectUri.toString());
}

async function main() {
  if (transportType === "http") {
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));

    const allowedHostsRaw = process.env.ALLOWED_HOSTS || "localhost,127.0.0.1";
    const allowedHosts = allowedHostsRaw.split(",").map((h) => {
      let cleaned = h.trim().toLowerCase();
      // Auto-strip schemes if user accidentally configured them (e.g. https://domain.com)
      cleaned = cleaned.replace(/^https?:\/\//, "");
      // Auto-strip any trailing path segments
      cleaned = cleaned.split("/")[0];
      // Auto-strip any ports
      cleaned = cleaned.split(":")[0];
      return cleaned;
    });


    // JWT key setup
    const jwtSecret =
      process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex");
    if (!process.env.JWT_SECRET) {
      console.warn(
        "WARNING: JWT_SECRET environment variable is not set. A random secret has been generated, but active tokens will be invalidated upon server restart.",
      );
    }

    // NO_SECURITY guard — refuse to start in production mode
    const noSecurity = process.env.NO_SECURITY === "true";
    if (noSecurity) {
      if (process.env.NODE_ENV === "production") {
        console.error(
          "FATAL: NO_SECURITY=true is not allowed in production. Refusing to start.",
        );
        process.exit(1);
      }
      console.warn(
        "⚠️  WARNING: NO_SECURITY=true — OAuth is DISABLED. " +
          "All /mcp requests will use the server-level PRECEPT_API_KEY. " +
          "This should ONLY be used for local development.",
      );
    }

    // Provision stateful/stateless code store
    const tokenStore = process.env.REDIS_URL
      ? new RedisTokenStore(process.env.REDIS_URL)
      : new MemoryTokenStore();

    // Token lifetimes
    const ACCESS_TOKEN_TTL = 60 * 60; // 1 hour
    const REFRESH_TOKEN_TTL = 90 * 24 * 60 * 60; // 90 days

    // ──────────────────────────────────────────
    // OAuth Metadata Discovery Endpoints
    // ──────────────────────────────────────────
    app.get("/.well-known/oauth-protected-resource", (req, res) => {
      const baseUrl = getBaseUrl(req);
      res.json({
        resource: `${baseUrl}/mcp`,
        authorization_servers: [baseUrl],
        scopes_supported: ["precept"],
        bearer_methods_supported: ["header"],
        resource_name: "Precept MCP Server",
      });
    });

    app.get(
      [
        "/.well-known/oauth-authorization-server",
        "/.well-known/openid-configuration",
      ],
      (req, res) => {
        const baseUrl = getBaseUrl(req);
        res.json({
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/authorize`,
          token_endpoint: `${baseUrl}/token`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: [
            "none",
            "client_secret_post",
            "client_secret_basic",
          ],
        });
      },
    );

    // ──────────────────────────────────────────
    // OpenAI Apps Challenge (Domain Verification)
    // ──────────────────────────────────────────
    app.get(
      ["/.well-known/openai-apps-challenge", "/.well-known/openai-apps"],
      (req, res) => {
        const token = process.env.OPENAI_APPS_CHALLENGE_TOKEN || "";
        res.type("text/plain").send(token);
      },
    );

    // ──────────────────────────────────────────
    // GET /authorize (Render UI)
    // ──────────────────────────────────────────
    app.get("/authorize", async (req, res) => {
      const {
        client_id,
        redirect_uri,
        response_type,
        state,
        code_challenge,
        code_challenge_method,
      } = req.query;

      console.log(`[OAuth /authorize GET] Initiating auth flow. client_id=${client_id}, redirect_uri=${redirect_uri}`);

      if (!client_id || !redirect_uri || !state || !code_challenge) {
        console.warn("[OAuth /authorize GET] Missing required OAuth parameters");
        res
          .status(400)
          .send(
            "Bad Request: Missing OAuth parameters client_id, redirect_uri, state, or code_challenge",
          );
        return;
      }

      if (response_type !== "code") {
        res
          .status(400)
          .send("Bad Request: Only response_type='code' is supported");
        return;
      }

      if (code_challenge_method && code_challenge_method !== "S256") {
        res
          .status(400)
          .send("Bad Request: Only S256 code challenge method is supported");
        return;
      }

      // Validate redirect_uri against allowlist
      const redirectUriStr = String(redirect_uri);
      if (!isRedirectUriAllowed(redirectUriStr)) {
        res
          .status(400)
          .send(
            "Bad Request: redirect_uri is not allowed. Check ALLOWED_REDIRECT_DOMAINS configuration.",
          );
        return;
      }

      // Park the request and send the user to the web app to sign in or sign up.
      // The web app mints a connector API key and posts it to /authorize/complete.
      const requestId = crypto.randomBytes(24).toString("hex");
      await tokenStore.setPendingAuth(
        requestId,
        {
          clientId: String(client_id),
          redirectUri: redirectUriStr,
          state: String(state),
          codeChallenge: String(code_challenge),
          codeChallengeMethod: String(code_challenge_method || "S256"),
        },
        PENDING_AUTH_TTL,
      );

      const connectUrl = new URL(`${WEB_APP_URL}/connect/mcp`);
      connectUrl.searchParams.set("request", requestId);
      connectUrl.searchParams.set(
        "client",
        getClientLabel(redirectUriStr, String(client_id)),
      );
      res.redirect(connectUrl.toString());
    });

    // ──────────────────────────────────────────
    // GET /authorize/key (Fallback: paste an existing API key)
    // ──────────────────────────────────────────
    app.get("/authorize/key", async (req, res) => {
      const requestId = String(req.query.request || "");
      const pending = requestId
        ? await tokenStore.getPendingAuth(requestId)
        : null;
      if (!pending) {
        res
          .status(400)
          .send(renderMessageHtml("Link expired", EXPIRED_REQUEST_MESSAGE));
        return;
      }

      res.send(
        renderAuthorizeHtml({
          client_id: pending.clientId,
          redirect_uri: pending.redirectUri,
          state: pending.state,
          code_challenge: pending.codeChallenge,
          code_challenge_method: pending.codeChallengeMethod,
          csrf_token: generateCsrfToken(jwtSecret),
        }),
      );
    });

    // ──────────────────────────────────────────
    // POST /authorize/complete (Web app hands back a connector API key)
    // ──────────────────────────────────────────
    app.post("/authorize/complete", async (req, res) => {
      const { request_id, api_key } = req.body;

      if (!request_id || !api_key) {
        res.status(400).send("Bad Request: Missing request_id or api_key");
        return;
      }

      // The request id is an unguessable, single-use nonce bound to the stored
      // OAuth parameters, so it doubles as the CSRF token for this POST.
      const pending = await tokenStore.getPendingAuth(String(request_id));
      if (!pending) {
        console.warn("[OAuth /authorize/complete] Unknown or expired request_id");
        res
          .status(400)
          .send(renderMessageHtml("Link expired", EXPIRED_REQUEST_MESSAGE));
        return;
      }

      const isValid = await validateApiKey(String(api_key));
      if (!isValid) {
        console.warn("[OAuth /authorize/complete] Precept API Key validation failed");
        res
          .status(400)
          .send(
            renderMessageHtml(
              "Could not connect",
              "We couldn't verify your Precept API key. Please go back and try connecting again.",
            ),
          );
        return;
      }

      // Consume the request atomically so it can only complete once
      const consumed = await tokenStore.getAndRemovePendingAuth(
        String(request_id),
      );
      if (!consumed || !isRedirectUriAllowed(consumed.redirectUri)) {
        res
          .status(400)
          .send(renderMessageHtml("Link expired", EXPIRED_REQUEST_MESSAGE));
        return;
      }

      console.log(
        `[OAuth /authorize/complete] Issuing auth code. client_id=${consumed.clientId}`,
      );
      await issueAuthCodeAndRedirect(res, tokenStore, jwtSecret, {
        apiKey: String(api_key),
        clientId: consumed.clientId,
        redirectUri: consumed.redirectUri,
        state: consumed.state,
        codeChallenge: consumed.codeChallenge,
      });
    });

    // ──────────────────────────────────────────
    // POST /authorize (Submit API Key)
    // ──────────────────────────────────────────
    app.post("/authorize", async (req, res) => {
      const {
        client_id,
        redirect_uri,
        state,
        code_challenge,
        code_challenge_method,
        apiKey,
        _csrf,
      } = req.body;

      console.log(`[OAuth /authorize POST] Form submitted. client_id=${client_id}`);

      if (!client_id || !redirect_uri || !state || !code_challenge || !apiKey) {
        console.warn("[OAuth /authorize POST] Missing required form fields");
        res.status(400).send("Bad Request: Missing required form parameters");
        return;
      }

      // Verify CSRF token
      if (!_csrf || !verifyCsrfToken(_csrf, jwtSecret)) {
        console.warn("[OAuth /authorize POST] CSRF validation failed");
        res
          .status(403)
          .send(
            "Forbidden: Invalid or expired CSRF token. Please reload the page and try again.",
          );
        return;
      }

      // Re-validate redirect_uri on the POST side too
      if (!isRedirectUriAllowed(redirect_uri)) {
        console.warn(`[OAuth /authorize POST] redirect_uri is not allowed: ${redirect_uri}`);
        res.status(400).send("Bad Request: redirect_uri is not allowed.");
        return;
      }

      const isValid = await validateApiKey(apiKey);
      if (!isValid) {
        console.warn("[OAuth /authorize POST] Precept API Key validation failed");
        // Re-generate CSRF token for the retry form
        const csrfToken = generateCsrfToken(jwtSecret);
        res.send(
          renderAuthorizeHtml({
            client_id,
            redirect_uri,
            state,
            code_challenge,
            code_challenge_method,
            csrf_token: csrfToken,
            apiKey,
            error:
              "Invalid Precept API Key. Please double check and try again.",
          }),
        );
        return;
      }

      console.log("[OAuth /authorize POST] Precept API Key is valid. Issuing auth code.");
      // Note: redirect_uri has already been validated against the allowlist above
      await issueAuthCodeAndRedirect(res, tokenStore, jwtSecret, {
        apiKey,
        clientId: client_id,
        redirectUri: redirect_uri,
        state,
        codeChallenge: code_challenge,
      });
    });

    app.post("/token", async (req, res) => {
      const grantType = req.body.grant_type || req.query.grant_type;

      console.log(`[OAuth /token] Request received. grant_type=${grantType}`);

      if (grantType === "authorization_code") {
        let client_id = req.body.client_id;
        const redirect_uri = req.body.redirect_uri;
        const { code, code_verifier } = req.body;

        // Support client_secret_basic (Basic Auth header)
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith("Basic ")) {
          try {
            const credentials = Buffer.from(authHeader.split(" ")[1], "base64").toString("utf-8");
            const parts = credentials.split(":");
            if (parts[0]) {
              client_id = parts[0];
              console.log("[OAuth /token] Extracted client_id from Basic Auth header:", client_id);
            }
          } catch (e) {
            console.error("[OAuth /token] Failed to parse Basic Auth header:", e);
          }
        }

        if (!code || !code_verifier) {
          console.warn("[OAuth /token] Missing code or code_verifier in request");
          res
            .status(400)
            .json({
              error: "invalid_request",
              error_description: "Missing code or code_verifier",
            });
          return;
        }

        const data = await tokenStore.getAndRemoveAuthCode(code);

        if (!data) {
          console.warn("[OAuth /token] Authorization code not found (expired or invalid)");
          res
            .status(400)
            .json({
              error: "invalid_grant",
              error_description: "Invalid or expired authorization code",
            });
          return;
        }

        // Validate client_id if present
        if (client_id && data.clientId !== client_id) {
          console.warn(`[OAuth /token] Mismatched client_id: expected ${data.clientId}, got ${client_id}`);
          res
            .status(400)
            .json({
              error: "invalid_grant",
              error_description: "Mismatched client_id",
            });
          return;
        }

        // Validate redirect_uri if present
        if (redirect_uri && data.redirectUri !== redirect_uri) {
          console.warn(`[OAuth /token] Mismatched redirect_uri: expected ${data.redirectUri}, got ${redirect_uri}`);
          res
            .status(400)
            .json({
              error: "invalid_grant",
              error_description: "Mismatched redirect_uri",
            });
          return;
        }


        // Verify PKCE
        const calculatedChallenge = generateCodeChallenge(code_verifier);
        if (calculatedChallenge !== data.codeChallenge) {
          console.warn("[OAuth /token] PKCE verification failed");
          res
            .status(400)
            .json({
              error: "invalid_grant",
              error_description: "PKCE verification failed",
            });
          return;
        }

        console.log("[OAuth /token] Code exchanged successfully. Generating token payload.");
        // The API key is already encrypted in the token store — carry it forward into the JWT
        const accessToken = signJwt(

          {
            sub: data.clientId,
            apiKey: data.encryptedApiKey,
            client_id: data.clientId,
            exp: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL,
          },
          jwtSecret,
        );

        const refreshToken = signJwt(
          {
            sub: data.clientId,
            apiKey: data.encryptedApiKey,
            client_id: data.clientId,
            exp: Math.floor(Date.now() / 1000) + REFRESH_TOKEN_TTL,
          },
          jwtSecret,
        );

        res.json({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL,
          refresh_token: refreshToken,
        });
      } else if (grantType === "refresh_token") {
        const { refresh_token } = req.body;

        if (!refresh_token) {
          res
            .status(400)
            .json({
              error: "invalid_request",
              error_description: "Missing refresh_token",
            });
          return;
        }

        const payload = verifyJwt(refresh_token, jwtSecret);
        if (!payload || !payload.apiKey) {
          res
            .status(400)
            .json({
              error: "invalid_grant",
              error_description: "Invalid or expired refresh token",
            });
          return;
        }

        // Issue new tokens (carry forward the encrypted API key)
        const newAccessToken = signJwt(
          {
            sub: payload.client_id,
            apiKey: payload.apiKey,
            client_id: payload.client_id,
            exp: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL,
          },
          jwtSecret,
        );

        const newRefreshToken = signJwt(
          {
            sub: payload.client_id,
            apiKey: payload.apiKey,
            client_id: payload.client_id,
            exp: Math.floor(Date.now() / 1000) + REFRESH_TOKEN_TTL,
          },
          jwtSecret,
        );

        res.json({
          access_token: newAccessToken,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL,
          refresh_token: newRefreshToken,
        });
      } else {
        res
          .status(400)
          .json({
            error: "unsupported_grant_type",
            error_description:
              "Only authorization_code and refresh_token are supported",
          });
      }
    });

    // Map to store transports by session ID
    const transports = new Map<string, StreamableHTTPServerTransport>();

    // Expose MCP endpoint (handles GET for SSE stream, POST/DELETE for messages)
    app.all("/mcp", async (req, res) => {
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      const toolName = req.body?.params?.name ? ` -> ${req.body.params.name}` : "";
      const method = req.body?.method || req.method;
      console.log(`[MCP] Incoming request: method=${method}${toolName}, http=${req.method}, sessionId=${sessionId || "none"}, host=${req.headers.host}`);

      // DNS Rebinding / Host validation
      const hostHeader = req.headers.host;
      if (hostHeader) {
        const host = hostHeader.split(":")[0];
        if (!allowedHosts.includes(host) && !allowedHosts.includes("*")) {
          console.warn(`[MCP] Host header check failed. host=${host}, allowedHosts=${JSON.stringify(allowedHosts)}`);
          res.status(403).send("Forbidden: Invalid host header");
          return;
        }
      }

      let apiKey: string | undefined;

      if (!noSecurity) {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith("Bearer ")) {
          console.warn("[MCP Auth] Unauthorized: Missing or invalid Bearer token");
          const baseUrl = getBaseUrl(req);
          res.setHeader(
            "WWW-Authenticate",
            `Bearer error="invalid_token", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
          );
          res
            .status(401)
            .json({
              error: "invalid_token",
              error_description: "Missing or invalid authorization token",
            });
          return;
        }

        const token = authHeader.split(" ")[1];
        if (!token) {
          console.warn("[MCP Auth] Unauthorized: Malformed Bearer token");
          res
            .status(401)
            .json({
              error: "invalid_token",
              error_description: "Malformed Bearer token",
            });
          return;
        }

        const payload = verifyJwt(token, jwtSecret);
        if (!payload || !payload.apiKey) {
          console.warn("[MCP Auth] Unauthorized: Invalid or expired JWT payload");
          const baseUrl = getBaseUrl(req);
          res.setHeader(
            "WWW-Authenticate",
            `Bearer error="invalid_token", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
          );
          res
            .status(401)
            .json({
              error: "invalid_token",
              error_description: "Invalid or expired authorization token",
            });
          return;
        }

        try {
          apiKey = decrypt(payload.apiKey, jwtSecret);
          console.log(`[MCP Auth] Token verified successfully for client_id=${payload.client_id || payload.sub}. Decrypted API key prefix=${apiKey ? apiKey.slice(0, 8) + "..." : "none"}`);
        } catch (err) {
          console.error("[MCP Auth] Failed to decrypt API key from token:", err);
          res
            .status(401)
            .json({
              error: "invalid_token",
              error_description: "Failed to decrypt API Key",
            });
          return;
        }
      }

      // Ensure the Accept header includes text/event-stream to prevent 406 Not Acceptable
      // errors from strict validation in StreamableHTTPServerTransport
      const acceptHeader = req.headers.accept || "";
      if (!acceptHeader.includes("text/event-stream")) {
        req.headers.accept = acceptHeader
          ? `${acceptHeader}, text/event-stream`
          : "application/json, text/event-stream";
      }

      try {
        let transport: StreamableHTTPServerTransport;

        const isInitReq = req.body && (
          req.body.method === "initialize" || 
          (Array.isArray(req.body) && req.body.some((b: any) => b.method === "initialize"))
        );

        if (sessionId && transports.has(sessionId)) {
          console.log(`[MCP Transport] Reusing active stateful session: ${sessionId}`);
          transport = transports.get(sessionId)!;
        } else if (!sessionId && req.method === "POST" && isInitReq) {
          console.log("[MCP Transport] Initializing new stateful session");
          // Initialize streamable HTTP transport in stateful SSE mode
          transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
          });
          
          const srv = new McpServer(
            {
              name: "precept-mcp-server",
              version: SERVER_VERSION,
            },
            {
              instructions: PRECEPT_INSTRUCTIONS,
            }
          );
          registerAllTools(srv, SERVER_VERSION);
          
          await srv.connect(transport);
          
          // Capture the session ID after the initialize request is handled
          const originalHandleRequest = transport.handleRequest.bind(transport);
          transport.handleRequest = async (webReq: any, webRes: any, body: any) => {
            const result = await originalHandleRequest(webReq, webRes, body);
            if ((transport as any).sessionId) {
              transports.set((transport as any).sessionId, transport);
              console.log(`[MCP Transport] Stored stateful session: ${(transport as any).sessionId} (active sessions: ${transports.size})`);
            }
            return result;
          };

          transport.onclose = () => {
            if ((transport as any).sessionId) {
              transports.delete((transport as any).sessionId);
              console.log(`[MCP Transport] Closed and deleted session: ${(transport as any).sessionId}`);
            }
          };
        } else {
          // Stateless fallback: either client is stateless or container restarted losing in-memory session.
          // Handle request using a per-request stateless transport so tool execution succeeds seamlessly.
          console.log(`[MCP Transport] Using stateless transport fallback (sessionId=${sessionId || "none"}, method=${method}${toolName})`);
          transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
          });
          
          const srv = new McpServer(
            {
              name: "precept-mcp-server",
              version: SERVER_VERSION,
            },
            {
              instructions: PRECEPT_INSTRUCTIONS,
            }
          );
          registerAllTools(srv, SERVER_VERSION);
          await srv.connect(transport);
        }

        // Wrap request in AsyncLocalStorage context so tools can access user's individual API key
        await apiKeyStorage.run(apiKey, async () => {
          await transport.handleRequest(req, res, req.body);
          console.log(`[MCP] Request completed successfully for method=${method}${toolName}`);
        });
      } catch (error) {
        console.error(`[MCP Error] Error handling MCP request for method=${method}${toolName}:`, error);
        if (!res.headersSent) {
          res.status(500).send("Internal Server Error");
        }
      }
    });

    const port = parseInt(process.env.PORT || "3000", 10);
    app.listen(port, () => {
      console.error(`Precept MCP Server listening over HTTP on port ${port}`);
      console.error(`Endpoint: http://localhost:${port}/mcp`);
    });
  } else {
    // Stdio Server Transport (default)
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Precept MCP Server running over stdio");
  }
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
