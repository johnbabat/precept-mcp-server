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
  "Canonical department names to find employees or insights for. Must be chosen from the enum values. " +
  "CONCEPTUAL MAPPING: Map broad business functions to the closest canonical enum options: " +
  "- 'Commercial', 'GTM', 'Go-to-market' -> ['Sales', 'Marketing']; " +
  "- 'Revenue', 'BizDev' -> ['Sales', 'Finance & Accounting']; " +
  "- 'Tech', 'Software', 'Developers' -> ['Engineering and Technical', 'Information Technology']; " +
  "- 'AI', 'ML', 'Data Science' -> ['Data & Analytics', 'Engineering and Technical']; " +
  "- 'People', 'Talent', 'Recruiting' -> ['Human Resources']; " +
  "- 'Leadership', 'Management' -> ['C-Suite', 'CEO', 'COO']; " +
  "- 'Cybersecurity', 'InfoSec' -> ['Security', 'Information Technology']; " +
  "- 'Supply Chain' -> ['Operations', 'Logistics']. " +
  "For bespoke or custom role titles (e.g. 'RevOps', 'DevRel', 'Full Stack Engineer'), use jobTitles instead. " +
  "SUBSCRIPTION LIMITS: Max 5 departments and max 10 job titles per subscription.";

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
        "The type of structured enrichment to perform. " +
          "Company-level: 'technology_stack', 'revenue', 'recent_funding'. " +
          "Department-level (requires departments/jobTitles): 'employee_count', 'employee_count_change', 'department_ratio', 'job_posting_insights'. " +
          "Lead-level: 'decision_makers' (finds key people by seniority), 'all_employees' (entire directory).",
      ),
    departments: z
      .array(departmentEnum)
      .max(40)
      .optional()
      .describe(DEPARTMENTS_DESCRIPTION),
    jobTitles: z
      .array(z.string())
      .max(40)
      .optional()
      .describe(
        "Job titles to find employees for. Any title works (e.g. 'Software Engineer', 'VP Sales', 'Head of Marketing'). " +
          "NOTE: The combined sum of departments and jobTitles must not exceed 40.",
      ),
    country: z
      .array(z.string())
      .optional()
      .describe(
        "Filter decision makers by country (e.g. ['United States', 'United Kingdom']). Only applicable for decision_makers type.",
      ),
    includeContactDetails: z
      .boolean()
      .optional()
      .describe(
        "Find verified email addresses and phone numbers for decision makers. Only applicable for decision_makers type. Adds contact enrichment cost per person found (3 credits for email per person, 10 for phone per person, or 13 for both per person). Contact details add significant cost, so enable this when the user asks for emails or phone numbers.",
      ),
    decisionMakersLimit: z
      .number()
      .optional()
      .describe(
        "Max number of decision makers to return per company. Defaults to 5. Only applicable for decision_makers type.",
      ),
    limitType: z
      .enum(["per_role", "overall"])
      .optional()
      .describe(
        "How the decisionMakersLimit is applied. 'overall' (default): limit is a total maximum across all roles, searched sequentially. 'per_role': limit applies per department/job title.",
      ),
  })
  .optional()
  .describe(
    "Optional enrichment configuration. See Precept API docs for detailed enrichment types and costs.",
  );

// Shared Zod schemas for tool outputs (enables structured JSON support and removes 'OUTPUT SCHEMA RECOMMENDED' badge in ChatGPT)
const asyncJobInitOutputSchema = z
  .object({
    enrichment_id: z
      .string()
      .optional()
      .describe("The unique job ID to poll with precept_get_job_status"),
    message: z
      .string()
      .optional()
      .describe("Status message describing the initialized job"),
    finalLimit: z
      .number()
      .optional()
      .describe("Adjusted limit based on available credit balance"),
  })
  .passthrough()
  .describe("Initialization response containing the jobId to poll for results");

const companyProfileOutputSchema = z
  .object({
    company_name: z.string().optional().describe("The user's company"),
    description: z.string().optional().describe("What the company does"),
    icp: z
      .string()
      .optional()
      .describe(
        "The user's own ideal customer profile; empty if they haven't saved one",
      ),
    can_edit_description: z
      .boolean()
      .optional()
      .describe(
        "Whether this user is an admin, who can change the company description",
      ),
    previous: z
      .object({
        description: z.string().optional(),
        icp: z.string().optional(),
      })
      .passthrough()
      .optional()
      .describe("After a change: the text it replaced"),
  })
  .passthrough()
  .describe("The company's description and the user's own ICP");

const jobStatusOutputSchema = z
  .object({
    enrichment_id: z.string().optional().describe("The job ID"),
    status: z
      .string()
      .optional()
      .describe(
        "Current lifecycle status of the job (e.g. 'pending', 'in_progress', 'processing', 'completed', 'failed')",
      ),
    name: z
      .string()
      .optional()
      .describe("Readable name of the job if specified"),
    progress: z
      .object({
        completed: z
          .number()
          .optional()
          .describe("Number of items processed so far"),
        total: z.number().optional().describe("Total items to process"),
        skipped: z.number().optional().describe("Number of skipped items"),
      })
      .optional()
      .describe("Progress counters while the job is still running"),
    results: z
      .any()
      .optional()
      .describe("Array of discovered lead or company objects when completed"),
    error: z
      .string()
      .optional()
      .describe("What to tell the user when the job's status is 'failed'"),
    search_summary: z
      .object({
        requested: z.number().optional().describe("The most leads asked for"),
        returned: z.number().optional().describe("Leads returned"),
        posts_found: z
          .number()
          .optional()
          .describe("Posts LinkedIn returned for the keywords"),
        keyword_matches: z
          .number()
          .optional()
          .describe("People whose post matched the keywords"),
        not_a_match: z
          .number()
          .optional()
          .describe("People the AI filter dropped as not what was wanted"),
        locations_checked: z
          .number()
          .optional()
          .describe("People whose location was checked"),
        outside_location: z
          .number()
          .optional()
          .describe(
            "Of those checked, people elsewhere or whose location couldn't be confirmed",
          ),
      })
      .passthrough()
      .optional()
      .describe(
        "Post searches only: why fewer leads than the limit came back. Use it to explain a short result.",
      ),
    cost: z
      .object({
        credits: z
          .number()
          .optional()
          .describe("Total credits billed for this job"),
        breakdown: z
          .array(
            z
              .object({
                item: z
                  .string()
                  .describe(
                    "What was charged, e.g. leads, leads_with_contact_found, insights, insights_with_contact_found, posts, post_activity, emails, phones",
                  ),
                count: z.number().describe("How many were charged"),
                credits: z.number().describe("Credits for this item"),
              })
              .passthrough(),
          )
          .optional()
          .describe("Itemised credits for lead jobs"),
      })
      .passthrough()
      .optional()
      .describe("Credit cost summary"),
    phones_found: z
      .number()
      .optional()
      .describe("Total phone numbers successfully found"),
    emails_found: z
      .number()
      .optional()
      .describe("Total email addresses successfully found"),
  })
  .passthrough()
  .describe("Job status and full data results when completed");

const checkCreditsOutputSchema = z
  .object({
    credits: z
      .number()
      .optional()
      .describe("Available credit balance for this account"),
    versionStatus: z
      .object({
        serverVersion: z
          .string()
          .optional()
          .describe("Currently running MCP server version"),
        status: z.string().optional().describe("Server status code"),
        message: z.string().optional().describe("Status message"),
      })
      .optional()
      .describe("MCP server version status"),
  })
  .passthrough()
  .describe("Current available credit balance and version status");

const checkVersionOutputSchema = z
  .object({
    serverVersion: z
      .string()
      .optional()
      .describe("Currently running MCP server version"),
    status: z.string().optional().describe("Server status code"),
    message: z.string().optional().describe("Status message"),
  })
  .passthrough()
  .describe("MCP server version status");

const leadInputSchema = z.object({
  linkedinUrl: z.string().describe("LinkedIn profile URL of the lead"),
  name: z.string().optional().describe("Full name of the lead"),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  company: z.string().optional().describe("Company or employer name"),
  title: z.string().optional().describe("Job title"),
  note: z
    .string()
    .optional()
    .describe("Custom personalized connection note specifically for this lead (invite campaigns)"),
  messages: z
    .array(z.string())
    .optional()
    .describe("Instead of 'message', to send this lead 2 to 4 messages one after another, in order."),
  message: z
    .string()
    .optional()
    .describe(
      "The direct message for this lead (message campaigns, type 'message'), as the user approved it. Up to 8000 characters; if the lead isn't a 1st-degree connection they're sent a plain invite first and get this message 12 hours after they accept, unless skipNotConnected is true.",
    ),
});

const extensionStatusOutputSchema = z
  .object({
    installed: z
      .boolean()
      .describe("Whether the Precept Chrome extension is installed"),
    active: z
      .boolean()
      .describe(
        "Whether the extension has communicated with Precept recently (<10 min)",
      ),
    lastSeenAt: z
      .string()
      .nullable()
      .optional()
      .describe("ISO timestamp of the last extension heartbeat check-in"),
    version: z
      .string()
      .nullable()
      .optional()
      .describe("Installed version of the Chrome extension"),
    chromeStoreUrl: z
      .string()
      .describe("Direct Chrome Web Store URL to install the extension"),
    message: z
      .string()
      .describe("Human-readable status summary and next action instructions"),
  })
  .passthrough()
  .describe("Status of the user's Precept Chrome extension");

const campaignViewSchema = z
  .object({
    id: z.string(),
    type: z.enum(["invite", "message"]).optional(),
    name: z.string(),
    status: z
      .string()
      .describe(
        "running, paused, queued, completed or cancelled. Message campaigns can also be preparing, or waiting (only people waiting to accept invites left).",
      ),
    queuePosition: z.number().optional().describe("Place in its queue (1 = next)"),
    queuePaused: z
      .boolean()
      .optional()
      .describe("The user paused every campaign of this type at once; nothing sends until they resume"),
    pauseReason: z
      .string()
      .nullable()
      .optional()
      .describe("Why it's held (e.g. daily_limit, weekly_limit); null when the user paused it"),
    resumeAt: z.string().nullable().optional().describe("ISO time a held campaign carries on by itself"),
    linkedCampaignId: z
      .string()
      .nullable()
      .optional()
      .describe("The invite campaign inviting a message campaign's people, or the message campaign an invite campaign was made for"),
    progress: z
      .object({})
      .passthrough()
      .optional()
      .describe("Counts. Both types: total, processed, remaining, awaitingAcceptance (invited, waiting to accept), accepted, failed. Invite campaigns also: invited, alreadyConnected, messaged, replied. Message campaigns also: sent, skipped, notAccepted, priorConversation."),
  })
  .passthrough();

const campaignQueueOutputSchema = z
  .object({
    extension: extensionStatusOutputSchema.optional(),
    inviteCampaigns: z
      .array(campaignViewSchema)
      .optional()
      .describe("Invite campaigns: the one at the top of the queue, then the queue in order, then paused ones, then finished ones"),
    messageCampaigns: z
      .array(campaignViewSchema)
      .optional()
      .describe(
        "Message campaigns, in their own queue: the active one, the queue, paused ones, then finished ones.",
      ),
    pacing: z
      .object({})
      .passthrough()
      .optional()
      .describe("Message pacing: dailyLimit, minutesBetweenMessages, sentLast24Hours, and nextSend for the running campaign"),
    campaign: campaignViewSchema.optional().describe("The campaign queued, fetched or changed"),
    recipients: z
      .array(z.object({}).passthrough())
      .optional()
      .describe("Each person in the campaign: recipient (name, linkedinUrl, company, title), status, acceptedAt and error. Invite campaigns also: note, invitedAt, messagedAt, repliedAt, with status queued, invited, accepted, replied, already_connected, skipped, failed or cancelled. Message campaigns also: message, sentAt, with status preparing, queued, sent, skipped, failed, awaiting_acceptance (invited first), follow_up (accepted, message due within 12 hours), not_accepted or cancelled."),
    nextCursor: z
      .string()
      .nullable()
      .optional()
      .describe("Pass as 'cursor' with action 'get' for the next page of people"),
    draft: z
      .object({
        id: z.string(),
        name: z.string(),
        recipientCount: z.number().optional(),
        reviewUrl: z.string().describe("Give the user this link: it opens the draft in Precept, where they review and launch it"),
      })
      .passthrough()
      .optional()
      .describe("The draft saved, fetched or changed. Nothing is sent until the user launches it in Precept."),
    drafts: z
      .array(z.object({ id: z.string(), name: z.string(), reviewUrl: z.string() }).passthrough())
      .optional()
      .describe("Message campaigns saved to review and launch in Precept"),
    skipped: z
      .array(z.object({ index: z.number(), reason: z.string() }).passthrough())
      .optional()
      .describe("Leads left out of a message campaign (by position in 'leads') and why"),
    notConnectedPolicy: z.string().optional(),
    estimatedDays: z.number().optional(),
    warning: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough()
  .describe("Campaigns: queued, listed, fetched or changed");

const subscriptionCompanySchema = z
  .object({
    companyName: z.string().describe("Name of the company."),
    companyWebsite: z
      .string()
      .optional()
      .describe(
        "Official company website domain or URL (e.g. 'stripe.com'). Recommended for accurate matching.",
      ),
    companyLinkedin: z
      .string()
      .optional()
      .describe(
        "Company LinkedIn URL (e.g. 'https://linkedin.com/company/stripe').",
      ),
  })
  .describe("Company to monitor for job postings.");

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
    droppedCompanies: z.array(z.any()).optional(),
    subscription: z.any().optional().describe("Detailed subscription configuration and latest run stats"),
    subscriptions: z
      .array(z.any())
      .optional()
      .describe("List of all job posting subscriptions (when action is 'list')"),
    count: z.number().optional().describe("Count of subscriptions returned"),
    latestResult: z.any().optional().describe("Most recently discovered job postings and decision makers"),
  })
  .passthrough()
  .describe("Result of job posting subscription operations (create, get, update, list, delete)");

const leadSubscriptionsOutputSchema = z
  .object({
    success: z.boolean().optional(),
    message: z.string().optional(),
    subscriptionId: z.string().optional(),
    name: z.string().optional(),
    status: z.string().optional(),
    frequencyDays: z.number().optional(),
    leadsCount: z.number().optional(),
    totalOrgSubscribedLeads: z
      .number()
      .optional()
      .describe("Total actively subscribed leads across all subscriptions for the organization (max 150)"),
    maxOrgSubscribedLeads: z.number().optional(),
    totalSubscribedLeads: z.number().optional(),
    maxAllowedLeads: z.number().optional(),
    nextRunAt: z.number().optional(),
    droppedLeads: z.array(z.any()).optional(),
    subscription: z.any().optional().describe("Detailed lead subscription configuration"),
    subscriptions: z
      .array(z.any())
      .optional()
      .describe("List of all lead signal subscriptions (when action is 'list')"),
    count: z.number().optional().describe("Count of lead subscriptions returned"),
    latestResult: z
      .any()
      .optional()
      .describe("Latest detected signals including job/role changes, relevant LinkedIn posts, relevant comments, and AI-generated outreach templates"),
  })
  .passthrough()
  .describe("Result of lead signal subscription operations (create, get, update, list, delete)");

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
        "Search and discover business leads/contacts using natural language queries. " +
        "Finds people matching your ideal customer profile and can enrich them with verified contact details and AI-powered insights. " +
        "Returns 30 leads by default; pass limit for more (max 1000). Uses credits (from 1 per lead, more with insights or contact details); precept_check_credits shows the balance. " +
        "Runs asynchronously and returns an enrichment_id (jobId). Check progress with precept_get_job_status; jobs can take up to about 10 minutes, so checking every ~4 seconds for up to about 150 checks before treating a job as stalled gives the best experience, with a brief progress update to the user every minute or so. " +
        "Results work well as a table. Users often follow up by asking for more leads or for emails and phone numbers via precept_enrich_leads.",
      inputSchema: z.object({
        query: z
          .string()
          .describe(
            "Natural language search query describing the target persona and company (e.g. 'Marketing heads at SaaS companies in California', 'CTOs at fintech startups in London with 50-200 employees').",
          ),
        limit: z
          .number()
          .max(1000)
          .optional()
          .describe(
            "Maximum number of leads to return (max 1000). Defaults to 30.",
          ),
        name: z
          .string()
          .optional()
          .describe(
            "A readable name for this enrichment job, used for searching on the Precept dashboard.",
          ),
        enrichType: z
          .array(z.enum(["emails", "phones"]))
          .optional()
          .describe(
            "Type of contact details to find. Options: 'emails' (+3 credits/lead), 'phones' (+10 credits/lead). Default: both (+13 credits/lead). Only used when includeContactDetails is true.",
          ),
        findInsights: z
          .boolean()
          .optional()
          .describe(
            "Generate AI insights for each lead including professional summary, top problems, internal strategic initiatives, and public appearances. Costs 1.4 credits per lead if true, 1 credit if false. Default: false.",
          ),
        includeContactDetails: z
          .boolean()
          .optional()
          .describe(
            "Whether to find and verify email addresses and phone numbers for each discovered lead. Enables waterfall search across 140+ data providers (+3 credits for email per lead, +10 for phone per lead, or +13 for both per lead). Increases processing time significantly for phone numbers. Contact details add significant cost, so enable this when the user asks for emails or phone numbers.",
          ),
        signal: z
          .object({
            type: z.literal("post_interaction"),
            keywords: z
              .array(z.string())
              .min(1)
              .max(5)
              .describe(
                "1 to 5 keywords or phrases to find leads who recently posted, commented on or shared relevant content. Likes and reactions don't count.",
              ),
          })
          .optional()
          .describe(
            "Optional LinkedIn activity signal for filtering persona search. Finds leads matching your query who recently engaged with relevant posts. Adds +0.5 credits per lead. (For discovering leads directly from post authors matching keywords without a persona query, use precept_get_leads_from_post_search).",
          ),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe(
            "Optional webhook URL to receive enrichment results. NOTE: NOT needed for MCP assistant workflows. You can omit this and use precept_get_job_status with the returned enrichment_id to fetch the results directly.",
          ),
        streamingResults: z
          .boolean()
          .optional()
          .describe(
            "Optional. When true (and webhookUrl is provided), contact results are progressively streamed to the webhook as each lead is enriched. NOT needed when polling with precept_get_job_status.",
          ),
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
        "Discover business leads and contacts directly from authors who recently published LinkedIn posts matching specific keywords. " +
        "Unlike precept_search_leads (which searches by persona query), this tool discovers leads directly from content authors without requiring a persona query. " +
        "Each result is one post author (a lead), not a raw post. By default (findFullProfile: false, 0.1 credits per lead), each result includes full_name, first_name, last_name, linkedin, user_name, plus a post object with url, content (truncated to 2000 characters), posted_at, likes_count and comments_count. Pass findFullProfile: true, or a location (1.1 credits per lead), to also enrich full profile fields (job_title, company_name, company_domain, location, country, connections_count, followers, enrich_email / enrich_phone). findInsights adds summary, top_problems, internal_strategic_initiatives and public_appearances (1.5 credits per lead). " +
        "Results come back in relevance order by default; pass sortBy 'likes' or 'comments' to get the most-engaged posts instead (Precept selects the top posts by that metric from a larger candidate pool, then returns them in descending order). " +
        "Results depend heavily on the timeframe (past 24 hours, week or month), so if the user hasn't said which, it's worth asking. " +
        "Short keywords of 1 to 3 words (e.g. ['SEO problem', 'struggling with SEO']) match far more posts than long sentences. " +
        "An AI filter (on by default) drops people who don't fit, such as sellers when the user wants buyers. limit is a maximum: the AI filter and location often leave far fewer, so tell the user this before searching. " +
        "The finished job's search_summary says how many were dropped and why; if few came back, share it and suggest a wider location, a longer timeframe (a week or month rather than 24h) or different keywords. " +
        "Returns 30 leads by default; pass limit for more (max 1000). Uses credits (from 0.1 per lead); precept_check_credits shows the balance. " +
        "Runs asynchronously and returns an enrichment_id (jobId). Check progress with precept_get_job_status; jobs can take up to about 10 minutes, so checking every ~4 seconds for up to about 150 checks before treating a job as stalled gives the best experience, with a brief progress update to the user every minute or so. " +
        "Results work well as a table. Users often follow up by asking for more leads or for emails and phone numbers via precept_enrich_leads.",
      inputSchema: z.object({
        keywords: z
          .array(z.string())
          .min(1)
          .max(5)
          .describe(
            "1 to 5 concise keywords or phrases to search LinkedIn posts for (e.g. ['SEO problem', 'struggling with SEO'] or ['AI workflow', 'marketing automation']). " +
              "Keep phrases short (1-3 words) to maximize search recall. Avoid full sentences or conversational filler.",
          ),
        description: z
          .string()
          .optional()
          .describe(
            "Who the user wants to find, and why (e.g. 'UK small business owners asking for help with a website, not agencies selling them'). " +
              "The AI filter uses this to understand the search, and follows it over the saved ICP if they differ, so always include it when you know what the user wants.",
          ),
        timeframe: z
          .enum(["24h", "day", "week", "month", "year"])
          .optional()
          .describe(
            "Timeframe of LinkedIn posts to search: '24h' (past 24 hours), 'week' (past week), 'month' (past month), or 'year' (past year). 'day' is also accepted for backward compatibility.",
          ),
        location: z
          .string()
          .optional()
          .describe(
            "Country only: one country to filter post authors by, as a two-letter ISO code (e.g. 'GB', 'US', 'DE'). Never a city, state or region (e.g. not 'London', 'Texas' or 'Europe'); those are rejected. For several countries, run one search each. England, Scotland, Wales and Northern Ireland all mean 'GB'. " +
              "Checks each author's profile location, so it automatically includes the full profile at 1.1 credits/lead instead of 0.1. Only returned leads are charged. Authors whose location can't be confirmed are left out, so there may be fewer leads than the limit.",
          ),
        aiFilter: z
          .boolean()
          .optional()
          .describe(
            "Checks each person against the ideal customer profile (ICP) saved for your company in Precept, and that their post uses the keywords the way the user expects. Default: true.",
          ),
        sortBy: z
          .enum(["relevance", "likes", "comments"])
          .optional()
          .describe(
            "How to rank posts: 'relevance' (default), 'likes' (most-liked posts first) or 'comments' (most-commented posts first). Sorting by likes/comments picks the top posts by that metric from a larger candidate pool, so it changes which leads are returned, not just their order. No extra cost.",
          ),
        exactMatch: z
          .boolean()
          .optional()
          .describe(
            "When true, requires the literal keyword or phrase (without singular/plural stemming) to appear directly in post.content. Default: false.",
          ),
        findFullProfile: z
          .boolean()
          .optional()
          .describe(
            "When false (default, 0.1 credits/lead), returns the author's name, LinkedIn URL, username, and post directly without full profile lookup. When true (1.1 credits/lead), enriches full profile details (job_title, company_name, company_domain, location, country, connections_count, followers). Automatically enabled when location is set, or when findInsights or includeContactDetails is true.",
          ),
        limit: z
          .number()
          .max(1000)
          .optional()
          .describe(
            "Maximum number of leads to return (max 1000). Defaults to 30. It's a maximum, not a target: with aiFilter or a location, expect fewer.",
          ),
        name: z
          .string()
          .optional()
          .describe(
            "A readable name for this enrichment job, used for searching on the Precept dashboard.",
          ),
        enrichType: z
          .array(z.enum(["emails", "phones"]))
          .optional()
          .describe(
            "Type of contact details to find. Options: 'emails' (+3 credits/lead), 'phones' (+10 credits/lead). Default: both (+13 credits/lead). Only used when includeContactDetails is true.",
          ),
        findInsights: z
          .boolean()
          .optional()
          .describe(
            "Generate AI insights for each lead including professional summary, top problems, internal strategic initiatives, and public appearances (automatically enables full profile lookup). Costs 1.5 credits per lead if true (1 profile + 0.4 insights + 0.1 post). Default: false.",
          ),
        includeContactDetails: z
          .boolean()
          .optional()
          .describe(
            "Whether to find and verify email addresses and phone numbers for discovered authors. Adds +3 credits for email, +10 for phone (or +13 for both) per person. Contact details add significant cost, so enable this when the user asks for emails or phone numbers.",
          ),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe(
            "Optional webhook URL to receive enrichment results. NOTE: NOT needed for MCP assistant workflows. You can omit this and use precept_get_job_status with the returned enrichment_id to fetch the results directly.",
          ),
        streamingResults: z
          .boolean()
          .optional()
          .describe(
            "Optional. When true (and webhookUrl is provided), contact results are progressively streamed to the webhook as each lead is enriched.",
          ),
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
        "Find the people who commented on and/or reacted to (liked, celebrated, etc.) a specific LinkedIn post, from its URL. " +
        "Use this when the user already has a post in mind; to discover posts by topic, use precept_get_leads_from_post_search instead. " +
        "Each result is one person, with their reaction and comment merged into one row: full_name, headline, linkedin (profile URL), user_name, profile_picture, profile_type ('individual' or 'organization'), engagement_types (['reaction'], ['comment'] or both), reaction_type (LinkedIn's names: LIKE = Like, PRAISE = Celebrate, APPRECIATION = Support, EMPATHY = Love, INTEREST = Insightful, ENTERTAINMENT = Funny; null if they only commented), comment_text, commented_at (ISO timestamp), comment_reply_count and is_comment_reply (comment fields are null for people who only reacted; LinkedIn doesn't expose when a reaction was made). " +
        "Commenters are listed first, then reactors. People who only reacted often have an ID-style profile URL (linkedin.com/in/ACoAA...) instead of a public username; it still opens their profile. " +
        "The completed job also includes summary counts (total_engagers, reactors, commenters) and the credits charged. " +
        "Returns up to 100 people by default; pass limit for more (max 1000). Uses 1 credit per person returned (the same base rate as precept_search_leads); if the balance covers fewer people than the limit, fewer are returned. precept_check_credits shows the balance. " +
        "Runs asynchronously and returns an enrichment_id (jobId). Check progress with precept_get_job_status; these jobs usually finish within a minute, so checking every ~4 seconds works well. " +
        "Results work well as a table (Name, Headline, Engagement, Reaction, Comment, Commented At, LinkedIn). Users often follow up by enriching people with precept_enrich_leads, or messaging or inviting them with a campaign (precept_campaign_queue).",
      inputSchema: z.object({
        postUrl: z
          .string()
          .describe(
            "The LinkedIn post to read engagement from: a post URL (e.g. https://www.linkedin.com/posts/... or https://www.linkedin.com/feed/update/urn:li:activity:...), an lnkd.in short link, an activity URN (urn:li:activity:...) or a post ID.",
          ),
        engagementTypes: z
          .array(z.enum(["reactions", "comments"]))
          .min(1)
          .optional()
          .describe(
            "Which engagers to collect: 'reactions' (likes and other reactions) and/or 'comments'. Default: both.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe(
            "Maximum number of people to return (max 1000). Defaults to 100. Commenters fill the limit first, then reactors.",
          ),
        includeCommentReplies: z
          .boolean()
          .optional()
          .describe(
            "Also include people who replied to other comments (is_comment_reply is true for them). Default: false.",
          ),
        name: z
          .string()
          .optional()
          .describe("A readable name for this job."),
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
        "Enrich a list of specific contacts with verified contact details and AI-powered insights. " +
        "Each lead can be identified by LinkedIn URL or a combination of first name, last name, and company name/domain. " +
        "Returns enriched data including verified emails, phone numbers, professional summary, top problems, strategic initiatives, and public appearances. " +
        "Uses credits (1.4 per lead with insights, 1 without, more with contact details); precept_check_credits shows the balance. " +
        "Runs asynchronously and returns an enrichment_id (jobId). Check progress with precept_get_job_status; jobs can take up to about 10 minutes, so checking every ~4 seconds for up to about 150 checks before treating a job as stalled gives the best experience, with a brief progress update to the user every minute or so.",
      inputSchema: z.object({
        leads: z
          .array(
            z.object({
              linkedinUrl: z
                .string()
                .optional()
                .describe(
                  "LinkedIn profile URL of the contact (e.g. 'https://linkedin.com/in/johndoe'). Highly recommended for most accurate enrichment.",
                ),
              firstName: z
                .string()
                .optional()
                .describe("First name of the contact."),
              lastName: z
                .string()
                .optional()
                .describe("Last name of the contact."),
              companyName: z
                .string()
                .optional()
                .describe("Name of the company where the contact works."),
              companyDomain: z
                .string()
                .optional()
                .describe("Domain of the company (e.g. 'stripe.com')."),
              enrichType: z
                .array(z.enum(["emails", "phones"]))
                .optional()
                .describe(
                  "Type of contact details to find for this lead. Options: 'emails' (+3 credits), 'phones' (+10 credits). Default: both (+13 credits).",
                ),
              customData: z
                .record(z.string())
                .optional()
                .describe(
                  "Custom key-value metadata to associate with this lead. Will be returned in results for easy mapping back to your system. Max 5 properties, values max 100 chars.",
                ),
            }),
          )
          .max(1000)
          .describe(
            "Array of leads to enrich (up to 1000). Each lead must have either a linkedinUrl OR a combination of firstName + lastName + (companyName or companyDomain).",
          ),
        name: z
          .string()
          .optional()
          .describe(
            "A readable name for this enrichment job, used for searching on the Precept dashboard.",
          ),
        findInsights: z
          .boolean()
          .optional()
          .describe(
            "Generate AI insights for each lead. On by default at +0.4 credits per lead; set to false to skip them when only contact details are needed.",
          ),
        includeContactDetails: z
          .boolean()
          .optional()
          .describe(
            "Whether to find and verify email and phone numbers (+3 credits for email per lead, +10 for phone per lead, or +13 for both per lead). If true, results include enrich_email and enrich_phone fields. Contact details add significant cost, so enable this when the user asks for emails or phone numbers.",
          ),
        translate: z
          .boolean()
          .optional()
          .describe(
            "Set to true if lead names are not in English. Names will be translated before enrichment for more accurate results.",
          ),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe(
            "Optional webhook URL to receive enrichment results. NOTE: NOT needed for MCP assistant workflows. You can omit this and use precept_get_job_status with the returned enrichment_id to fetch the results directly.",
          ),
        streamingResults: z
          .boolean()
          .optional()
          .describe(
            "Optional. When true (and webhookUrl is provided), contact results are progressively streamed to the webhook as each lead is enriched. NOT needed when polling with precept_get_job_status.",
          ),
        interests: z
          .array(z.string())
          .max(5)
          .optional()
          .describe(
            "Optional array of up to 5 keyword interests for the batch (e.g. ['Banking', 'Insurance']). Precept researches the web to find verified information about each person related to these topics and appends findings as '[<Keyword> Interest]: ...' paragraphs to their professional summary.",
          ),
        generateMessage: z
          .array(z.enum(["email", "linkedin"]))
          .optional()
          .describe(
            "Optional array specifying outreach channels to generate personalized messages for: 'email' (PIPE framework cold email: Problem, Impact, Proof, Engage under 70 words, < 6 words subject line) and/or 'linkedin' (SHIP framework conversational connection/DM: Signal, Hypothesis, Intro, Personalisation). Generates high-converting, tailored outreach copy using lead's profile, company problems, initiatives, and recent posts.",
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
        "Retrieve detailed insights and enrichments for a list of specific companies. " +
        "Provide companies by website URL or LinkedIn URL, and optionally specify enrichments like decision makers, technology stack, revenue, funding, employee counts, and department ratios. " +
        "You can also ask custom natural language queries about each company (e.g. 'What CRM do they use?'). " +
        "Uses credits (from 0.5 per company, more per enrichment); precept_check_credits shows the balance. " +
        "Runs asynchronously and returns an enrichment_id (jobId). Check progress with precept_get_job_status; jobs can take up to about 10 minutes, so checking every ~4 seconds for up to about 150 checks before treating a job as stalled gives the best experience, with a brief progress update to the user every minute or so.",
      inputSchema: z.object({
        companies: z
          .array(
            z.object({
              companyName: z
                .string()
                .optional()
                .describe("The name of the company."),
              companyWebsite: z
                .string()
                .optional()
                .describe(
                  "The official website URL or domain (e.g. 'stripe.com' or 'https://stripe.com').",
                ),
              companyLinkedin: z
                .string()
                .optional()
                .describe(
                  "The LinkedIn company page URL (e.g. 'https://linkedin.com/company/stripe').",
                ),
              customData: z
                .record(z.string())
                .optional()
                .describe(
                  "Custom key-value metadata to associate with this company for mapping results back to your system. Max 5 properties, values max 100 chars.",
                ),
            }),
          )
          .max(5000)
          .describe(
            "List of companies to retrieve insights for (up to 5000). Each company must have at least a companyWebsite or companyLinkedin.",
          ),
        enrichments: enrichmentsSchema,
        name: z
          .string()
          .optional()
          .describe("A readable name for this enrichment job."),
        queries: z
          .array(z.string())
          .optional()
          .describe(
            "Custom natural language questions to ask about each company (e.g. ['What CRM do they use?', 'What compliance certifications do they hold?']). Each query costs 0.3 credits per company. Responses returned in query_responses field.",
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
        "Search for companies using natural language queries and optionally enrich them with insights, decision makers, or custom queries. " +
        "Examples: 'SaaS companies in London with 50-200 employees', 'Y Combinator startups in fintech', 'AI companies in Berlin'. " +
        "Returns 30 companies by default; pass limit for more. Uses credits (from 0.5 per company, more per enrichment); precept_check_credits shows the balance. " +
        "Runs asynchronously and returns an enrichment_id (jobId). Check progress with precept_get_job_status; jobs can take up to about 10 minutes, so checking every ~4 seconds for up to about 150 checks before treating a job as stalled gives the best experience, with a brief progress update to the user every minute or so. " +
        "Results work well as a table.",
      inputSchema: z.object({
        query: z
          .string()
          .describe(
            "Natural language query to search for companies (e.g. 'SaaS companies in the UK with 50-200 employees').",
          ),
        limit: z
          .number()
          .max(1000)
          .optional()
          .describe(
            "Maximum number of companies to return (max 1000). Defaults to 30.",
          ),
        name: z
          .string()
          .optional()
          .describe("A readable name for this enrichment job."),
        enrichments: enrichmentsSchema,
        queries: z
          .array(z.string())
          .optional()
          .describe(
            "Custom natural language questions to ask about each discovered company. Each query costs 0.3 credits per company.",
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
        "Check the status and retrieve results of any Precept enrichment or search job. " +
        "All Precept tools (search leads, post search, post engagers, enrich leads, company insights, search companies) are asynchronous and return an enrichment_id (jobId). " +
        "Returns status 'pending', 'processing' or 'in_progress' with progress info while running, 'completed' with the full results, or 'failed' with error details. " +
        "Jobs can take up to about 10 minutes. Checking every ~4 seconds for up to about 150 checks gives the best experience, with a brief progress update to the user every minute or so. " +
        "If a job is still running after that, it's usually still working: share the jobId so the user can check back later.",
      inputSchema: z.object({
        jobId: z
          .string()
          .describe(
            "The enrichment_id returned by any of the Precept search or enrichment tools.",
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
        "Check the remaining credit balance for your Precept account. " +
        "Returns the total number of credits currently available for search and enrichment tasks, along with the running server version.",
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
        "View or update the user's company description and their own ideal customer profile (ICP), which Precept uses to judge who is a good lead and to write outreach. " +
        "Call it with no parameters to view them. Pass description, icp or both to change them; each replaces what's saved. " +
        "The ICP is the user's own (each teammate has their own), so they can always change it. The description is the whole company's: only its admins can change it (can_edit_description says whether this user can). View the current text first, show the user the new text, and only save once they agree. " +
        "The result of a change includes the previous text, in case they want it back. Free.",
      inputSchema: z.object({
        description: z
          .string()
          .min(1)
          .max(5000)
          .optional()
          .describe(
            "What the company does and sells. At least 200 characters works best.",
          ),
        icp: z
          .string()
          .max(2000)
          .optional()
          .describe(
            "Who the user sells to: industries, company sizes, locations, buyers' job titles, and who isn't a good fit. An empty string removes it.",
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
      description:
        "Returns the version of the Precept MCP server that is currently running.",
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
        "Check whether the user's Precept Chrome extension is installed, active, and communicating with Precept. " +
        "Automated outreach runs in the background of Google Chrome via this extension (no open tabs or DOM interaction needed). " +
        "If the extension is not installed or inactive, the response contains instructions and a direct Chrome Web Store link for the user.",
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
        "LinkedIn outreach campaigns, sent by the user's Precept Chrome extension while Chrome is open. " +
        "Two types: 'invite' sends connection requests, optionally with a note; 'message' sends each lead a direct message (people not connected are invited first and messaged 12 hours after they accept, unless skipNotConnected). " +
        "Each type has its own queue: one runs at a time, the rest wait in order. Message campaigns send one person at a time, 1-3 minutes apart, at most 30 a day. " +
        "Actions: " +
        "- 'save_draft': the usual way to set up a message campaign. Saves it (name, leads with their 'message', or a 'messageTemplate') for the user to review, edit and launch in the Precept web app; give them the reviewUrl. Nothing is sent. " +
        "- 'queue': start a campaign straight away (type, name, leads): invite campaigns, or a message campaign when the user asks to send it from here. Show the user every message and get their go-ahead first. " +
        "Before either, ask the user in one message how it should go out, for whatever they haven't said: the wording (one message for all, or one each), sending hours, and whether to include people they've already talked to. " +
        "- 'edit': change what hasn't been sent. With campaignId and recipientId: that person's 'message' (or 'messages'). With campaignId alone: a message campaign's 'sendWindow'. With draftId: the draft's name, messageTemplate, sendWindow, messagePeopleWhoReplied, or some leads' own 'message'. " +
        "- 'remove': take one person out before they're contacted (campaignId and recipientId, from 'get'). " +
        "- 'delete_draft': delete a draft (draftId). " +
        "- 'get_queue': the extension's status, every campaign of both types with progress and pacing, and saved drafts. " +
        "- 'get': one campaign (campaignId) or draft (draftId) and its people, 50 at a time (pass 'cursor' for more). " +
        "- 'pause' / 'resume' / 'cancel': by campaignId; without one they act on the running or paused invite campaign. Pausing a campaign lets the next one in its queue start; cancelling a message campaign drops its unsent messages for good. " +
        "The people in a campaign or draft are also saved as a free Connections list in Precept. To message one person, use one lead.",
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
          .describe("What to do."),
        type: z
          .enum(["invite", "message"])
          .optional()
          .describe(
            "For 'queue': 'invite' (default) sends connection requests; 'message' sends each lead a direct message.",
          ),
        name: z
          .string()
          .optional()
          .describe("Campaign name (required for 'queue' and 'save_draft'). Its people are also saved as a free Connections list under this name."),
        leads: z
          .array(leadInputSchema)
          .optional()
          .describe("People to contact (required for 'queue' and 'save_draft'). For 'edit' with a draftId: only the people whose message changes."),
        noteTemplate: z
          .string()
          .optional()
          .describe("Type 'invite': a connection note for everyone without their own 'note', with {{firstName}}, {{name}}, {{company}} and {{title}}. Omit for plain invites."),
        messageTemplate: z
          .string()
          .optional()
          .describe(
            "Type 'message': the message for leads without their own 'message', with {{firstName}}, {{name}}, {{company}} and {{title}}.",
          ),
        messageTemplates: z
          .array(z.string())
          .optional()
          .describe("Type 'message': instead of 'messageTemplate', 2 to 4 messages everyone gets one after another, in order."),
        skipNotConnected: z
          .boolean()
          .optional()
          .describe(
            "Type 'message' with 'queue': skip leads who aren't 1st-degree connections (default false; drafts always invite them first). By default they're sent a plain invite (no note) through a linked invite campaign and get their message 12 hours after they accept; invites not accepted within 30 days are dropped.",
          ),
        messagePeopleWhoReplied: z
          .boolean()
          .optional()
          .describe(
            "Type 'message': also message people who have ever messaged the user on LinkedIn (default false). By default they're skipped when their turn comes (shown as skipped, 'prior_conversation'), so a campaign message never lands in the middle of a real conversation; people who never replied still get it. Set true only when the user says this campaign suits people they're already talking to.",
          ),
        sendWindow: z
          .object({
            start: z.string().describe("24-hour start time, e.g. '08:00'."),
            end: z
              .string()
              .describe("24-hour end time on the same day, at least 30 minutes after start, e.g. '10:00'."),
            weekdaysOnly: z
              .boolean()
              .optional()
              .describe("Send Monday to Friday only (default false)."),
            timeZone: z
              .string()
              .describe("The user's IANA time zone, e.g. 'Europe/London'. Ask if you don't know it."),
          })
          .nullable()
          .optional()
          .describe(
            "Type 'message': optional. Only send between these times each day, maybe weekdays only. Outside it the campaign (and the message queue behind it) waits; the usual limits still apply inside it, so a short window sends fewer a day. Omit to send whenever pacing allows; null with 'edit' removes it.",
          ),
        campaignId: z
          .string()
          .optional()
          .describe("The campaign for 'get', 'edit', 'remove', 'pause', 'resume' and 'cancel' (from 'queue' or 'get_queue')."),
        draftId: z
          .string()
          .optional()
          .describe("The draft for 'get', 'edit' and 'delete_draft' (from 'save_draft' or 'get_queue')."),
        recipientId: z
          .string()
          .optional()
          .describe("The person for 'edit' and 'remove': their 'id' in the campaign's recipients, from 'get'."),
        message: z
          .string()
          .optional()
          .describe("For 'edit' with a recipientId: their new message."),
        messages: z
          .array(z.string())
          .optional()
          .describe("For 'edit' with a recipientId who gets several messages: all of them, in order."),
        cursor: z
          .string()
          .optional()
          .describe("For 'get': the nextCursor from the previous page."),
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
      skipNotConnected,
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
                notConnected: skipNotConnected ? "skip" : "invite_first",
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
        "Manage automated recurring job posting subscriptions to monitor target companies or natural language queries for active hiring signals and discover decision makers. " +
        "Actions: " +
        "- 'create': Create a subscription. Supports query-driven mode ('query', 'limit') or company-driven mode ('companies', 'departments', 'jobTitles'). Set cadence with 'frequencyDays' (7-30). " +
        "- 'get': Retrieve a subscription by 'subscriptionId', including latest hiring findings and decision makers. " +
        "- 'update': Update target companies, query, departments, cadence, webhookUrl, or status ('active'/'paused') by 'subscriptionId'. " +
        "- 'list': List all job posting subscriptions. " +
        "- 'delete': Cancel and permanently delete a subscription by 'subscriptionId'.",
      inputSchema: z.object({
        action: z
          .enum(["create", "get", "update", "list", "delete"])
          .describe("The subscription action to perform."),
        subscriptionId: z
          .string()
          .optional()
          .describe("The unique subscription ID (required for 'get', 'update', 'delete')."),
        name: z
          .string()
          .optional()
          .describe("A readable name for this subscription (for 'create' or 'update')."),
        query: z
          .string()
          .optional()
          .describe(
            "Natural language search query string for query-driven mode (e.g. 'active marketing or sales jobs posted by companies with 20-1000 employees in fmcg in the US'). Mutually exclusive with 'companies'.",
          ),
        limit: z
          .number()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of job postings to scan per run for query-driven mode (min 1, max 100, default 30)."),
        companies: z
          .array(subscriptionCompanySchema)
          .max(100)
          .optional()
          .describe("Array of up to 100 companies to monitor (for company-driven mode, or full replacement in 'update')."),
        addCompanies: z
          .array(subscriptionCompanySchema)
          .optional()
          .describe("Append new companies to the existing monitored list in 'update'."),
        removeCompanyWebsites: z
          .array(z.string())
          .optional()
          .describe("List of company website domains to remove in 'update'."),
        departments: z
          .array(departmentEnum)
          .max(5)
          .optional()
          .describe(DEPARTMENTS_DESCRIPTION),
        jobTitles: z
          .array(z.string())
          .max(10)
          .optional()
          .describe("Specific job titles to monitor (max 10)."),
        frequencyDays: z
          .number()
          .min(7)
          .max(30)
          .optional()
          .describe("Cadence in days between automated checks (7 to 30, default 7)."),
        runImmediately: z
          .boolean()
          .optional()
          .describe("Whether to immediately start the first run upon creation (default: true)."),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe("Optional webhook URL where findings will be POSTed on each completed run."),
        status: z
          .enum(["active", "paused"])
          .optional()
          .describe("Change subscription status: 'active' to run on schedule, 'paused' to halt (for 'update')."),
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
            const { seenLeadIds, ...rest } = sub;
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
          return formatResponse({
            success: data?.success ?? true,
            message: data?.message ?? "Subscription created successfully.",
            subscriptionId: data?.subscriptionId || sub.id,
            status: data?.status || sub.status,
            nextRunAt: data?.nextRunAt || sub.nextRunAt,
            ...(data?.droppedCompanies?.length
              ? { droppedCompanies: data.droppedCompanies }
              : {}),
          });
        }

        // 'get', 'update', 'delete' require subscriptionId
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
            const { seenLeadIds, ...rest } = data.subscription;
            data.subscription = {
              ...rest,
              seenLeadsCount:
                data.subscription.seenLeadsCount ?? (seenLeadIds?.length || 0),
            };
          }
          return formatResponse(data);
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
          if (status !== undefined) updateFields.status = status;

          const response = await axios.patch(
            `${PRECEPT_API_URL}/v1/subscriptions/job-postings/${subscriptionId}`,
            updateFields,
            { headers: getHeaders() },
          );
          const data = response.data;
          const sub = data?.subscription || {};
          return formatResponse({
            success: data?.success ?? true,
            message: data?.message ?? "Subscription updated successfully.",
            subscriptionId: data?.subscriptionId || sub.id || subscriptionId,
            status: data?.status || sub.status,
            nextRunAt: data?.nextRunAt || sub.nextRunAt,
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
        "Manage automated recurring lead signal subscriptions to monitor target people via LinkedIn URLs for job changes, role title changes, new LinkedIn posts, and recent relevant comments. " +
        "Uses credits: 1 per lead on every run including the baseline, plus 0.4 per lead with a signal on that run; adding or replacing leads costs 1 per lead. " +
        "Actions: " +
        "- 'create': Subscribe to monitor leads (up to 150 total leads org quota) with a 7-30 day cadence and optional company description for AI relevance evaluation. Baseline company/title is saved on initial run. " +
        "- 'get': Retrieve subscription details and latest detected signals (job/title changes, LinkedIn post content, relevant comments, and generated outreach message templates). " +
        "- 'update': Add/remove leads, modify cadence (7-30d), update company description, set/clear webhookUrl, or pause/resume. " +
        "- 'list': List all lead subscriptions with lead counts, quota usage, and schedules. " +
        "- 'delete': Cancel and permanently remove a lead subscription.",
      inputSchema: z.object({
        action: z
          .enum(["create", "get", "update", "list", "delete"])
          .describe("The lead subscription action to perform."),
        subscriptionId: z
          .string()
          .optional()
          .describe("The unique lead subscription ID (required for 'get', 'update', 'delete')."),
        name: z
          .string()
          .optional()
          .describe("Descriptive name for this lead subscription (for 'create' or 'update')."),
        description: z
          .string()
          .optional()
          .describe("Context on what your company does or topics you care about. Used by AI to evaluate relevance of candidate LinkedIn posts and comments (for 'create' or 'update')."),
        leads: z
          .array(
            z.union([
              z.string().describe("LinkedIn profile URL (e.g. 'https://www.linkedin.com/in/username')"),
              z.object({
                linkedinUrl: z.string().describe("LinkedIn profile URL"),
                name: z.string().optional().describe("Lead's full name"),
                customData: z.record(z.string()).optional().describe("Optional custom metadata"),
              }),
            ]),
          )
          .min(1)
          .max(150)
          .optional()
          .describe("List of target leads using LinkedIn profile URLs (up to 150 total, for 'create')."),
        frequencyDays: z
          .number()
          .min(7)
          .max(30)
          .optional()
          .default(7)
          .describe("Frequency cadence in days between checks (7 to 30, default 7)."),
        runImmediately: z
          .boolean()
          .optional()
          .default(true)
          .describe("Whether to immediately trigger the first check upon creation (for 'create', default: true)."),
        webhookUrl: z
          .string()
          .optional()
          .describe("Optional webhook URL where signal findings will be POSTed on each completed run."),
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
          .describe("Additional target leads to monitor (for 'update', subject to org 150 leads quota)."),
        removeLeadUrls: z
          .array(z.string())
          .optional()
          .describe("List of LinkedIn URLs to remove from monitoring (for 'update')."),
        status: z
          .enum(["active", "paused"])
          .optional()
          .describe("Change subscription status: 'active' to run on schedule, 'paused' to halt (for 'update')."),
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
          return formatResponse(response.data);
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
            },
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
        }

        // 'get', 'update', 'delete' require subscriptionId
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
          return formatResponse(response.data);
        }

        if (action === "update") {
          const updateFields: any = {};
          if (name !== undefined) updateFields.name = name;
          if (description !== undefined) updateFields.description = description;
          if (frequencyDays !== undefined) updateFields.frequencyDays = frequencyDays;
          if (addLeads !== undefined) updateFields.addLeads = addLeads;
          if (removeLeadUrls !== undefined) updateFields.removeLeadUrls = removeLeadUrls;
          if (webhookUrl !== undefined) updateFields.webhookUrl = webhookUrl;
          if (status !== undefined) updateFields.status = status;

          const response = await axios.patch(
            `${PRECEPT_API_URL}/v1/subscriptions/leads/${subscriptionId}`,
            updateFields,
            { headers: getHeaders() },
          );
          return formatResponse(response.data);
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
