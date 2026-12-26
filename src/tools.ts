import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import axios, { AxiosError } from "axios";
import dotenv from "dotenv";

import { apiKeyStorage } from "./context.js";
import { SERVER_VERSION } from "./version.js";

dotenv.config();

// Results returned by search tools when the caller doesn't pass a limit.
const DEFAULT_RESULT_LIMIT = 30;

const PRECEPT_API_URL =
  process.env.PRECEPT_API_URL || "https://api.preceptai.co.uk";

// Helper to construct API headers
function getHeaders() {
  const currentApiKey = apiKeyStorage.getStore();
  // Use != null so that an explicit key (even if unusual) is respected
  const apiKey =
    currentApiKey != null ? currentApiKey : process.env.PRECEPT_API_KEY;

  if (!apiKey) {
    throw new Error(
      "Precept API Key is not configured. Please authorize the server or set PRECEPT_API_KEY in the environment.",
    );
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

// Helper to format responses
function formatResponse(data: any) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
    structuredContent: data,
  };
}

// Helper to format errors with detailed diagnostics
function formatError(error: any, context: string) {
  let errorMsg: string;
  if (error instanceof AxiosError) {
    const status = error.response?.status
      ? ` (HTTP ${error.response.status})`
      : "";
    const detail =
      error.response?.data?.error ||
      error.response?.data?.message ||
      (typeof error.response?.data === "string" ? error.response.data : "") ||
      error.message;
    errorMsg = `${detail}${status}`;
    console.error(`[Tool Error] Error in ${context}: ${errorMsg}`, {
      status: error.response?.status,
      url: error.config?.url,
      data: error.response?.data,
    });
  } else {
    errorMsg = error?.message || String(error);
    console.error(`[Tool Error] Error in ${context}: ${errorMsg}`);
  }

  return {
    content: [
      {
        type: "text" as const,
        text: `Error ${context}: ${errorMsg}`,
      },
    ],
    isError: true,
  };
}

// Helper to return current running server version metadata
export function checkServerVersion(currentVersion: string = SERVER_VERSION) {
  return {
    serverVersion: currentVersion,
    status: "active",
    message: `Precept MCP server is running v${currentVersion}.`,
  };
}

export const CANONICAL_DEPARTMENTS = [
  "Underwriting",
  "Pricing",
  "Claims",
  "Actuary",
  "Logistics",
  "Risk & Compliance",
  "Sustainability",
  "Health & Safety",
  "Governance & Quality",
  "Procurement & Sourcing",
  "Finance & Accounting",
  "Founder",
  "Information Technology",
  "Security",
  "Innovation",
  "Data & Analytics",
  "Quality Control & Assurance",
  "C-Suite",
  "Sales",
  "CEO",
  "CFO",
  "COO",
  "Company-Secretary",
  "Corporate Secretary",
  "Administrative",
  "Human Resources",
  "Legal",
  "Engineering and Technical",
  "Customer Service",
  "Product",
  "Project Management",
  "Marketing",
  "Design",
  "Operations",
  "Research",
  "Trades",
  "Consulting",
  "Medical",
  "Real Estate",
  "Education",
] as const;

export const departmentEnum = z.enum(CANONICAL_DEPARTMENTS);

export const DEPARTMENTS_DESCRIPTION =
  "Canonical department names from the enum (map broad functions to closest options, e.g. GTM -> Sales, Marketing; Tech -> Engineering and Technical, Information Technology; AI -> Data & Analytics; People -> Human Resources; Leadership -> C-Suite, CEO, COO). Use jobTitles for specific or custom role titles.";

// Shared Zod schema for enrichments object (used in company insights and company search)
const enrichmentsSchema = z
  .object({
    type: z
      .enum([
        "decision_makers",
        "all_employees",
        "employee_count",
        "job_posting_insights",
        "department_ratio",
        "employee_count_change",
        "technology_stack",
        "revenue",
        "recent_funding",
      ])
      .optional()
      .describe(
        "Enrichment type. Company-level: 'technology_stack' (+2), 'revenue' (+5), 'recent_funding' (+5). " +
          "Role-based (requires departments or jobTitles): 'decision_makers' (+1/lead, or 0.5 + found contacts), 'employee_count' (+0.5/role), 'employee_count_change' (+0.5/role), 'department_ratio' (+0.5/role), 'job_posting_insights' (+3/role). " +
          "Directory: 'all_employees' (+1/lead).",
      ),
    departments: z
      .array(departmentEnum)
      .max(40)
      .optional()
      .describe(
        `${DEPARTMENTS_DESCRIPTION} Combined departments + jobTitles max 40.`,
      ),
    jobTitles: z
      .array(z.string())
      .max(40)
      .optional()
      .describe(
        "Specific job titles to target (e.g. 'VP Sales', 'Solutions Architect'). Combined departments + jobTitles max 40.",
      ),
    country: z
      .array(z.string())
      .optional()
      .describe(
        "Filter decision_makers by country names (e.g. ['United States', 'United Kingdom']).",
      ),
    includeContactDetails: z
      .boolean()
      .optional()
      .describe(
        "For decision_makers: find verified emails (+3 found) and phones (+10 found); lowers 1-credit lead base to 0.5 when a contact is found.",
      ),
    decisionMakersLimit: z
      .number()
      .optional()
      .describe("Max decision_makers per company (default 5)."),
    limitType: z
      .enum(["per_role", "overall"])
      .optional()
      .describe(
        "How decisionMakersLimit applies: 'overall' (default, total across roles) or 'per_role' (per department/jobTitle).",
      ),
  })
  .optional()
  .describe("Optional structured company enrichment.");

// Shared Zod schemas for tool outputs (enables structured JSON support in MCP clients)
const asyncJobInitOutputSchema = z
  .object({
    enrichment_id: z
      .string()
      .optional()
      .describe("Job ID to poll with precept_get_job_status"),
    message: z.string().optional(),
    finalLimit: z
      .number()
      .optional()
      .describe("Credit-adjusted item limit if capped"),
  })
  .passthrough()
  .describe("Async job initialization response");

const companyProfileOutputSchema = z
  .object({
    company_name: z.string().optional(),
    description: z.string().optional().describe("Shared company description"),
    icp: z
      .string()
      .optional()
      .describe("The user's own saved ICP (empty if unset)"),
    can_edit_description: z
      .boolean()
      .optional()
      .describe("Whether this user is a company admin who can edit description"),
    previous: z
      .object({
        description: z.string().optional(),
        icp: z.string().optional(),
      })
      .passthrough()
      .optional()
      .describe("Previous values replaced by an update"),
  })
  .passthrough()
  .describe("Company description and user ICP");

const jobStatusOutputSchema = z
  .object({
    enrichment_id: z.string().optional(),
    status: z
      .string()
      .optional()
      .describe("Job lifecycle state ('pending', 'in_progress', 'processing', 'completed', 'failed')"),
    name: z.string().optional(),
    progress: z
      .object({
        completed: z.number().optional(),
        total: z.number().optional(),
        skipped: z.number().optional(),
      })
      .optional(),
    results: z
      .any()
      .optional()
      .describe("Discovered lead or company records when completed"),
    error: z.string().optional().describe("Failure message when status is 'failed'"),
    search_summary: z
      .object({
        requested: z.number().optional(),
        returned: z.number().optional(),
        posts_found: z.number().optional(),
        keyword_matches: z.number().optional(),
        not_a_match: z.number().optional().describe("Dropped by AI filter"),
        locations_checked: z.number().optional(),
        outside_location: z
          .number()
          .optional()
          .describe("Outside target country or unconfirmed location"),
      })
      .passthrough()
      .optional()
      .describe("Post search filtering funnel explaining why fewer leads than limit returned"),
    cost: z
      .object({
        credits: z.number().optional(),
        breakdown: z
          .array(
            z
              .object({
                item: z.string(),
                count: z.number(),
                credits: z.number(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough()
      .optional()
      .describe("Credits billed and itemised breakdown"),
    phones_found: z.number().optional(),
    emails_found: z.number().optional(),
  })
  .passthrough()
  .describe("Job status, progress, cost, and results");

const checkCreditsOutputSchema = z
  .object({
    credits: z.number().optional().describe("Available account credits"),
    versionStatus: z
      .object({
        serverVersion: z.string().optional(),
        status: z.string().optional(),
        message: z.string().optional(),
      })
      .optional(),
  })
  .passthrough()
  .describe("Credit balance and MCP server version");

const checkVersionOutputSchema = z
  .object({
    serverVersion: z.string().optional(),
    status: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough()
  .describe("Running MCP server version");

const leadInputSchema = z.object({
  linkedinUrl: z.string().describe("LinkedIn profile URL"),
  name: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  company: z.string().optional(),
  title: z.string().optional(),
  note: z
    .string()
    .optional()
    .describe("Personalized connection note for this lead (invite campaigns, max 300 chars)"),
  messages: z
    .array(z.string())
    .optional()
    .describe("Up to 4 sequential direct messages for this lead, sent in order (instead of 'message')"),
  message: z
    .string()
    .optional()
    .describe("Approved direct message for this lead (message campaigns, up to 8000 chars)"),
});

const extensionStatusOutputSchema = z
  .object({
    installed: z.boolean(),
    active: z
      .boolean()
      .describe("Checked in with Precept within the last 10 minutes"),
    lastSeenAt: z.string().nullable().optional(),
    version: z.string().nullable().optional(),
    chromeStoreUrl: z.string(),
    message: z.string(),
  })
  .passthrough()
  .describe("Precept Chrome extension status");

const campaignViewSchema = z
  .object({
    id: z.string(),
    type: z.enum(["invite", "message"]).optional(),
    name: z.string(),
    status: z
      .string()
      .describe("running, paused, queued, completed, cancelled (plus preparing or waiting for message campaigns)"),
    queuePosition: z.number().optional(),
    queuePaused: z
      .boolean()
      .optional()
      .describe("Entire queue of this type is paused by the user"),
    pauseReason: z.string().nullable().optional(),
    resumeAt: z.string().nullable().optional(),
    linkedCampaignId: z.string().nullable().optional(),
    progress: z.object({}).passthrough().optional(),
  })
  .passthrough();

const campaignQueueOutputSchema = z
  .object({
    extension: extensionStatusOutputSchema.optional(),
    inviteCampaigns: z.array(campaignViewSchema).optional(),
    messageCampaigns: z.array(campaignViewSchema).optional(),
    pacing: z
      .object({})
      .passthrough()
      .optional()
      .describe("Message queue pacing rules (dailyLimit, minutesBetweenMessages)"),
    campaign: campaignViewSchema
      .optional()
      .describe("Target campaign (includes live pacing.sentLast24Hours and pacing.nextSend on active message campaign)"),
    recipients: z
      .array(z.object({}).passthrough())
      .optional()
      .describe(
        "Paginated campaign or draft recipients with delivery status and message/note details (AI-written draft recipients also include 'edited': true/false)",
      ),
    nextCursor: z
      .string()
      .nullable()
      .optional()
      .describe("Pass as 'cursor' to 'get' for the next page"),
    draft: z
      .object({
        id: z.string(),
        name: z.string(),
        recipientCount: z.number().optional(),
        reviewUrl: z
          .string()
          .describe("URL to review, optionally add voice notes, and launch the draft in Precept"),
      })
      .passthrough()
      .optional(),
    drafts: z
      .array(
        z
          .object({ id: z.string(), name: z.string(), reviewUrl: z.string() })
          .passthrough(),
      )
      .optional(),
    skipped: z
      .array(z.object({ index: z.number(), reason: z.string() }).passthrough())
      .optional()
      .describe("Leads excluded from the campaign/draft and reason"),
    notConnectedPolicy: z.string().optional(),
    estimatedDays: z.number().optional(),
    warning: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough()
  .describe("Campaign or draft operation result");

const subscriptionCompanySchema = z
  .object({
    companyName: z.string().describe("Company name"),
    companyWebsite: z
      .string()
      .optional()
      .describe("Company website domain or URL (e.g. 'stripe.com')"),
    companyLinkedin: z
      .string()
      .optional()
      .describe("Company LinkedIn URL (e.g. 'https://linkedin.com/company/stripe')"),
  })
  .describe("Target company (requires at least companyWebsite or companyLinkedin)");

const jobPostingSubscriptionsOutputSchema = z
  .object({
    success: z.boolean().optional(),
    message: z.string().optional(),
    subscriptionId: z.string().optional(),
    type: z.enum(["company_list", "job_search"]).optional(),
    name: z.string().optional(),
    status: z.string().optional(),
    limit: z.number().optional(),
    companiesCount: z.number().optional(),
    frequencyDays: z.number().optional(),
    nextRunAt: z.number().optional(),
    sendEmailAlerts: z
      .boolean()
      .optional()
      .describe("Whether email digest alerts are enabled when hiring signals are found"),
    dashboardUrl: z
      .string()
      .optional()
      .describe("Direct URL to view this monitor and manage alerts in the Precept dashboard"),
    droppedCompanies: z.array(z.any()).optional(),
    subscription: z.any().optional(),
    subscriptions: z.array(z.any()).optional(),
    runs: z
      .array(z.any())
      .optional()
      .describe("Historical run results returned by action 'history'"),
    count: z.number().optional(),
    latestResult: z
      .any()
      .optional()
      .describe("Latest discovered job postings and decision makers"),
  })
  .passthrough()
  .describe("Job posting subscription result");

const leadSubscriptionsOutputSchema = z
  .object({
    success: z.boolean().optional(),
    message: z.string().optional(),
    subscriptionId: z.string().optional(),
    name: z.string().optional(),
    status: z.string().optional(),
    frequencyDays: z.number().optional(),
    leadsCount: z.number().optional(),
    totalOrgSubscribedLeads: z.number().optional(),
    maxOrgSubscribedLeads: z.number().optional(),
    totalSubscribedLeads: z.number().optional(),
    maxAllowedLeads: z.number().optional(),
    nextRunAt: z.number().optional(),
    sendEmailAlerts: z
      .boolean()
      .optional()
      .describe("Whether email digest alerts are enabled when selling signals are detected"),
    dashboardUrl: z
      .string()
      .optional()
      .describe("Direct URL to view signals, outreach drafts, and alert settings in the Precept dashboard"),
    droppedLeads: z.array(z.any()).optional(),
    subscription: z.any().optional(),
    subscriptions: z.array(z.any()).optional(),
    runs: z
      .array(z.any())
      .optional()
      .describe("Historical run results returned by action 'history'"),
    count: z.number().optional(),
    latestResult: z
      .any()
      .optional()
      .describe("Latest detected job/title changes, relevant posts/comments, and outreach templates"),
  })
  .passthrough()
  .describe("Lead signal subscription result");

export function registerAllTools(
  server: McpServer,
  serverVersion: string = SERVER_VERSION,
) {
  // ──────────────────────────────────────────
  // 1. precept_search_leads
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_search_leads",
    {
      title: "Search Leads",
      description:
        "Search business leads/contacts using a natural language persona query, with optional AI insights, LinkedIn post-interaction signal filtering, and verified contact details. " +
        "Returns 30 leads by default (max 1000). Costs 1 credit/lead base (0.5 when a contact is found) + optional insights/signal/contacts. " +
        "Async job: poll the returned enrichment_id with precept_get_job_status.",
      inputSchema: z.object({
        query: z
          .string()
          .describe(
            "Natural language persona and company query (e.g. 'Marketing heads at SaaS companies in California', 'CTOs at London fintech startups with 50-200 employees').",
          ),
        limit: z
          .number()
          .max(1000)
          .optional()
          .describe("Max leads to return (default 30, max 1000)."),
        name: z
          .string()
          .optional()
          .describe("Readable job name for the Precept dashboard."),
        enrichType: z
          .array(z.enum(["emails", "phones"]))
          .optional()
          .describe(
            "Contact types when includeContactDetails is true: 'emails' (+3 credits found), 'phones' (+10 credits found). Default: both.",
          ),
        findInsights: z
          .boolean()
          .optional()
          .describe(
            "Include AI insights (summary, top problems, strategic initiatives, public appearances) for +0.4 credits/lead. Default: false.",
          ),
        includeContactDetails: z
          .boolean()
          .optional()
          .describe(
            "Find verified emails (+3 found) and phones (+10 found); lowers 1-credit profile base to 0.5 when a contact is found. Phone lookup increases runtime. Default: false.",
          ),
        signal: z
          .object({
            type: z.literal("post_interaction"),
            keywords: z
              .array(z.string())
              .min(1)
              .max(5)
              .describe(
                "1-5 keywords/phrases matching posts the lead recently published, commented on, or shared (likes/reactions excluded).",
              ),
          })
          .optional()
          .describe(
            "Filter persona results for leads who recently engaged with matching LinkedIn posts (+0.5 credits/lead). To discover post authors directly without a persona query, use precept_get_leads_from_post_search.",
          ),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe(
            "Optional webhook URL for async result delivery (omit when polling precept_get_job_status).",
          ),
        streamingResults: z
          .boolean()
          .optional()
          .describe("Stream contacts progressively to webhookUrl as enriched."),
      }),
      outputSchema: asyncJobInitOutputSchema,
      annotations: {
        title: "Search Leads",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        console.log(
          `[Tool] precept_search_leads starting... query="${args.query}", limit=${args.limit || "default"}, contactDetails=${!!args.includeContactDetails}`,
        );
        const response = await axios.post(
          `${PRECEPT_API_URL}/v1/leads/search`,
          { ...args, limit: args.limit ?? DEFAULT_RESULT_LIMIT },
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_search_leads succeeded. jobId=${response.data?.enrichment_id || "none"}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "searching leads");
      }
    },
  );

  // ──────────────────────────────────────────
  // 1b. precept_get_leads_from_post_search
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_get_leads_from_post_search",
    {
      title: "Leads from LinkedIn Posts",
      description:
        "Discover leads directly from authors of recent LinkedIn posts matching keywords (no persona query needed). " +
        "Returns one row per author with a post object (url, content up to 2000 chars, posted_at, likes_count, comments_count). " +
        "Costs 0.1 credits/lead by default (author name, LinkedIn URL, post), or +1 credit/lead with full profile (1.1 total; 1.5 with insights). " +
        "limit (default 30, max 1000) is an upper bound: AI and country filtering often return fewer, and completed jobs include search_summary explaining why. " +
        "Async job: poll enrichment_id with precept_get_job_status.",
      inputSchema: z.object({
        keywords: z
          .array(z.string())
          .min(1)
          .max(5)
          .describe(
            "1-5 concise keywords or 1-3 word phrases to match LinkedIn posts (e.g. ['SEO problem', 'struggling with SEO']). Short phrases match far more posts than full sentences.",
          ),
        description: z
          .string()
          .optional()
          .describe(
            "Who the user wants to find and why (e.g. 'UK small business owners asking for website help, not agencies selling them'). Used by aiFilter and overrides the saved ICP if they differ.",
          ),
        timeframe: z
          .enum(["24h", "day", "week", "month", "year"])
          .optional()
          .describe(
            "Post recency window: '24h' ('day' alias), 'week', 'month' (default), or 'year'. Results vary heavily by timeframe ('24h' is narrow; ask if unspecified).",
          ),
        location: z
          .string()
          .optional()
          .describe(
            "Single two-letter ISO country code for post authors (e.g. 'GB', 'US', 'DE'; UK nations use 'GB'). Cities, states, and regions are rejected. Auto-enables full profile (1.1 credits/lead returned) and excludes authors whose country cannot be confirmed.",
          ),
        aiFilter: z
          .boolean()
          .optional()
          .describe(
            "Filter authors against description (or the user's own saved ICP in Precept) and keyword intent. Free; default: true.",
          ),
        sortBy: z
          .enum(["relevance", "likes", "comments"])
          .optional()
          .describe(
            "Rank posts by 'relevance' (default), 'likes', or 'comments' (picks top-engaged posts from a larger candidate pool).",
          ),
        exactMatch: z
          .boolean()
          .optional()
          .describe(
            "Require literal keyword/phrase match in post.content without stemming. Default: false.",
          ),
        findFullProfile: z
          .boolean()
          .optional()
          .describe(
            "Enrich full profile fields (job_title, company_name, company_domain, location, country, connections_count, followers) for +1 credit/lead (1.1 total). Auto-enabled by location, findInsights, or includeContactDetails. Default: false.",
          ),
        limit: z
          .number()
          .max(1000)
          .optional()
          .describe(
            "Maximum leads to return (default 30, max 1000; upper bound after aiFilter/location).",
          ),
        name: z
          .string()
          .optional()
          .describe("Readable job name for the Precept dashboard."),
        enrichType: z
          .array(z.enum(["emails", "phones"]))
          .optional()
          .describe(
            "Contact types when includeContactDetails is true: 'emails' (+3 credits found), 'phones' (+10 credits found). Default: both.",
          ),
        findInsights: z
          .boolean()
          .optional()
          .describe(
            "Include AI insights (summary, top problems, strategic initiatives, public appearances; auto-enables full profile) for 1.5 credits/lead total. Default: false.",
          ),
        includeContactDetails: z
          .boolean()
          .optional()
          .describe(
            "Find verified emails (+3 found) and phones (+10 found); auto-enables full profile and lowers 1-credit profile base to 0.5 when a contact is found. Default: false.",
          ),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe(
            "Optional webhook URL for async result delivery (omit when polling precept_get_job_status).",
          ),
        streamingResults: z
          .boolean()
          .optional()
          .describe("Stream contacts progressively to webhookUrl as enriched."),
      }),
      outputSchema: asyncJobInitOutputSchema,
      annotations: {
        title: "Leads from LinkedIn Posts",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        console.log(
          `[Tool] precept_get_leads_from_post_search starting... keywords=${JSON.stringify(args.keywords)}, sortBy=${args.sortBy || "relevance"}, limit=${args.limit || "default"}, contactDetails=${!!args.includeContactDetails}`,
        );
        const payload = {
          ...args,
          limit: args.limit ?? DEFAULT_RESULT_LIMIT,
          aiFilter: args.aiFilter ?? true,
          ...(args.timeframe
            ? { timeframe: args.timeframe === "day" ? "24h" : args.timeframe }
            : {}),
        };
        const response = await axios.post(
          `${PRECEPT_API_URL}/v1/leads/post-search`,
          payload,
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_get_leads_from_post_search succeeded. jobId=${response.data?.enrichment_id || "none"}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "getting leads from post search");
      }
    },
  );

  // ──────────────────────────────────────────
  // 1c. precept_get_post_engagers
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_get_post_engagers",
    {
      title: "Post Commenters & Reactors",
      description:
        "Find people who commented on and/or reacted to a specific LinkedIn post URL (commenters listed first, then reactors, merged to one row per person with headline, LinkedIn URL, reaction_type, comment_text, commented_at, plus summary counts). " +
        "Costs 1 credit per person returned (default limit 100, max 1000). Use precept_get_leads_from_post_search to find posts by topic. " +
        "Async job (usually finishes within ~1 min): poll enrichment_id with precept_get_job_status.",
      inputSchema: z.object({
        postUrl: z
          .string()
          .describe(
            "LinkedIn post URL, lnkd.in short link, activity URN (urn:li:activity:...), or post ID.",
          ),
        engagementTypes: z
          .array(z.enum(["reactions", "comments"]))
          .min(1)
          .optional()
          .describe(
            "Engagers to collect: 'reactions' and/or 'comments'. Default: both.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe(
            "Max people to return (default 100, max 1000; commenters fill first, then reactors).",
          ),
        includeCommentReplies: z
          .boolean()
          .optional()
          .describe(
            "Also include people who replied to comments (is_comment_reply: true). Default: false.",
          ),
        name: z.string().optional().describe("Readable job name."),
      }),
      outputSchema: asyncJobInitOutputSchema,
      annotations: {
        title: "Post Commenters & Reactors",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        console.log(
          `[Tool] precept_get_post_engagers starting... postUrl="${args.postUrl}", engagementTypes=${JSON.stringify(args.engagementTypes || ["reactions", "comments"])}, limit=${args.limit || "default"}`,
        );
        const response = await axios.post(
          `${PRECEPT_API_URL}/v1/leads/post-engagers`,
          args,
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_get_post_engagers succeeded. jobId=${response.data?.enrichment_id || "none"}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "getting post engagers");
      }
    },
  );

  // ──────────────────────────────────────────
  // 2. precept_enrich_leads
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_enrich_leads",
    {
      title: "Enrich Leads",
      description:
        "Enrich specific contacts (by LinkedIn URL or firstName + lastName + companyName/companyDomain) with profile data, AI insights (on by default), optional verified emails/phones, and optional personalized outreach templates. " +
        "Costs 1 credit/lead base (0.5 when a contact is found; 0 if person not found) + 0.4 for insights + found contacts. " +
        "Async job: poll enrichment_id with precept_get_job_status.",
      inputSchema: z.object({
        leads: z
          .array(
            z.object({
              linkedinUrl: z
                .string()
                .optional()
                .describe(
                  "LinkedIn profile URL (recommended for highest accuracy).",
                ),
              firstName: z.string().optional().describe("First name."),
              lastName: z.string().optional().describe("Last name."),
              companyName: z.string().optional().describe("Company name."),
              companyDomain: z
                .string()
                .optional()
                .describe("Company domain (e.g. 'stripe.com')."),
              enrichType: z
                .array(z.enum(["emails", "phones"]))
                .optional()
                .describe(
                  "Per-lead contact types when includeContactDetails is true: 'emails' (+3 found), 'phones' (+10 found). Default: both.",
                ),
              customData: z
                .record(z.string())
                .optional()
                .describe(
                  "Custom key-value metadata returned in results (max 5 keys, values max 100 chars).",
                ),
            }),
          )
          .max(1000)
          .describe(
            "Leads to enrich (max 1000). Each requires linkedinUrl OR firstName + lastName + (companyName or companyDomain).",
          ),
        name: z
          .string()
          .optional()
          .describe("Readable job name for the Precept dashboard."),
        findInsights: z
          .boolean()
          .optional()
          .describe(
            "Generate AI insights (+0.4 credits/lead). Default: true; set false when only contact details are needed.",
          ),
        includeContactDetails: z
          .boolean()
          .optional()
          .describe(
            "Find verified emails (+3 found) and phones (+10 found); lowers 1-credit base to 0.5 when a contact is found. Default: false.",
          ),
        translate: z
          .boolean()
          .optional()
          .describe(
            "Set true to translate non-English lead names before enrichment.",
          ),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe(
            "Optional webhook URL for async result delivery (omit when polling precept_get_job_status).",
          ),
        streamingResults: z
          .boolean()
          .optional()
          .describe("Stream contacts progressively to webhookUrl as enriched."),
        interests: z
          .array(z.string())
          .max(5)
          .optional()
          .describe(
            "Up to 5 keyword topics (max 100 chars each, e.g. ['Banking', 'Insurance']) researched on the web per lead and appended to their summary.",
          ),
        generateMessage: z
          .array(z.enum(["email", "linkedin"]))
          .optional()
          .describe(
            "Generate personalized outreach copy (no extra cost beyond enrichment): 'email' (PIPE framework <70 words + subject <6 words) and/or 'linkedin' (SHIP framework DM).",
          ),
      }),
      outputSchema: asyncJobInitOutputSchema,
      annotations: {
        title: "Enrich Leads",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        console.log(
          `[Tool] precept_enrich_leads starting... count=${args.leads?.length}, contactDetails=${!!args.includeContactDetails}`,
        );
        const response = await axios.post(
          `${PRECEPT_API_URL}/v1/leads/enrich`,
          args,
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_enrich_leads succeeded. jobId=${response.data?.enrichment_id || "none"}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "enriching leads");
      }
    },
  );

  // ──────────────────────────────────────────
  // 3. precept_get_company_insights
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_get_company_insights",
    {
      title: "Get Company Insights",
      description:
        "Retrieve firmographic insights, structured enrichments (decision makers, tech stack, revenue, funding, headcount, hiring), and custom AI answers for a list of companies. " +
        "Costs 0.5 credits/company base + optional queries/enrichments. Async job: poll enrichment_id with precept_get_job_status.",
      inputSchema: z.object({
        companies: z
          .array(
            z.object({
              companyName: z.string().optional().describe("Company name."),
              companyWebsite: z
                .string()
                .optional()
                .describe(
                  "Official website domain or URL (e.g. 'stripe.com').",
                ),
              companyLinkedin: z
                .string()
                .optional()
                .describe(
                  "LinkedIn company URL (e.g. 'https://linkedin.com/company/stripe').",
                ),
              customData: z
                .record(z.string())
                .optional()
                .describe(
                  "Custom key-value metadata (max 5 keys, values max 100 chars).",
                ),
            }),
          )
          .max(5000)
          .describe(
            "Companies to enrich (max 5000; up to 5000 total decision-maker contacts when includeContactDetails is true). Each requires companyWebsite or companyLinkedin.",
          ),
        enrichments: enrichmentsSchema,
        name: z.string().optional().describe("Readable job name."),
        queries: z
          .array(z.string())
          .optional()
          .describe(
            "Custom natural language questions answered per company in query_responses (e.g. ['What CRM do they use?']). +0.3 credits/query/company.",
          ),
      }),
      outputSchema: asyncJobInitOutputSchema,
      annotations: {
        title: "Get Company Insights",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        console.log(
          `[Tool] precept_get_company_insights starting... count=${args.companies?.length}`,
        );
        const response = await axios.post(
          `${PRECEPT_API_URL}/v1/companies/insights`,
          args,
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_get_company_insights succeeded. jobId=${response.data?.enrichment_id || "none"}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "fetching company insights");
      }
    },
  );

  // ──────────────────────────────────────────
  // 4. precept_search_companies
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_search_companies",
    {
      title: "Search Companies",
      description:
        "Search companies using a natural language query and optionally enrich them with decision makers, firmographic/role metrics, or custom AI questions. " +
        "Returns 30 companies by default (max 1000). Costs 0.5 credits/company base + optional queries/enrichments. " +
        "Async job: poll enrichment_id with precept_get_job_status.",
      inputSchema: z.object({
        query: z
          .string()
          .describe(
            "Natural language company search query (e.g. 'SaaS companies in the UK with 50-200 employees', 'AI startups in Berlin').",
          ),
        limit: z
          .number()
          .max(1000)
          .optional()
          .describe(
            "Max companies to return (default 30, max 1000; up to 1000 total decision-maker contacts when includeContactDetails is true).",
          ),
        name: z.string().optional().describe("Readable job name."),
        enrichments: enrichmentsSchema,
        queries: z
          .array(z.string())
          .optional()
          .describe(
            "Custom natural language questions answered per company (+0.3 credits/query/company).",
          ),
      }),
      outputSchema: asyncJobInitOutputSchema,
      annotations: {
        title: "Search Companies",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        console.log(
          `[Tool] precept_search_companies starting... query="${args.query}", limit=${args.limit || "default"}`,
        );
        const response = await axios.post(
          `${PRECEPT_API_URL}/v1/companies/search`,
          { ...args, limit: args.limit ?? DEFAULT_RESULT_LIMIT },
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_search_companies succeeded. jobId=${response.data?.enrichment_id || "none"}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "searching companies");
      }
    },
  );

  // ──────────────────────────────────────────
  // 5. precept_get_job_status
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_get_job_status",
    {
      title: "Get Job Status",
      description:
        "Check status, progress, credit cost, and results of an asynchronous Precept job (enrichment_id). " +
        "Jobs can take up to ~10 minutes; polling every ~4s for up to ~150 checks with brief progress updates every ~1 min works well. If still running after that, share jobId so the user can check back later.",
      inputSchema: z.object({
        jobId: z
          .string()
          .describe(
            "The enrichment_id returned by a Precept search or enrichment tool.",
          ),
      }),
      outputSchema: jobStatusOutputSchema,
      annotations: {
        title: "Get Job Status",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ jobId }) => {
      try {
        console.log(`[Tool] precept_get_job_status starting... jobId=${jobId}`);
        const response = await axios.get(
          `${PRECEPT_API_URL}/v1/jobs/${jobId}`,
          { headers: getHeaders() },
        );
        const data = response.data;
        const progressInfo = data?.progress
          ? ` (progress: ${data.progress.completed || 0}/${data.progress.total || 0})`
          : "";
        console.log(
          `[Tool] precept_get_job_status succeeded. jobId=${jobId}, status=${data?.status}${progressInfo}`,
        );
        return formatResponse(data);
      } catch (error) {
        return formatError(error, `fetching job status for ${jobId}`);
      }
    },
  );

  // ──────────────────────────────────────────
  // 6. precept_check_credits
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_check_credits",
    {
      title: "Check Credit Balance",
      description:
        "Return the remaining Precept credit balance and running MCP server version.",
      inputSchema: z.object({}),
      outputSchema: checkCreditsOutputSchema,
      annotations: {
        title: "Check Credit Balance",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        console.log("[Tool] precept_check_credits starting...");
        const response = await axios.get(`${PRECEPT_API_URL}/v1/credits`, {
          headers: getHeaders(),
        });
        const versionStatus = await checkServerVersion(serverVersion);
        console.log(
          `[Tool] precept_check_credits succeeded. credits=${response.data?.credits}`,
        );
        return formatResponse({
          ...response.data,
          versionStatus,
        });
      } catch (error) {
        return formatError(error, "checking credits");
      }
    },
  );

  // ──────────────────────────────────────────
  // 6b. precept_company_profile
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_company_profile",
    {
      title: "Company Profile & ICP",
      description:
        "View (no parameters) or replace (pass description and/or icp) the shared company description and the user's own ideal customer profile (ICP), used for lead filtering and outreach writing. " +
        "Anyone can edit their own ICP; only company admins can edit description (see can_edit_description). Read first and confirm new text with the user before saving. Free.",
      inputSchema: z.object({
        description: z
          .string()
          .min(1)
          .max(5000)
          .optional()
          .describe(
            "What the company does and sells (200+ chars recommended, max 5000).",
          ),
        icp: z
          .string()
          .max(2000)
          .optional()
          .describe(
            "Target industries, company sizes, locations, buyer titles, and exclusions (max 2000 chars; empty string clears it).",
          ),
      }),
      outputSchema: companyProfileOutputSchema,
      annotations: {
        title: "Company Profile & ICP",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ description, icp }) => {
      const changing = description !== undefined || icp !== undefined;
      try {
        console.log(
          `[Tool] precept_company_profile starting... changing=${changing}`,
        );
        const url = `${PRECEPT_API_URL}/v1/company-profile`;
        const response = changing
          ? await axios.patch(
              url,
              { description, icp },
              { headers: getHeaders() },
            )
          : await axios.get(url, { headers: getHeaders() });
        console.log("[Tool] precept_company_profile succeeded.");
        return formatResponse(response.data);
      } catch (error) {
        return formatError(
          error,
          changing ? "updating company profile" : "reading company profile",
        );
      }
    },
  );

  // ──────────────────────────────────────────
  // 7. precept_check_version
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_check_version",
    {
      title: "Check Server Version",
      description: "Return the running Precept MCP server version.",
      inputSchema: z.object({}),
      outputSchema: checkVersionOutputSchema,
      annotations: {
        title: "Check Server Version",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        console.log(
          `[Tool] precept_check_version starting... (running v${serverVersion})`,
        );
        const versionStatus = await checkServerVersion(serverVersion);
        console.log(
          `[Tool] precept_check_version succeeded: v${versionStatus.serverVersion}`,
        );
        return formatResponse(versionStatus);
      } catch (error) {
        return formatError(error, "checking version");
      }
    },
  );

  // ──────────────────────────────────────────
  // 8. precept_get_extension_status
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_get_extension_status",
    {
      title: "Get Extension Status",
      description:
        "Check whether the Precept Chrome extension (used for background LinkedIn outreach) is installed, active, and up to date, with an install URL if missing.",
      inputSchema: z.object({}),
      outputSchema: extensionStatusOutputSchema,
      annotations: {
        title: "Get Extension Status",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        console.log("[Tool] precept_get_extension_status starting...");
        const response = await axios.get(
          `${PRECEPT_API_URL}/v1/extension`,
          { headers: getHeaders() },
        );
        console.log(
          `[Tool] precept_get_extension_status succeeded. installed=${response.data?.installed}, active=${response.data?.active}`,
        );
        return formatResponse(response.data);
      } catch (error) {
        return formatError(error, "checking extension status");
      }
    },
  );

  // ──────────────────────────────────────────
  // 9. precept_campaign_queue
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_campaign_queue",
    {
      title: "Campaigns",
      description:
        "Manage LinkedIn invite and message outreach campaigns sent via the user's Precept Chrome extension while Chrome is open and signed in to LinkedIn. " +
        "Invite and message campaigns run in separate FIFO queues (one active per type). Message campaigns send 1-3 min apart, max 30/day; non-connections receive a plain invite first and get their message 12h after accepting (30d expiry). " +
        "Confirm recipients and exact message/note text with the user before saving or queuing. Saving or queuing also creates a free Connections list in Precept. " +
        "Actions: " +
        "- 'save_draft': Default way to create a message campaign. Saves a draft (name, leads, message/messages or messageTemplate/messageTemplates; up to 25 drafts are kept, and a new one past that removes the one left untouched longest) without sending and returns reviewUrl to review, optionally add voice notes, and launch in Precept. Clarify any unspecified message options (wording, sendWindow, messagePeopleWhoReplied) and confirm recipients/messages first. " +
        "- 'queue': Start an 'invite' campaign directly, or start a 'message' campaign immediately when the user asks to launch from chat (type, name, leads). " +
        "- 'get_queue': Return extension status, inviteCampaigns, messageCampaigns, message pacing rules, and drafts. " +
        "- 'get': Return details (including live pacing on active message campaign) and paginated recipients (50/page via cursor) for campaignId or draftId (skipped deliveryMethod values include 'prior_conversation' and 'profile_unavailable'). " +
        "- 'edit': Update unsent items—with draftId (name, leads overrides, templates, sendWindow, messagePeopleWhoReplied), message campaignId + recipientId (message/messages), or message campaignId alone (sendWindow). " +
        "- 'remove': Remove an uncontacted recipient from an invite or message campaign (campaignId + recipientId). " +
        "- 'delete_draft': Delete a saved draft (draftId). " +
        "- 'pause' / 'resume' / 'cancel': Control a campaign by campaignId (if omitted, targets the running or paused invite campaign). Pausing lets the next queued campaign start; cancelling permanently drops unsent messages.",
      inputSchema: z.object({
        action: z
          .enum([
            "save_draft",
            "queue",
            "get_queue",
            "get",
            "edit",
            "remove",
            "delete_draft",
            "pause",
            "resume",
            "cancel",
          ])
          .describe("Campaign or draft action."),
        type: z
          .enum(["invite", "message"])
          .optional()
          .describe(
            "For 'queue': 'invite' (default, connection requests) or 'message' (direct messages).",
          ),
        name: z
          .string()
          .optional()
          .describe("Campaign/draft name (required for 'queue' and 'save_draft'; also names the saved Connections list)."),
        leads: z
          .array(leadInputSchema)
          .optional()
          .describe("Target leads (required for 'queue' and 'save_draft'; for 'edit' with draftId, leads whose wording overrides change)."),
        noteTemplate: z
          .string()
          .optional()
          .describe("Type 'invite': connection note template (max 300 chars) for leads without 'note', supporting {{firstName}}, {{name}}, {{company}}, {{title}}. Omit for plain invites."),
        messageTemplate: z
          .string()
          .optional()
          .describe(
            "Message campaigns/drafts: template for leads without 'message', supporting {{firstName}}, {{name}}, {{company}}, {{title}}.",
          ),
        messageTemplates: z
          .array(z.string())
          .optional()
          .describe("Message campaigns/drafts: up to 4 sequential message templates sent in order (instead of messageTemplate)."),
        messagePeopleWhoReplied: z
          .boolean()
          .optional()
          .describe(
            "Message campaigns/drafts: include leads who have previously messaged the user on LinkedIn (default false, which skips them as 'prior_conversation').",
          ),
        sendWindow: z
          .object({
            start: z.string().describe("24-hour start time, e.g. '08:00'."),
            end: z
              .string()
              .describe("24-hour end time on the same day, >=30 min after start (15-min increments on drafts), e.g. '10:00'."),
            weekdaysOnly: z
              .boolean()
              .optional()
              .describe("Monday-Friday only (default false)."),
            timeZone: z
              .string()
              .describe("User's IANA time zone, e.g. 'Europe/London'."),
          })
          .nullable()
          .optional()
          .describe(
            "Message campaigns/drafts: daily sending window (pass null with 'edit' to clear).",
          ),
        campaignId: z
          .string()
          .optional()
          .describe("Target campaign ID for 'get', 'edit', 'remove', 'pause', 'resume', or 'cancel'."),
        draftId: z
          .string()
          .optional()
          .describe("Target draft ID for 'get', 'edit', or 'delete_draft'."),
        recipientId: z
          .string()
          .optional()
          .describe("Recipient 'id' (from 'get') for 'edit' or 'remove'."),
        message: z
          .string()
          .optional()
          .describe("For 'edit' with campaignId + recipientId: updated single message."),
        messages: z
          .array(z.string())
          .optional()
          .describe("For 'edit' with campaignId + recipientId: all sequential messages in order (matching recipient's existing message count)."),
        cursor: z
          .string()
          .optional()
          .describe("For 'get': nextCursor from the previous page."),
      }),
      outputSchema: campaignQueueOutputSchema,
      annotations: {
        title: "Campaigns",
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({
      action,
      type,
      name,
      leads,
      noteTemplate,
      messageTemplate,
      messageTemplates,
      messagePeopleWhoReplied,
      sendWindow,
      campaignId,
      draftId,
      recipientId,
      message,
      messages,
      cursor,
    }) => {
      const api = (path: string) => `${PRECEPT_API_URL}/v1${path}`;
      const headers = { headers: getHeaders() };
      // Message campaign ids start "mcamp_"; invite campaigns' don't
      const kindOf = (id: string) =>
        id.startsWith("mcamp_") ? "campaigns/messages" : "campaigns/invites";
      try {
        console.log(`[Tool] precept_campaign_queue starting... action=${action}`);

        if (action === "get_queue") {
          const [extension, invites, messageCampaigns, drafts] = await Promise.all([
            axios.get(api("/extension"), headers),
            axios.get(api("/campaigns/invites"), headers),
            axios.get(api("/campaigns/messages"), headers),
            axios.get(api("/campaigns/drafts"), headers),
          ]);
          return formatResponse({
            extension: extension.data,
            inviteCampaigns: invites.data?.data || [],
            messageCampaigns: messageCampaigns.data?.data || [],
            pacing: messageCampaigns.data?.pacing,
            drafts: drafts.data?.data || [],
          });
        }

        if (draftId && ["get", "edit", "delete_draft"].includes(action)) {
          const path = `/campaigns/drafts/${encodeURIComponent(draftId)}`;
          if (action === "delete_draft") {
            await axios.delete(api(path), headers);
            return formatResponse({ message: "Draft deleted." });
          }
          if (action === "edit") {
            const { data } = await axios.patch(
              api(path),
              {
                name,
                leads,
                messageTemplate,
                messageTemplates,
                sendWindow,
                messagePeopleWhoReplied,
              },
              headers,
            );
            return formatResponse({ draft: data });
          }
          const [{ data: draft }, { data: page }] = await Promise.all([
            axios.get(api(path), headers),
            axios.get(api(`${path}/recipients`), {
              ...headers,
              params: { limit: 50, ...(cursor ? { after: cursor } : {}) },
            }),
          ]);
          return formatResponse({
            draft,
            recipients: page?.data || [],
            nextCursor: page?.nextCursor ?? null,
          });
        }
        if (action === "delete_draft") {
          return formatResponse({
            message: "Pass a draftId (from 'save_draft' or 'get_queue').",
          });
        }

        if (action === "queue" || action === "save_draft") {
          if (!name) {
            return formatResponse({
              message: `Missing required parameter 'name' for action '${action}'.`,
            });
          }
          if (!Array.isArray(leads) || leads.length === 0) {
            return formatResponse({
              message: `Missing required parameter 'leads' (non-empty array) for action '${action}'.`,
            });
          }
          if (action === "save_draft") {
            if (type === "invite") {
              return formatResponse({
                message: "Only message campaigns can be saved as drafts. Start an invite campaign with 'queue' once the user has approved it.",
              });
            }
            const { data } = await axios.post(
              api("/campaigns/drafts"),
              {
                name,
                leads,
                messageTemplate,
                messageTemplates,
                sendWindow: sendWindow ?? undefined,
                messagePeopleWhoReplied: messagePeopleWhoReplied === true,
              },
              headers,
            );
            const { skipped, ...draft } = data;
            return formatResponse({ draft, skipped });
          }
          if (type === "message") {
            const { data } = await axios.post(
              api("/campaigns/messages"),
              {
                name,
                leads,
                messageTemplate,
                messageTemplates,
                messagePeopleWhoReplied: messagePeopleWhoReplied === true,
                sendWindow,
              },
              headers,
            );
            const { skipped, notConnectedPolicy, estimatedDays, warning, ...campaign } = data;
            return formatResponse({
              campaign,
              skipped,
              notConnectedPolicy,
              estimatedDays,
              ...(warning ? { warning } : {}),
            });
          }
          const { data } = await axios.post(
            api("/campaigns/invites"),
            { name, leads, noteTemplate },
            headers,
          );
          return formatResponse({ campaign: data });
        }

        // By id; pause, resume and cancel can also mean the running invite campaign
        let id = campaignId;
        if (!id) {
          if (action === "get" || action === "edit" || action === "remove") {
            return formatResponse({
              message:
                action === "remove"
                  ? "Pass a campaignId and recipientId (from 'get')."
                  : "Pass a campaignId or draftId (from 'get_queue').",
            });
          }
          const { data } = await axios.get(api("/campaigns/invites"), headers);
          id = (data?.data || []).find(
            (c: { status: string }) => c.status === "running" || c.status === "paused",
          )?.id;
          if (!id) {
            return formatResponse({
              message: "No invite campaign is running or paused. Pass a campaignId.",
            });
          }
        }
        const kind = kindOf(id);
        const path = `/${kind}/${encodeURIComponent(id)}`;

        if (action === "get") {
          const [{ data: campaign }, { data: page }] = await Promise.all([
            axios.get(api(path), headers),
            axios.get(api(`${path}/recipients`), {
              ...headers,
              params: { limit: 50, ...(cursor ? { after: cursor } : {}) },
            }),
          ]);
          return formatResponse({
            campaign,
            recipients: page?.data || [],
            nextCursor: page?.nextCursor ?? null,
          });
        }

        if (action === "remove" || action === "edit") {
          const person = recipientId
            ? `${path}/recipients/${encodeURIComponent(recipientId)}`
            : null;
          if (action === "remove") {
            if (!person) {
              return formatResponse({
                message: "Pass the person's recipientId (their 'id', from 'get').",
              });
            }
            const { data: campaign } = await axios.delete(api(person), headers);
            return formatResponse({ campaign });
          }
          if (kind === "campaigns/invites") {
            return formatResponse({
              message: "An invite campaign's notes can't be changed once it's started. Remove someone with 'remove', or cancel it and start another.",
            });
          }
          if (person) {
            const { data: changed } = await axios.patch(
              api(person),
              { message, messages },
              headers,
            );
            return formatResponse({ recipients: [changed] });
          }
          if (sendWindow === undefined) {
            return formatResponse({
              message: "Pass a recipientId and 'message' to change someone's message, or a 'sendWindow' to change when the campaign sends.",
            });
          }
          const { data: campaign } = await axios.patch(
            api(path),
            { sendWindow },
            headers,
          );
          return formatResponse({ campaign });
        }

        const { data: campaign } = await axios.post(
          api(`${path}/${action}`),
          {},
          headers,
        );
        return formatResponse({ campaign });
      } catch (error) {
        return formatError(error, `campaign action '${action}'`);
      }
    },
  );

  // ──────────────────────────────────────────
  // 11. precept_job_posting_subscriptions
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_job_posting_subscriptions",
    {
      title: "Job Subscriptions",
      description:
        "Manage recurring job posting subscriptions (7-30d cadence) to monitor active hiring signals and discover up to 10 deduplicated decision makers per job (0 credits for scanning; 1 credit per new decision maker). " +
        "Two mutually exclusive modes: query-driven ('query' + optional 'limit'; omit companies/departments/jobTitles) or company-list ('companies' up to 100, requiring at least one 'departments' [max 5] or 'jobTitles' [max 10]). " +
        "Returns dashboardUrl so users can view results and manage alerts in Precept. Email digest alerts default to on when no webhookUrl is set. " +
        "Actions: 'create', 'get' (by subscriptionId, with latestResult), 'history' (past runs by subscriptionId), 'run_now' (trigger immediate check), 'update' (by subscriptionId), 'list', 'delete' (by subscriptionId).",
      inputSchema: z.object({
        action: z
          .enum(["create", "get", "history", "run_now", "update", "list", "delete"])
          .describe("Subscription action."),
        subscriptionId: z
          .string()
          .optional()
          .describe("Subscription ID (required for 'get', 'history', 'run_now', 'update', 'delete')."),
        name: z
          .string()
          .optional()
          .describe("Subscription name (for 'create' or 'update')."),
        query: z
          .string()
          .optional()
          .describe(
            "Natural language job/company query for query-driven mode (e.g. 'active marketing or sales jobs at US FMCG companies with 20-1000 employees'). Mutually exclusive with companies, departments, and jobTitles.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Job postings scan limit per run in query-driven mode (integer 1-100, default 30)."),
        companies: z
          .array(subscriptionCompanySchema)
          .max(100)
          .optional()
          .describe("Up to 100 companies to monitor in company-list mode (or full replacement on 'update')."),
        addCompanies: z
          .array(subscriptionCompanySchema)
          .optional()
          .describe("Append companies in company-list 'update' (total max 100)."),
        removeCompanyWebsites: z
          .array(z.string())
          .optional()
          .describe("Company website domains to remove in company-list 'update'."),
        departments: z
          .array(departmentEnum)
          .max(5)
          .optional()
          .describe(`${DEPARTMENTS_DESCRIPTION} Company-list mode only; max 5 departments (at least one department or jobTitle required).`),
        jobTitles: z
          .array(z.string())
          .max(10)
          .optional()
          .describe("Company-list mode only: specific job titles to monitor (max 10; at least one department or jobTitle required)."),
        frequencyDays: z
          .number()
          .min(7)
          .max(30)
          .optional()
          .describe("Days between runs (7 to 30, default 7)."),
        runImmediately: z
          .boolean()
          .optional()
          .describe("Trigger initial run on 'create' (default true)."),
        webhookUrl: z
          .string()
          .optional()
          .describe("Optional HTTP/HTTPS webhook URL for completed runs (pass '' on 'update' to clear)."),
        sendEmailAlerts: z
          .boolean()
          .optional()
          .describe("Email a compact digest when new hiring signals are found (defaults to true when no webhookUrl is set, false when webhookUrl is set)."),
        status: z
          .enum(["active", "paused"])
          .optional()
          .describe("Set status on 'update': 'active' or 'paused'."),
      }),
      outputSchema: jobPostingSubscriptionsOutputSchema,
      annotations: {
        title: "Job Subscriptions",
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({
      action,
      subscriptionId,
      name,
      query,
      limit,
      companies,
      addCompanies,
      removeCompanyWebsites,
      departments,
      jobTitles,
      frequencyDays,
      runImmediately,
      webhookUrl,
      sendEmailAlerts,
      status,
    }) => {
      try {
        console.log(`[Tool] precept_job_posting_subscriptions starting... action=${action}`);

        if (action === "list") {
          const response = await axios.get(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings`,
            { headers: getHeaders() },
          );
          const rawSubs = response.data?.subscriptions || [];
          const subscriptions = rawSubs.map((sub: any) => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { seenLeadIds, seenJobIds, esQuery, latestResult, ...rest } = sub;
            return {
              id: rest.id,
              type: rest.type,
              name: rest.name,
              status: rest.status,
              limit: rest.limit,
              query: rest.query,
              querySummary: rest.querySummary,
              companiesCount:
                rest.companiesCount ??
                (Array.isArray(rest.companies) ? rest.companies.length : 0),
              departments: rest.departments,
              jobTitles: rest.jobTitles,
              frequencyDays: rest.frequencyDays,
              nextRunAt: rest.nextRunAt,
              lastRunAt: rest.lastRunAt,
              sendEmailAlerts: rest.sendEmailAlerts,
              dashboardUrl:
                rest.dashboardUrl ||
                `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=jobs&id=${encodeURIComponent(rest.id)}`,
              latestRunSummary: rest.latestRunSummary ?? null,
              createdAt: rest.createdAt,
              updatedAt: rest.updatedAt,
            };
          });
          return formatResponse({
            subscriptions,
            count: subscriptions.length,
          });
        }

        if (action === "create") {
          const isSearch = Boolean(query);
          const endpoint = isSearch
            ? `${PRECEPT_API_URL}/v1/subscriptions/job-postings/search`
            : `${PRECEPT_API_URL}/v1/subscriptions/job-postings/company-upload`;

          const payload: any = {
            name,
            frequencyDays,
            runImmediately,
            webhookUrl,
            ...(sendEmailAlerts !== undefined ? { sendEmailAlerts } : {}),
          };
          if (isSearch) {
            payload.query = query;
            if (limit) payload.limit = limit;
          } else {
            payload.companies = companies;
            payload.departments = departments;
            payload.jobTitles = jobTitles;
          }

          const response = await axios.post(
            endpoint,
            payload,
            { headers: getHeaders() },
          );
          const data = response.data;
          const sub = data?.subscription || {};
          const subId = data?.subscriptionId || sub.id;
          return formatResponse({
            success: data?.success ?? true,
            message: data?.message ?? "Subscription created successfully.",
            subscriptionId: subId,
            status: data?.status || sub.status,
            nextRunAt: data?.nextRunAt || sub.nextRunAt,
            sendEmailAlerts: data?.sendEmailAlerts ?? (sendEmailAlerts ?? !webhookUrl),
            dashboardUrl:
              data?.dashboardUrl ||
              (subId
                ? `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=jobs&id=${encodeURIComponent(subId)}`
                : undefined),
            ...(data?.droppedCompanies?.length
              ? { droppedCompanies: data.droppedCompanies }
              : {}),
          });
        }

        // 'get', 'history', 'run_now', 'update', 'delete' require subscriptionId
        if (!subscriptionId) {
          return formatResponse({
            success: false,
            message: `Missing required parameter 'subscriptionId' for action '${action}'.`,
          });
        }

        if (action === "get") {
          const response = await axios.get(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings/${subscriptionId}`,
            { headers: getHeaders() },
          );
          const data = response.data;
          if (data?.subscription) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { seenLeadIds, seenJobIds, esQuery, latestResult, ...rest } =
              data.subscription;
            data.subscription = {
              ...rest,
              seenLeadsCount:
                data.subscription.seenLeadsCount ?? (seenLeadIds?.length || 0),
              dashboardUrl:
                rest.dashboardUrl ||
                `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=jobs&id=${encodeURIComponent(subscriptionId)}`,
            };
          }
          return formatResponse(data);
        }

        if (action === "history") {
          const response = await axios.get(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings/${subscriptionId}/runs`,
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        if (action === "run_now") {
          const response = await axios.post(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings/${subscriptionId}/run`,
            {},
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        if (action === "update") {
          const updateFields: any = {};
          if (name !== undefined) updateFields.name = name;
          if (query !== undefined) updateFields.query = query;
          if (limit !== undefined) updateFields.limit = limit;
          if (companies !== undefined) updateFields.companies = companies;
          if (addCompanies !== undefined) updateFields.addCompanies = addCompanies;
          if (removeCompanyWebsites !== undefined) updateFields.removeCompanyWebsites = removeCompanyWebsites;
          if (departments !== undefined) updateFields.departments = departments;
          if (jobTitles !== undefined) updateFields.jobTitles = jobTitles;
          if (frequencyDays !== undefined) updateFields.frequencyDays = frequencyDays;
          if (webhookUrl !== undefined) updateFields.webhookUrl = webhookUrl;
          if (sendEmailAlerts !== undefined) updateFields.sendEmailAlerts = sendEmailAlerts;
          if (status !== undefined) updateFields.status = status;

          const response = await axios.patch(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings/${subscriptionId}`,
            updateFields,
            { headers: getHeaders() },
          );
          const data = response.data;
          const sub = data?.subscription || {};
          const subId = data?.subscriptionId || sub.id || subscriptionId;
          return formatResponse({
            success: data?.success ?? true,
            message: data?.message ?? "Subscription updated successfully.",
            subscriptionId: subId,
            status: data?.status || sub.status,
            nextRunAt: data?.nextRunAt || sub.nextRunAt,
            sendEmailAlerts: data?.sendEmailAlerts,
            dashboardUrl:
              data?.dashboardUrl ||
              `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=jobs&id=${encodeURIComponent(subId)}`,
          });
        }

        if (action === "delete") {
          const response = await axios.delete(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings/${subscriptionId}`,
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        return formatResponse({ success: false, message: `Unknown action: ${action}` });
      } catch (error) {
        return formatError(error, `job posting subscription action '${action}'`);
      }
    },
  );

  // ──────────────────────────────────────────
  // 12. precept_lead_subscriptions
  // ──────────────────────────────────────────
  server.registerTool(
    "precept_lead_subscriptions",
    {
      title: "Lead Subscriptions",
      description:
        "Manage recurring lead signal subscriptions (7-30d cadence; max 150 active subscribed leads per org) monitoring LinkedIn profiles for job changes, title changes, new posts, and relevant comments, with AI outreach templates (PIPE email + SHIP LinkedIn). " +
        "Costs 1 credit/lead per run (including initial baseline and newly added/replaced leads) + 0.4 credits/lead with a detected signal on that run. " +
        "Returns dashboardUrl so users can view signals and drafts in Precept. Email digest alerts default to on when no webhookUrl is set. " +
        "Actions: 'create', 'get' (by subscriptionId, with latestResult), 'history' (past runs by subscriptionId), 'run_now' (trigger immediate check), 'update' (by subscriptionId), 'list', 'delete' (by subscriptionId).",
      inputSchema: z.object({
        action: z
          .enum(["create", "get", "history", "run_now", "update", "list", "delete"])
          .describe("Lead subscription action."),
        subscriptionId: z
          .string()
          .optional()
          .describe("Subscription ID (required for 'get', 'history', 'run_now', 'update', 'delete')."),
        name: z
          .string()
          .optional()
          .describe("Subscription name (for 'create' or 'update')."),
        description: z
          .string()
          .optional()
          .describe("Company/topic context used by AI to judge post and comment relevance (pass '' on 'update' to clear)."),
        leads: z
          .array(
            z.union([
              z.string().describe("LinkedIn profile URL (e.g. 'https://www.linkedin.com/in/username')"),
              z.object({
                linkedinUrl: z.string().describe("LinkedIn profile URL"),
                name: z.string().optional(),
                customData: z.record(z.string()).optional(),
              }),
            ]),
          )
          .min(1)
          .max(150)
          .optional()
          .describe("Target leads by LinkedIn profile URL (required for 'create', or full replacement on 'update'; up to 150 org-wide)."),
        frequencyDays: z
          .number()
          .min(7)
          .max(30)
          .optional()
          .default(7)
          .describe("Days between checks (7 to 30, default 7)."),
        runImmediately: z
          .boolean()
          .optional()
          .default(true)
          .describe("Trigger initial check on 'create' (default true)."),
        webhookUrl: z
          .string()
          .optional()
          .describe("Optional HTTP/HTTPS webhook URL for completed runs (pass '' on 'update' to clear)."),
        sendEmailAlerts: z
          .boolean()
          .optional()
          .describe("Email a compact digest when new selling signals are detected (defaults to true when no webhookUrl is set, false when webhookUrl is set)."),
        addLeads: z
          .array(
            z.union([
              z.string(),
              z.object({
                linkedinUrl: z.string(),
                name: z.string().optional(),
                customData: z.record(z.string()).optional(),
              }),
            ]),
          )
          .optional()
          .describe("Leads to append on 'update' (1 credit/lead baseline, subject to 150 org limit)."),
        removeLeadUrls: z
          .array(z.string())
          .optional()
          .describe("LinkedIn URLs to remove on 'update'."),
        status: z
          .enum(["active", "paused"])
          .optional()
          .describe("Set status on 'update': 'active' or 'paused'."),
      }),
      outputSchema: leadSubscriptionsOutputSchema,
      annotations: {
        title: "Lead Subscriptions",
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({
      action,
      subscriptionId,
      name,
      description,
      leads,
      frequencyDays,
      runImmediately,
      webhookUrl,
      sendEmailAlerts,
      addLeads,
      removeLeadUrls,
      status,
    }) => {
      try {
        console.log(`[Tool] precept_lead_subscriptions starting... action=${action}`);

        if (action === "list") {
          const response = await axios.get(
            `${PRECEPT_API_URL}/v1/subscriptions/leads`,
            { headers: getHeaders() },
          );
          const rawSubs = response.data?.subscriptions || [];
          const subscriptions = rawSubs.map((sub: any) => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { leads: _leads, latestResult, ...rest } = sub;
            return {
              ...rest,
              leadsCount:
                rest.leadsCount ?? (Array.isArray(_leads) ? _leads.length : 0),
              dashboardUrl:
                rest.dashboardUrl ||
                `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=leads&id=${encodeURIComponent(rest.id)}`,
              latestRunSummary:
                rest.latestRunSummary ??
                (latestResult
                  ? {
                      runId: latestResult.runId,
                      runAt: latestResult.runAt,
                      leadsProcessed: latestResult.leadsProcessed,
                      signalsCount: latestResult.signalsCount,
                      leadsWithChangesCount: latestResult.leadsWithChangesCount,
                      leadsWithPostsCount: latestResult.leadsWithPostsCount,
                      leadsWithCommentsCount:
                        latestResult.leadsWithCommentsCount || 0,
                      creditsCharged: latestResult.creditsCharged,
                    }
                  : null),
            };
          });
          return formatResponse({
            ...response.data,
            subscriptions,
          });
        }

        if (action === "create") {
          if (!leads || leads.length === 0) {
            return formatResponse({
              success: false,
              message: "Missing required parameter 'leads' for action 'create'.",
            });
          }
          const response = await axios.post(
            `${PRECEPT_API_URL}/v1/subscriptions/leads`,
            {
              name,
              description,
              leads,
              frequencyDays,
              runImmediately,
              webhookUrl,
              ...(sendEmailAlerts !== undefined ? { sendEmailAlerts } : {}),
            },
            { headers: getHeaders() },
          );
          const data = response.data;
          const subId = data?.subscriptionId;
          return formatResponse({
            ...data,
            sendEmailAlerts: data?.sendEmailAlerts ?? (sendEmailAlerts ?? !webhookUrl),
            dashboardUrl:
              data?.dashboardUrl ||
              (subId
                ? `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=leads&id=${encodeURIComponent(subId)}`
                : undefined),
          });
        }

        // 'get', 'history', 'run_now', 'update', 'delete' require subscriptionId
        if (!subscriptionId) {
          return formatResponse({
            success: false,
            message: `Missing required parameter 'subscriptionId' for action '${action}'.`,
          });
        }

        if (action === "get") {
          const response = await axios.get(
            `${PRECEPT_API_URL}/v1/subscriptions/leads/${subscriptionId}`,
            { headers: getHeaders() },
          );
          const data = response.data;
          if (data?.subscription) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { latestResult: _dup, leads: rawLeads, ...rest } =
              data.subscription;
            const cleanLeads = Array.isArray(rawLeads)
              ? rawLeads.map((l: any) => {
                  // eslint-disable-next-line @typescript-eslint/no-unused-vars
                  const { seenActivityUrls, ...publicLead } = l || {};
                  return publicLead;
                })
              : undefined;
            data.subscription = {
              ...rest,
              ...(cleanLeads ? { leads: cleanLeads } : {}),
              dashboardUrl:
                rest.dashboardUrl ||
                `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=leads&id=${encodeURIComponent(subscriptionId)}`,
            };
          }
          return formatResponse(data);
        }

        if (action === "history") {
          const response = await axios.get(
            `${PRECEPT_API_URL}/v1/subscriptions/leads/${subscriptionId}/runs`,
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        if (action === "run_now") {
          const response = await axios.post(
            `${PRECEPT_API_URL}/v1/subscriptions/leads/${subscriptionId}/run`,
            {},
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        if (action === "update") {
          const updateFields: any = {};
          if (name !== undefined) updateFields.name = name;
          if (description !== undefined) updateFields.description = description;
          if (frequencyDays !== undefined) updateFields.frequencyDays = frequencyDays;
          if (leads !== undefined) updateFields.leads = leads;
          if (addLeads !== undefined) updateFields.addLeads = addLeads;
          if (removeLeadUrls !== undefined) updateFields.removeLeadUrls = removeLeadUrls;
          if (webhookUrl !== undefined) updateFields.webhookUrl = webhookUrl;
          if (sendEmailAlerts !== undefined) updateFields.sendEmailAlerts = sendEmailAlerts;
          if (status !== undefined) updateFields.status = status;

          const response = await axios.patch(
            `${PRECEPT_API_URL}/v1/subscriptions/leads/${subscriptionId}`,
            updateFields,
            { headers: getHeaders() },
          );
          const data = response.data;
          return formatResponse({
            ...data,
            dashboardUrl:
              data?.dashboardUrl ||
              `https://app.preceptai.co.uk/developer/api-dashboard/signals?tab=leads&id=${encodeURIComponent(subscriptionId)}`,
          });
        }

        if (action === "delete") {
          const response = await axios.delete(
            `${PRECEPT_API_URL}/v1/subscriptions/leads/${subscriptionId}`,
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        return formatResponse({ success: false, message: `Unknown action: ${action}` });
      } catch (error) {
        return formatError(error, `lead subscription action '${action}'`);
      }
    },
  );
}
