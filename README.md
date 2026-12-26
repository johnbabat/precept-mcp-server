# Precept MCP Server

[![npm version](https://img.shields.io/npm/v/@preceptai/mcp-server.svg)](https://www.npmjs.com/package/@preceptai/mcp-server)
[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](https://opensource.org/licenses/MIT)
[![Model Context Protocol](https://img.shields.io/badge/MCP-Standard-blue.svg)](https://modelcontextprotocol.io)

Expose [Precept's](https://preceptai.co.uk) enterprise B2B lead discovery, company intelligence, signal monitoring, and automated LinkedIn outreach directly inside AI assistants like **Claude (Web & Desktop)**, **ChatGPT**, **Cursor**, and **Codex**.

This server implements the open [Model Context Protocol (MCP)](https://modelcontextprotocol.io) specification. It enables LLMs to search millions of verified decision makers, enrich contact details via a 140+ provider waterfall, monitor hiring and career moves, and orchestrate automated outreach campaigns without leaving the conversation.

---

## Architecture & Transports

Precept MCP Server supports dual-transport bootstrapping:

- **Streamable HTTP (Remote OAuth 2.1)**: Hosted endpoint for cloud AI platforms (**Claude.ai**, **ChatGPT**), enterprise agents, and browser clients. Uses standard OAuth 2.1 with PKCE.
- **`stdio` (Local CLI)**: Standard input/output transport for local developer tools (**Claude Desktop**, **Cursor**, **Codex**, CLI agents) powered by `npx -y @preceptai/mcp-server`.

All heavy data operations are **non-blocking and asynchronous**: jobs immediately return an `enrichment_id` (`jobId`), and the assistant polls progress via `precept_get_job_status` until complete. This prevents LLM client timeouts on deep web research and waterfall data lookups.

---

## Available Tools

Precept MCP Server exposes **14 specialized tools** organized across lead discovery, account intelligence, signal subscriptions, outreach automation, and system utilities:

### 1. Lead & Contact Discovery

| Tool | Description |
| :--- | :--- |
| `precept_search_leads` | Search and discover business leads using natural language queries (e.g. *"Marketing heads at SaaS companies in California with 50-200 employees"*). Supports optional waterfall contact enrichment (verified emails and direct dials) and AI-generated prospect profiles. |
| `precept_get_leads_from_post_search` | Discover high-intent prospects actively posting about specific topics on LinkedIn over the past 24 hours, week, or month (`0.1 credits` per lead by default; set `findFullProfile: true`, or filter by `location`, for full profile at `1.1 credits` per lead). Checks each person against your own saved ICP by default (`aiFilter`). |
| `precept_get_post_engagers` | Get everyone who commented on or reacted to a specific LinkedIn post from its URL, with their reaction type, comment text and comment time. 1 credit per person returned. |
| `precept_enrich_leads` | Enrich a specific list of contacts using LinkedIn URLs or name + company details. Delivers verified emails, phone numbers, professional summary, top problems, and strategic initiatives. |

### 2. Company & Account Intelligence

| Tool | Description |
| :--- | :--- |
| `precept_search_companies` | Discover accounts matching specific criteria (industry, headcount, geography, revenue, recent funding, tech stack). Optionally extracts key department heads and employee breakdowns. |
| `precept_get_company_insights` | Retrieve deep structured intelligence on target accounts: decision makers across 40 canonical departments, installed technologies, funding history, revenue, employee growth trends, and department ratios. |

### 3. Hiring & Market Signal Subscriptions

| Tool | Description |
| :--- | :--- |
| `precept_job_posting_subscriptions` | Monitor real-time hiring triggers on a 7–30 day schedule via natural language queries (*"active AI or ML jobs in healthcare"*) or up to 100 target accounts. Extracts up to 10 deduplicated decision makers per hiring company, sends compact email digests by default when no `webhookUrl` is set, returns a direct `dashboardUrl`, and supports `get`, `history`, `run_now`, `update`, `list`, and `delete`. |
| `precept_lead_subscriptions` | Track up to 150 target decision makers per organization on a 7–30 day schedule for job changes, promotions, relevant LinkedIn posts, and relevant LinkedIn comments, with AI-generated Email (PIPE) and LinkedIn DM (SHIP) outreach templates. Sends compact email digests by default when no `webhookUrl` is set, returns a direct `dashboardUrl`, auto-resumes after low-credit top-ups, and supports `get`, `history`, `run_now`, `update`, `list`, and `delete`. |

### 4. Automated LinkedIn Outreach (Chrome Extension)

| Tool | Description |
| :--- | :--- |
| `precept_get_extension_status` | Checks if the user's [Precept Chrome Extension](https://chromewebstore.google.com/detail/precept/mlhpcomoechogpgbmjgpfenbmpflcfig) is installed and active. Required before launching outreach. |
| `precept_campaign_queue` | Invite campaigns (connection requests, optionally with a note) and message campaigns (a direct message to each person; people not connected are invited first). Save a message campaign as a draft to review and launch in Precept, or start one straight away; list, check progress and each person's status, change or remove anyone not yet contacted, pause, resume and cancel. Sent by the Chrome extension in the background, paced to protect the LinkedIn account. To message one person, queue a campaign of one. |

### 5. Utility & System

| Tool | Description |
| :--- | :--- |
| `precept_get_job_status` | Polls progress and retrieves complete structured results for any async search or enrichment job. Returns progress percentages while processing and full datasets upon completion. |
| `precept_company_profile` | View your company's description and your own ideal customer profile (ICP). Change your ICP any time; admins can also change the description. Free. |
| `precept_check_credits` | Checks remaining account credit balance and connector version status before initiating operations. |
| `precept_check_version` | Returns the version of the Precept MCP server that is currently running. |

---

## How It Works (Async Non-Blocking Pattern)

```
User: "Find 20 VP of Sales at fintech companies in New York"
  │
  ▼
LLM calls `precept_check_credits` → verifies sufficient balance
  │
  ▼
LLM calls `precept_search_leads` → returns { enrichment_id: "job_94827" }
  │
  ▼
LLM polls `precept_get_job_status("job_94827")` every 4s (up to 150 attempts / 10m)
  │ Updates user with progress every ~1 minute
  ▼
Job completes → LLM presents full structured table/artifact with contacts
  │
  ▼
Follow-up: LLM offers to enrich phone numbers or queue LinkedIn outreach
```

---

## Client Setup

### Option A: Remote Setup (Claude.ai Web, Claude Desktop App, & ChatGPT)

Both **Claude (Web & Desktop apps)** and **ChatGPT** connect to Precept via remote **Streamable HTTP** using OAuth 2.1. You sign in to Precept (or create a free account) in a browser window when you connect; there's no API key to copy, as Precept creates one for the connector. New accounts start on the Starter trial (no card needed). Once added in your Claude account, connectors automatically sync across web, desktop, and mobile.

#### 1. Claude (Web & Desktop App)
1. In Claude.ai or the Claude Desktop app, open **Settings** → **Connectors** → **Add custom connector** and fill in:
   - **Name:** `Precept AI`
   - **MCP server URL:** `https://precept-mcp-server-production.up.railway.app/mcp`

   Click **Continue**.
2. Leave the options Claude detects (**Sign in now**, **Use your own OAuth client**) as they are, enter the OAuth client ID `claude`, leave the client secret blank, and click **Add**.
3. Click **Connect** next to **Precept AI** and sign in to Precept in the window that opens. It closes once you're connected.

Step-by-step screenshots: [preceptai.co.uk/mcp/claude](https://www.preceptai.co.uk/mcp/claude).

#### 2. ChatGPT (Web & Desktop)
1. Go to [chatgpt.com/plugins](https://chatgpt.com/plugins), click **Add**, then **Add custom MCP server**.
2. Fill in:
   - **Name:** `Precept AI`
   - **Server URL** (under Connection): `https://precept-mcp-server-production.up.railway.app/mcp`
   - **Authentication:** `OAuth`
3. Open **Advanced OAuth settings**, choose **User-Defined OAuth Client** as the registration method and **none** as the token auth method, and enter the client ID `chatgpt`. Tick **I understand and want to continue**, then click **Create as a plugin**.
4. Click **Connect Precept AI** and sign in to Precept in the window that opens.

Step-by-step screenshots: [preceptai.co.uk/mcp/openai](https://www.preceptai.co.uk/mcp/openai).

---

### Option B: Local CLI & IDE Setup (Claude Code, Cursor, Codex)

Developer CLI agents and IDEs execute the server locally over `stdio` via `npx` using your API key. To get one:

1. Sign up or log in at [app.preceptai.co.uk](https://app.preceptai.co.uk/auth).
2. Go to the [Precept Developer Dashboard](https://app.preceptai.co.uk/developer).
3. Click **Generate New API Key** and copy your key (`pt_...`).

#### 1. Claude Code (Anthropic CLI)
Run the following in your terminal:
```bash
claude mcp add --env PRECEPT_API_KEY=pt_your_api_key_here precept -- npx -y @preceptai/mcp-server
```
*(Supports `--scope user` to make Precept available globally across all projects, or `--scope project` to save into `.mcp.json`)*.

Prefer the hosted connector instead? Claude Code also supports remote servers:
```bash
claude mcp add --transport http precept https://precept-mcp-server-production.up.railway.app/mcp
```
Then run `/mcp` inside Claude Code and sign in to Precept.

#### 2. Cursor
1. Go to **Settings** → **Features** → **MCP**.
2. Click **+ Add New MCP Server**.
3. Configure:
   - **Name:** `Precept`
   - **Type:** `command`
   - **Command:** `npx -y @preceptai/mcp-server`
4. Set `PRECEPT_API_KEY=pt_your_api_key_here` in your environment or workspace `.env`.

#### 3. Claude Desktop (Alternative: Local `stdio` mode)
If you prefer running the server locally in Claude Desktop instead of using the remote OAuth connector, add this to `claude_desktop_config.json`:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "precept": {
      "command": "npx",
      "args": ["-y", "@preceptai/mcp-server"],
      "env": {
        "PRECEPT_API_KEY": "pt_your_api_key_here"
      }
    }
  }
}
```

#### 4. Codex CLI
Run:
```bash
codex mcp add precept --env PRECEPT_API_KEY=pt_your_api_key_here -- npx -y @preceptai/mcp-server
```

---

## Hosting Your Own Remote Instance

To host your own remote Streamable HTTP server:

```bash
git clone https://github.com/johnbabat/precept-mcp-server.git
cd precept-mcp-server
npm install
npm run build
```

Configure environment variables in `.env`:

```env
PORT=3000
MCP_TRANSPORT=http
ALLOWED_HOSTS=your-domain.com
JWT_SECRET=your-random-32-character-secret
PRECEPT_API_URL=https://api.preceptai.co.uk
```

Start the server:
```bash
npm start
```
The endpoint will be available at `http://your-domain.com:3000/mcp` with full OAuth 2.1 endpoints at `/authorize` and `/token`.

---

## Environment Variables

| Variable | Transport | Default | Description |
| :--- | :--- | :--- | :--- |
| `PRECEPT_API_KEY` | `stdio` | *(required for stdio)* | Your Precept API key (`pt_...`). |
| `MCP_TRANSPORT` | Both | `stdio` | Transport type: `stdio` (local CLI) or `http` (remote streamable HTTP). |
| `PORT` | `http` | `3000` | Port for the HTTP server. |
| `ALLOWED_HOSTS` | `http` | `localhost,127.0.0.1` | Comma-separated allowed hostnames for DNS rebinding protection. |
| `JWT_SECRET` | `http` | *(auto-generated)* | Secret for signing OAuth tokens. **Set this in production** — if omitted, a random secret is generated and all connected users are logged out on every restart. |
| `ALLOWED_REDIRECT_DOMAINS` | `http` | *(see source)* | Comma-separated domains allowed as OAuth `redirect_uri` targets (e.g. Claude and ChatGPT callback domains). |
| `REDIS_URL` | `http` | *(optional)* | Redis connection string for persistent distributed auth code storage. Defaults to in-memory store. |
| `PRECEPT_API_URL` | Both | `https://api.preceptai.co.uk` | Core Precept API endpoint. |
| `WEB_APP_URL` | `http` | `https://app.preceptai.co.uk` | Precept web app that handles sign-in/sign-up during OAuth and mints the connector API key. |

---

## Credits & Pricing

Precept API uses a credit-based model for data operations:

| Operation | Cost |
| :--- | :--- |
| **Lead Search** (basic profile) | `1 credit` / lead (`0.5` when an email or phone is found) |
| **Lead Search with AI Insights** | `1.4 credits` / lead |
| **LinkedIn Post Search** (author name + LinkedIn URL + post) | `0.1 credits` / lead (`1.1 credits` with `findFullProfile: true` or a `location`) |
| **Lead Enrichment** (existing contact, insights on by default) | `1.4 credits` / lead (`0.9` when an email or phone is found); `1` / `0.5` with insights off |
| **Verified Work Email** | `+3.0 credits` / lead |
| **Verified Direct Phone Number** | `+10.0 credits` / lead |
| **Both Email & Phone** | `+13.0 credits` / lead |
| **Company Search / Base Insights** | `0.5 credits` / company |
| **Custom AI Company Query** | `+0.3 credits` / query / company |
| **Company Decision Makers** | `1 credit` / person |
| **Company Tech Stack** | `2.0 credits` / company |
| **Company Revenue / Funding** | `5.0 credits` / company |
| **Job Posting Subscription Monitoring** | `0 credits` for search; `1 credit` / discovered decision maker |
| **Lead Subscription Monitoring** | `1 credit` / monitored lead per check + `0.4 credits` / lead with a detected signal |
| **Post Activity Filter** | `+0.5 credits` / lead |

*Full documentation on credit policies is available at [docs.preceptai.co.uk](https://docs.preceptai.co.uk/essentials/credits).*

---

## Useful Links

- **Precept Web App:** [app.preceptai.co.uk](https://app.preceptai.co.uk)
- **Developer Dashboard:** [app.preceptai.co.uk/developer](https://app.preceptai.co.uk/developer)
- **Official Documentation:** [docs.preceptai.co.uk](https://docs.preceptai.co.uk)
- **Precept MCP Hub:** [preceptai.co.uk/mcp](https://www.preceptai.co.uk/mcp)
- **Chrome Extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/precept/mlhpcomoechogpgbmjgpfenbmpflcfig)
- **GitHub Repository:** [github.com/johnbabat/precept-mcp-server](https://github.com/johnbabat/precept-mcp-server)

---

## License

MIT © Precept AI
