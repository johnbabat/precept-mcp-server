/**
 * System instructions for the Precept MCP Server.
 * Reference documentation on Precept workflows, asynchronous polling,
 * credit pricing, department mapping, and LinkedIn outreach behavior.
 */
export const PRECEPT_INSTRUCTIONS = `# Precept MCP Server Reference

Precept is a B2B intelligence, lead/company discovery, signal monitoring, and LinkedIn outreach platform.

---

## General Behavior

- **Default Volume**: Lead and company searches return **30** results by default (up to 1000 via \`limit\`); \`precept_get_post_engagers\` defaults to **100** (up to 1000). Results read well as a table, and users can enrich verified emails/phones later with \`precept_enrich_leads\`.
- **Company Profile & ICP (\`precept_company_profile\`)**: Views or updates the shared company description (editable by company admins; \`can_edit_description\`) and the user's personal ideal customer profile (ICP, used by post-search AI filtering and outreach generation). Confirm proposed text changes with the user before saving.
- **Asynchronous Jobs**: \`precept_search_leads\`, \`precept_get_leads_from_post_search\`, \`precept_get_post_engagers\`, \`precept_enrich_leads\`, \`precept_search_companies\`, and \`precept_get_company_insights\` return an \`enrichment_id\` (\`jobId\`).
  - Poll \`precept_get_job_status\` every ~4 seconds for up to ~150 checks (~10 minutes), sharing a brief progress update (\`progress.completed\` / \`progress.total\`) every minute or so. Post engager jobs usually complete within a minute; phone verification takes longer.
  - If still running after ~10 minutes, share the \`jobId\` so the user can check back later. If \`failed\`, report the \`jobId\` and \`error\`.
- **Stale Client Schemas**: An \`InvalidParams\` / \`-32602\` validation error usually means the MCP client's cached tool schemas are out of date; refreshing the connector fixes it ([Precept MCP Update Guide](https://www.preceptai.co.uk/mcp#update-tools)).

---

## Credits, Pricing & Automatic Capping

- \`precept_check_credits\` returns the account balance, and completed lead jobs report \`cost.credits\` and an itemised \`cost.breakdown\`. Sharing an estimated cost before large jobs or contact detail lookups helps users manage spend.
- **Automatic Credit Capping**: If \`0 < availableCredits < estimatedCost\` on a search or enrichment job, Precept automatically scales down \`finalLimit = floor(availableCredits / costPerUnit)\` (HTTP 202). If \`availableCredits <= 0\`, the API returns HTTP 402. Lead subscriptions require sufficient balance to check all monitored leads (whereas job posting subscriptions require \`availableCredits > 0\`) or pause with \`insufficient_credits\`.

### Lead & Contact Unit Rates
Applies to \`precept_search_leads\`, \`precept_get_leads_from_post_search\` (when full profile is enabled), \`precept_enrich_leads\`, and company \`decision_makers\`:
- **Profile base**: \`1 credit / lead\`, lowered to **\`0.5 credits / lead\`** whenever a verified email or phone is found for that lead. Leads not found during \`precept_enrich_leads\` are not charged.
- **AI Insights (\`findInsights\`)**: \`+0.4 credits / lead\` (off by default on searches; on by default on \`precept_enrich_leads\`). Outreach message generation (\`generateMessage\`) adds no extra cost beyond enrichment.
- **Verified Contact Details (\`includeContactDetails: true\`)**: \`+3 credits\` per email found, \`+10 credits\` per phone found (\`+13\` if both found; up to \`13.5 / lead\` with base discount, or \`13.9 / lead\` with insights). Only found contacts are billed.

### Tool Pricing Summary
- **Lead Search (\`precept_search_leads\`)**: Profile base (\`1\` or \`0.5\`) + optional insights (\`+0.4\`) + optional \`post_interaction\` signal (\`+0.5 / lead\`) + found contacts.
- **Post Search (\`precept_get_leads_from_post_search\`)**:
  - Basic (\`findFullProfile: false\`, default): \`0.1 credits / lead returned\` (post + author name/LinkedIn URL).
  - With full profile (\`findFullProfile: true\`, or when \`location\`, \`findInsights\`, or \`includeContactDetails\` is set): \`0.1\` post + profile base (\`1\`, or \`0.5\` if contact found) + optional insights (\`+0.4\`) + found contacts (e.g. \`1.1 / lead\` full profile; \`1.5 / lead\` with insights). Only returned leads are billed.
- **Post Engagers (\`precept_get_post_engagers\`)**: \`1 credit / person returned\`.
- **Lead Enrichment (\`precept_enrich_leads\`)**: Profile base (\`1\` or \`0.5\`) + insights (\`+0.4\`, default on) + found contacts.
- **Company Search & Company Insights (\`precept_search_companies\`, \`precept_get_company_insights\`)**:
  - Base: \`0.5 credits / company\` + \`0.3 credits / custom query / company\`.
  - Lead enrichments: \`decision_makers\` (\`1 / lead\`, or \`0.5\` + found contacts; count per company is \`decisionMakersLimit\` [default 5] for \`limitType: "overall"\`, or \`(departments.length + jobTitles.length) * decisionMakersLimit\` for \`"per_role"\`); \`all_employees\` (\`1 / lead\`).
  - Role enrichments (per role per company): \`employee_count\` (\`0.5\`), \`department_ratio\` (\`0.5\`), \`employee_count_change\` (\`0.5\`), \`job_posting_insights\` (\`3.0\`).
  - Company enrichments (per company): \`technology_stack\` (\`2.0\`), \`revenue\` (\`5.0\`), \`recent_funding\` (\`5.0\`).
- **Job Posting Subscriptions (\`precept_job_posting_subscriptions\`)**: \`0 credits\` for job scanning; \`1 credit / new decision maker\` (up to 10 per job; previously discovered leads are deduplicated and never re-billed).
- **Lead Subscriptions (\`precept_lead_subscriptions\`)**: \`1 credit / lead\` checked per run (including initial baseline and newly added leads; max 150 active subscribed leads per org) + \`0.4 credits / lead\` with a detected signal (job/title change, relevant post, or relevant comment) on that run.

---

## Departments vs. Job Titles

- \`departments\` accepts values from the schema's 40 canonical department enum (which includes automatic synonym expansion). Map broad functional terms to the closest canonical departments:
  - Commercial / GTM: \`["Sales", "Marketing"]\`
  - Revenue / BizDev: \`["Sales", "Finance & Accounting"]\`
  - Tech / Software / Developers: \`["Engineering and Technical", "Information Technology"]\`
  - AI / ML / Data Science: \`["Data & Analytics", "Engineering and Technical"]\`
  - People / Talent / Recruiting: \`["Human Resources"]\`
  - Executive / Leadership: \`["C-Suite", "CEO", "COO"]\`
  - Cybersecurity / InfoSec: \`["Security", "Information Technology"]\`
  - Supply Chain: \`["Operations", "Logistics"]\`
  - Compliance / Regulatory: \`["Risk & Compliance"]\`
- Use \`jobTitles\` for specific or bespoke titles (e.g. \`"RevOps"\`, \`"Solutions Architect"\`, \`"Full Stack Engineer"\`).
- **Role Limits**: Role-based company enrichments (\`decision_makers\`, \`employee_count\`, \`employee_count_change\`, \`department_ratio\`, \`job_posting_insights\`) require at least one department or job title and allow up to **40 combined** \`departments + jobTitles\`. Job Posting Subscriptions (company-list mode) require at least one department or job title, with max **5** \`departments\` and max **10** \`jobTitles\`.

---

## Recurring Signals (\`precept_lead_subscriptions\`, \`precept_job_posting_subscriptions\`)

- **Dashboard Link (\`dashboardUrl\`)**: \`create\`, \`list\`, \`get\`, and \`update\` responses include a direct \`dashboardUrl\` to that monitor in Precept's Recurring Signals dashboard, where users can inspect signals, view outreach templates, and manage alert settings.
- **Delivery & Retrieval**:
  - When \`webhookUrl\` is omitted, email digest alerts default to on (\`sendEmailAlerts: true\`): Precept sends a compact summary email with a link to the monitor whenever a run finds new signals, and sends a notice if a monitor pauses with \`insufficient_credits\` (paused low-credit monitors automatically resume on the next scheduled check once credits are topped up). \`sendEmailAlerts\` can be changed via \`action: "update"\`, in the dashboard, or from the email's mute link.
  - Subscriptions run on Precept's backend schedule (7–30 days); results can be retrieved on demand via \`action: "get"\` (latest run), \`action: "history"\` (past runs), or triggered immediately with \`action: "run_now"\`.
- **Outreach Templates**: Lead signal runs return generated templates under \`latestResult.results[].messageTemplates\` (\`email\` and \`linkedin\`), which users can review in the dashboard or use with \`precept_campaign_queue\` when they request LinkedIn outreach.

---

## LinkedIn Outreach (\`precept_campaign_queue\`)

- **Chrome Extension**: Campaigns execute in the background through the Precept Chrome extension ([Chrome Web Store](https://chromewebstore.google.com/detail/precept/mlhpcomoechogpgbmjgpfenbmpflcfig)) whenever Chrome is open and signed in to LinkedIn. \`precept_get_extension_status\` checks installation, activity, and version (message campaigns require v1.1.17+).
- **User Confirmation**: Outreach sends real LinkedIn invitations and messages from the user's account. Only create or queue campaigns requested by the user, and confirm the recipient list and exact message/note text before saving or queuing.
- **Drafts vs. Direct Queuing**:
  - For message campaigns, \`action: "save_draft"\` is the default setup path: it saves the campaign without sending anything and returns a \`reviewUrl\` where the user can review recipients, optionally add voice notes, and launch in Precept. Clarifying any unspecified message preferences—wording (shared template, sequential messages, or per-lead copy), optional \`sendWindow\`, and \`messagePeopleWhoReplied\`—before saving or queuing ensures the campaign matches the user's intent.
  - \`action: "queue"\` starts an \`invite\` campaign directly, or starts a \`message\` campaign immediately when the user asks to launch from chat without reviewing a draft in Precept.
  - Both actions save the leads as a free Connections list in Precept. To contact a single person, pass one lead in \`leads\`.
- **Queues, Pacing & Delivery**:
  - Invite and message campaigns run in separate FIFO queues (one active campaign per type). Message campaigns send to 1 person at a time, 1–3 minutes apart, max 30/day (~N/30 days for N leads), optionally within a daily \`sendWindow\` (min 30 minutes in the user's IANA time zone).
  - In message campaigns, 1st-degree connections are messaged directly without waiting on invite limits. Non-connections always receive a plain invite via a linked invite campaign and receive their message 12 hours after accepting (expiring if unaccepted after 30 days). When only pending invites remain, status becomes \`waiting\` so the next message campaign can start.
  - People who have previously messaged the user on LinkedIn are skipped by default (\`prior_conversation\`) to avoid interrupting active conversations; pass \`messagePeopleWhoReplied: true\` only when the user wants to include them. Profiles that have moved, been removed, or are private/restricted are skipped as \`profile_unavailable\`.
  - \`get_queue\` returns extension status, \`inviteCampaigns\`, \`messageCampaigns\`, message queue \`pacing\` (\`dailyLimit\`, \`minutesBetweenMessages\`), and \`drafts\`. \`get\` returns a single campaign or draft (including live \`campaign.pacing\` with \`sentLast24Hours\` and \`nextSend\` on the active message campaign) plus paginated \`recipients\` (50 per page via \`cursor\`/\`nextCursor\`).
  - \`pause\` holds a campaign and lets the next queued one start; \`resume\` places it next in line; \`cancel\` permanently stops unsent items. \`queuePaused: true\` indicates the user paused that entire queue (resuming the top invite campaign resumes invites; message queue pause is resumed in the Precept web app's Messages tab).
`;
