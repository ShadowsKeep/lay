/**
 * Known third-party services and the node-id convention every pack uses for them:
 *
 *   serviceIdFor(x) -> "http:external:<slug>"  when x is a known service (slug, host or package)
 *                   -> "http:external:<x>"     otherwise (x = the lower-cased host)
 *
 * So `import Stripe from 'stripe'`, `fetch('https://api.stripe.com/...')` and another pack saying
 * "stripe" all land on the one "Stripe" node. Emit serviceNode(x) to attach to it.
 */

export interface Service {
  slug: string;
  name: string;
  /** Exact hosts, or "*.example.com" for any subdomain. */
  hosts?: readonly string[];
  /** Exact package names, "scope/*" or "prefix*". */
  packages?: readonly string[];
  /** The API host an SDK talks to, when there is exactly one. */
  apiHost?: string;
}

export const SERVICES: readonly Service[] = [
  { slug: 'activecampaign', name: 'ActiveCampaign', hosts: ['*.api-us1.com', '*.activehosted.com'] },
  { slug: 'anthropic', name: 'Anthropic', hosts: ['api.anthropic.com'], packages: ['@anthropic-ai/sdk'], apiHost: 'api.anthropic.com' },
  { slug: 'circle', name: 'Circle', hosts: ['app.circle.so', '*.circle.so'] },
  { slug: 'cloudflare', name: 'Cloudflare', hosts: ['api.cloudflare.com'], packages: ['cloudflare'], apiHost: 'api.cloudflare.com' },
  { slug: 'discord', name: 'Discord', hosts: ['discord.com', 'discordapp.com'], packages: ['discord.js'], apiHost: 'discord.com' },
  { slug: 'docusign', name: 'DocuSign', hosts: ['*.docusign.net', '*.docusign.com'], packages: ['docusign-esign'] },
  { slug: 'expo-push', name: 'Expo Push', hosts: ['exp.host'], packages: ['expo-server-sdk'], apiHost: 'exp.host' },
  { slug: 'fedex', name: 'FedEx', hosts: ['apis.fedex.com', 'apis-sandbox.fedex.com'] },
  { slug: 'firebase', name: 'Firebase', hosts: ['*.firebaseio.com', '*.firebaseapp.com'], packages: ['firebase', 'firebase/*', 'firebase-admin', 'firebase-admin/*'] },
  { slug: 'github', name: 'GitHub', hosts: ['api.github.com', 'github.com', '*.githubusercontent.com'], packages: ['@octokit/*', 'octokit'], apiHost: 'api.github.com' },
  { slug: 'google-apis', name: 'Google APIs', hosts: ['*.googleapis.com', 'accounts.google.com'], packages: ['googleapis', '@googleapis/*', 'google-auth-library'] },
  { slug: 'hubspot', name: 'HubSpot', hosts: ['api.hubapi.com'], packages: ['@hubspot/api-client'], apiHost: 'api.hubapi.com' },
  { slug: 'intercom', name: 'Intercom', hosts: ['api.intercom.io', '*.intercom.io', '*.intercom.com'], packages: ['intercom-client', '@intercom/*'], apiHost: 'api.intercom.io' },
  { slug: 'linear', name: 'Linear', hosts: ['api.linear.app'], packages: ['@linear/sdk'], apiHost: 'api.linear.app' },
  { slug: 'mailchimp', name: 'Mailchimp', hosts: ['*.mailchimp.com', 'mandrillapp.com'], packages: ['mailchimp*', '@mailchimp/*'] },
  { slug: 'mailgun', name: 'Mailgun', hosts: ['api.mailgun.net', 'api.eu.mailgun.net'], packages: ['mailgun.js', 'mailgun-js'], apiHost: 'api.mailgun.net' },
  { slug: 'notion', name: 'Notion', hosts: ['api.notion.com'], packages: ['@notionhq/client'], apiHost: 'api.notion.com' },
  { slug: 'openai', name: 'OpenAI', hosts: ['api.openai.com'], packages: ['openai'], apiHost: 'api.openai.com' },
  { slug: 'posthog', name: 'PostHog', hosts: ['*.posthog.com'], packages: ['posthog-js', 'posthog-node', 'posthog-react-native'] },
  { slug: 'postmark', name: 'Postmark', hosts: ['api.postmarkapp.com'], packages: ['postmark'], apiHost: 'api.postmarkapp.com' },
  { slug: 'resend', name: 'Resend', hosts: ['api.resend.com'], packages: ['resend'], apiHost: 'api.resend.com' },
  { slug: 'segment', name: 'Segment', hosts: ['api.segment.io', '*.segment.com'], packages: ['@segment/analytics-node', 'analytics-node'], apiHost: 'api.segment.io' },
  { slug: 'sendgrid', name: 'SendGrid', hosts: ['api.sendgrid.com', '*.sendgrid.com'], packages: ['@sendgrid/mail', '@sendgrid/client'], apiHost: 'api.sendgrid.com' },
  {
    slug: 'sentry',
    name: 'Sentry',
    hosts: ['sentry.io', '*.sentry.io'],
    packages: ['@sentry/browser', '@sentry/node', '@sentry/react', '@sentry/react-native', '@sentry/nextjs', '@sentry/astro', '@sentry/vue', '@sentry/svelte', '@sentry/sveltekit', '@sentry/remix', '@sentry/nestjs', '@sentry/serverless', '@sentry/aws-serverless', '@sentry/cloudflare', '@sentry/electron', '@sentry/bun', '@sentry/deno', 'sentry-expo'],
  },
  {
    slug: 'shopify',
    name: 'Shopify',
    hosts: ['api.shopify.com', '*.shopify.com', '*.myshopify.com'],
    // not "@shopify/*": flash-list, polaris and skia are UI libraries, not the Shopify API
    packages: ['shopify-api-node', 'shopify-buy', '@shopify/shopify-api', '@shopify/admin-api-client', '@shopify/storefront-api-client', '@shopify/graphql-client', '@shopify/shopify-app-remix', '@shopify/shopify-app-express', '@shopify/hydrogen'],
  },
  { slug: 'shippo', name: 'Shippo', hosts: ['api.goshippo.com'], packages: ['shippo'], apiHost: 'api.goshippo.com' },
  { slug: 'simplesat', name: 'Simplesat', hosts: ['api.simplesat.io', '*.simplesat.io'], apiHost: 'api.simplesat.io' },
  { slug: 'slack', name: 'Slack', hosts: ['hooks.slack.com', 'slack.com', '*.slack.com'], packages: ['@slack/web-api', '@slack/bolt', '@slack/webhook'], apiHost: 'slack.com' },
  { slug: 'stripe', name: 'Stripe', hosts: ['api.stripe.com', '*.stripe.com'], packages: ['stripe', '@stripe/stripe-js', '@stripe/react-stripe-js', '@stripe/stripe-react-native'], apiHost: 'api.stripe.com' },
  { slug: 'supabase', name: 'Supabase', hosts: ['*.supabase.co', '*.supabase.in'], packages: ['@supabase/supabase-js', '@supabase/ssr'] },
  { slug: 'telegram', name: 'Telegram', hosts: ['api.telegram.org'], apiHost: 'api.telegram.org' },
  { slug: 'twilio', name: 'Twilio', hosts: ['api.twilio.com', '*.twilio.com'], packages: ['twilio'], apiHost: 'api.twilio.com' },
  { slug: 'ups', name: 'UPS', hosts: ['onlinetools.ups.com', 'wwwcie.ups.com', '*.ups.com'], apiHost: 'onlinetools.ups.com' },
  { slug: 'zoom', name: 'Zoom', hosts: ['api.zoom.us', '*.zoom.us', 'zoom.us'], apiHost: 'api.zoom.us' },
];

/** "@aws-sdk/client-s3" and S3 hosts -> AWS S3; other AWS clients and hosts likewise. */
function awsService(x: string): Service | undefined {
  const client = /^@aws-sdk\/client-([a-z0-9-]+)$/.exec(x)?.[1];
  const s3Host = /(^|\.)s3([.-][a-z0-9-]+)?\.amazonaws\.com$/.test(x);
  const slug = client ? `aws-${client}` : s3Host ? 'aws-s3' : x === 'aws' || x.endsWith('.amazonaws.com') ? 'aws' : /^aws-[a-z0-9-]+$/.test(x) ? x : undefined;
  if (!slug) return undefined;
  const part = slug.slice('aws-'.length);
  const name = slug === 'aws' ? 'AWS' : `AWS ${part.length <= 4 ? part.toUpperCase() : part.replace(/(^|-)([a-z])/g, (_, a, b) => (a ? ' ' : '') + b.toUpperCase())}`;
  return { slug, name };
}

const matches = (pattern: string, value: string): boolean => {
  if (pattern.startsWith('*.')) return value.endsWith(pattern.slice(1)) && value.length > pattern.length - 1;
  if (pattern.endsWith('*')) return value.startsWith(pattern.slice(0, -1));
  return pattern === value;
};

/** The known service behind a slug, host or package name. */
export function serviceFor(hostOrPackage: string): Service | undefined {
  const x = hostOrPackage.toLowerCase();
  const aws = awsService(x);
  if (aws) return aws;
  const exact = SERVICES.find((s) => s.slug === x || s.hosts?.includes(x) || s.packages?.includes(x));
  if (exact) return exact;
  return SERVICES.find((s) => s.hosts?.some((h) => h.startsWith('*.') && matches(h, x)) || s.packages?.some((p) => p.endsWith('*') && matches(p, x)));
}

export function serviceIdFor(hostOrPackage: string): string {
  return `http:external:${serviceFor(hostOrPackage)?.slug ?? hostOrPackage.toLowerCase()}`;
}

/** Node input for emit.node(): merges with what the http pack emits for the same service. */
export function serviceNode(hostOrPackage: string): { id: string; kind: 'external'; name: string; attrs?: { host: string } } {
  const x = hostOrPackage.toLowerCase();
  const service = serviceFor(x);
  const host = x.includes('.') && !x.startsWith('@') && !service?.packages?.includes(x) ? x : service?.apiHost;
  return { id: serviceIdFor(x), kind: 'external', name: service?.name ?? x, ...(host ? { attrs: { host } } : {}) };
}
