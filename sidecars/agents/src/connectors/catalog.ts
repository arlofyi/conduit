import type { CatalogEntry } from "@rooms/shared";

/**
 * The collection: services worth connecting, and nothing else.
 *
 * The rule for getting in is that the company behind the service runs the
 * server itself, at its own address. No community wrappers. Every address
 * here answered as an MCP server when it was added (2026-11-22), and the ones
 * marked "oauth" let an app register itself, which is what lets you sign in
 * without Rooms being known to them beforehand.
 *
 * Left out on purpose, because they only accept apps they have approved:
 * Slack, Asana, HubSpot, Box and Figma.
 */
export const CATALOG: readonly CatalogEntry[] = [
  // Engineering
  entry("sentry", "Sentry", "Engineering", "Errors and performance problems in your apps.", "https://mcp.sentry.dev/mcp"),
  {
    ...entry("github", "GitHub", "Engineering", "Repos, pull requests, issues and workflow runs.", "https://api.githubcopilot.com/mcp/"),
    auth: "token",
    token: { label: "Personal access token", createAt: "https://github.com/settings/personal-access-tokens" },
  },
  entry("gitlab", "GitLab", "Engineering", "Projects, merge requests, issues and pipelines.", "https://gitlab.com/api/v4/mcp"),
  entry("cloudflare", "Cloudflare", "Engineering", "Workers, DNS, storage and the rest of your Cloudflare account.", "https://mcp.cloudflare.com/mcp"),
  entry("vercel", "Vercel", "Engineering", "Deployments, projects, domains and build logs.", "https://mcp.vercel.com"),
  entry("netlify", "Netlify", "Engineering", "Sites, deploys and build settings.", "https://mcp.netlify.com/mcp"),
  entry("railway", "Railway", "Engineering", "Services, deployments and their logs.", "https://mcp.railway.com"),
  entry("expo", "Expo", "Engineering", "Mobile builds, updates and submissions.", "https://mcp.expo.dev/mcp"),
  entry("launchdarkly", "LaunchDarkly", "Engineering", "Feature flags and rollouts.", "https://mcp.launchdarkly.com/mcp"),
  entry("axiom", "Axiom", "Engineering", "Logs and traces, queried.", "https://mcp.axiom.co/mcp"),
  entry("honeycomb", "Honeycomb", "Engineering", "Traces and service health.", "https://mcp.honeycomb.io/mcp"),

  // Planning
  entry("linear", "Linear", "Planning", "Issues, projects and cycles.", "https://mcp.linear.app/mcp"),
  entry("notion", "Notion", "Planning", "Pages and databases in your workspace.", "https://mcp.notion.com/mcp"),
  entry("atlassian", "Atlassian", "Planning", "Jira issues and Confluence pages.", "https://mcp.atlassian.com/v1/mcp"),
  entry("clickup", "ClickUp", "Planning", "Tasks, lists and docs.", "https://mcp.clickup.com/mcp"),
  entry("monday", "monday.com", "Planning", "Boards, items and updates.", "https://mcp.monday.com/mcp"),
  entry("shortcut", "Shortcut", "Planning", "Stories, epics and iterations.", "https://mcp.shortcut.com/mcp"),
  entry("todoist", "Todoist", "Planning", "Your tasks and projects.", "https://ai.todoist.net/mcp"),
  entry("miro", "Miro", "Planning", "Boards and what is on them.", "https://mcp.miro.com/"),
  entry("canva", "Canva", "Planning", "Designs: find them, make them, export them.", "https://mcp.canva.com/mcp"),

  // Data
  entry("neon", "Neon", "Data", "Postgres projects, branches and queries.", "https://mcp.neon.tech/mcp"),
  entry("supabase", "Supabase", "Data", "Databases, auth, storage and logs.", "https://mcp.supabase.com/mcp"),
  entry("prisma", "Prisma", "Data", "Prisma Postgres databases and their schemas.", "https://mcp.prisma.io/mcp"),
  entry("upstash", "Upstash", "Data", "Redis databases and queues.", "https://mcp.upstash.com/mcp"),
  entry("airtable", "Airtable", "Data", "Bases, tables and records.", "https://mcp.airtable.com/mcp"),
  entry("posthog", "PostHog", "Data", "Product analytics, feature flags and session data.", "https://mcp.posthog.com/mcp"),
  entry("mixpanel", "Mixpanel", "Data", "Events, funnels and retention.", "https://mcp.mixpanel.com/mcp"),
  entry("amplitude", "Amplitude", "Data", "Charts, cohorts and experiments.", "https://mcp.amplitude.com/mcp"),

  // Money
  entry("stripe", "Stripe", "Money", "Customers, payments, subscriptions and invoices.", "https://mcp.stripe.com"),
  entry("paypal", "PayPal", "Money", "Orders, invoices and payouts.", "https://mcp.paypal.com/mcp"),
  entry("square", "Square", "Money", "Payments, orders and catalog.", "https://mcp.squareup.com/sse"),
  entry("mercury", "Mercury", "Money", "Bank accounts and transactions.", "https://mcp.mercury.com/mcp"),
  entry("ramp", "Ramp", "Money", "Cards, spend and reimbursements.", "https://mcp.ramp.com/mcp"),

  // Customers
  entry("intercom", "Intercom", "Customers", "Conversations and contacts.", "https://mcp.intercom.com/mcp"),
  entry("attio", "Attio", "Customers", "CRM records, lists and notes.", "https://mcp.attio.com/mcp"),
  entry("close", "Close", "Customers", "Leads, opportunities and activity.", "https://mcp.close.com/mcp"),
  entry("resend", "Resend", "Customers", "Sending email, domains and audiences.", "https://mcp.resend.com/mcp"),
  entry("customerio", "Customer.io", "Customers", "Campaigns, segments and people.", "https://mcp.customer.io/mcp"),
  entry("calendly", "Calendly", "Customers", "Event types and scheduled meetings.", "https://mcp.calendly.com"),

  // Knowledge
  { ...entry("context7", "Context7", "Knowledge", "Current documentation for libraries and frameworks.", "https://mcp.context7.com/mcp"), auth: "none" },
  { ...entry("deepwiki", "DeepWiki", "Knowledge", "Questions about any public GitHub repo.", "https://mcp.deepwiki.com/mcp"), auth: "none" },
  { ...entry("microsoft-learn", "Microsoft Learn", "Knowledge", "Microsoft's documentation, searched.", "https://learn.microsoft.com/api/mcp"), auth: "none" },
  { ...entry("aws-knowledge", "AWS Knowledge", "Knowledge", "AWS documentation and guidance.", "https://knowledge-mcp.global.api.aws"), auth: "none" },
  { ...entry("hugging-face", "Hugging Face", "Knowledge", "Models, datasets and papers.", "https://huggingface.co/mcp"), auth: "none" },
  { ...entry("exa", "Exa", "Knowledge", "Web search built for agents.", "https://mcp.exa.ai/mcp"), auth: "none" },
  entry("granola", "Granola", "Knowledge", "Your meeting notes.", "https://mcp.granola.ai/mcp"),
  entry("fireflies", "Fireflies", "Knowledge", "Meeting transcripts and summaries.", "https://mcp.fireflies.ai/mcp"),
];

/** Most of the collection signs in through the browser, so that is what an entry is unless it says otherwise. */
function entry(
  id: string,
  name: string,
  category: CatalogEntry["category"],
  summary: string,
  url: string,
): CatalogEntry {
  return { id, name, category, summary, url, auth: "oauth" };
}

export function catalogEntry(id: string): CatalogEntry | null {
  return CATALOG.find((candidate) => candidate.id === id) ?? null;
}
