/**
 * Which third-party service calls a public route? Only three signals count: a vendor name next to a
 * webhook-like word in the path, a vendor signature header the route forwards, or an authorization
 * helper that is called with the vendor's name.
 */
import type ts from 'typescript';
import type { Evidence, PackContext } from '../../types.js';

/** slug -> display name (the http pack's own name wins when it knows the service). */
export const SERVICES: ReadonlyMap<string, string> = new Map([
  ['activecampaign', 'ActiveCampaign'],
  ['aircall', 'Aircall'],
  ['calendly', 'Calendly'],
  ['circle', 'Circle'],
  ['clerk', 'Clerk'],
  ['dialpad', 'Dialpad'],
  ['docusign', 'DocuSign'],
  ['github', 'GitHub'],
  ['gravity-forms', 'Gravity Forms'],
  ['hubspot', 'HubSpot'],
  ['intercom', 'Intercom'],
  ['jira', 'Jira'],
  ['linear', 'Linear'],
  ['mailchimp', 'Mailchimp'],
  ['mailgun', 'Mailgun'],
  ['paddle', 'Paddle'],
  ['paypal', 'PayPal'],
  ['postmark', 'Postmark'],
  ['quickbooks', 'QuickBooks'],
  ['resend', 'Resend'],
  ['sendgrid', 'SendGrid'],
  ['sentry', 'Sentry'],
  ['shippo', 'Shippo'],
  ['shopify', 'Shopify'],
  ['simplesat', 'Simplesat'],
  ['slack', 'Slack'],
  ['stripe', 'Stripe'],
  ['twilio', 'Twilio'],
  ['typeform', 'Typeform'],
  ['woocommerce', 'WooCommerce'],
  ['xero', 'Xero'],
  ['zendesk', 'Zendesk'],
  ['zoom', 'Zoom'],
]);

export const SIGNATURE_HEADERS: ReadonlyMap<string, string> = new Map([
  ['linear-signature', 'linear'],
  ['paddle-signature', 'paddle'],
  ['sentry-hook-resource', 'sentry'],
  ['sentry-hook-signature', 'sentry'],
  ['stripe-signature', 'stripe'],
  ['x-github-event', 'github'],
  ['x-shopify-hmac-sha256', 'shopify'],
  ['x-shopify-topic', 'shopify'],
  ['x-slack-signature', 'slack'],
  ['x-twilio-signature', 'twilio'],
  ['x-wc-webhook-signature', 'woocommerce'],
  ['x-wc-webhook-topic', 'woocommerce'],
  ['x-zm-signature', 'zoom'],
]);

const INBOUND = new Set(['webhook', 'webhooks', 'hook', 'hooks', 'intake', 'callback', 'ingress', 'inbound']);

/** Services a path names, when the path also says it receives something. */
export function servicesInPath(path: string): string[] {
  const words = path.toLowerCase().split(/[/\-_.]+/).filter(Boolean);
  if (!words.some((w) => INBOUND.has(w))) return [];
  const pairs = words.slice(1).map((w, i) => words[i] + w);
  return Array.from(SERVICES.keys()).filter((slug) => {
    const flat = slug.replace(/-/g, '');
    return words.includes(flat) || pairs.includes(flat);
  });
}

/** Calls like `assertWebhookSignature('shippo', event)` or `verifySignature('stripe', body)`. */
export function authorizedServices(ctx: PackContext, rel: string): Array<{ slug: string; site: Evidence }> {
  const sf = ctx.ast(rel);
  if (!sf) return [];
  const t = ctx.ts;
  const out: Array<{ slug: string; site: Evidence }> = [];
  ctx.walk(sf, (node: ts.Node) => {
    if (!t.isCallExpression(node)) return;
    const callee = ctx.calleeText(node).split('.').pop() ?? '';
    if (!/authori[sz]|authenticat|verify|signature|secret/i.test(callee)) return;
    for (const arg of node.arguments) {
      if (t.isStringLiteralLike(arg) && SERVICES.has(arg.text.toLowerCase())) out.push({ slug: arg.text.toLowerCase(), site: ctx.evidenceAt(sf, node) });
    }
  });
  return out;
}
