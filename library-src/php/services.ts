/** Outside services: by composer package, by SDK namespace, and by the address a request goes to. */
import type { PhpFile, PhpClass, Project } from './project.js';
import { type Lookup, type Node, arg, arrayOf, child, field, joinPath, kids, lower, stringOf } from './php.js';

/** composer package -> the service it is for. */
const PACKAGES: Array<[RegExp, string]> = [
  [/^(laravel\/cashier|stripe\/stripe-php)$/, 'stripe'],
  [/^resend\/resend-(php|laravel)$/, 'resend'],
  [/^(sentry\/sentry(-laravel)?)$/, 'sentry'],
  [/^(aws\/aws-sdk-php(-laravel)?|league\/flysystem-aws-s3-v3)$/, 'aws'],
  [/^(symfony\/postmark-mailer|wildbit\/postmark-php)$/, 'postmark'],
  [/^(symfony\/mailgun-mailer|mailgun\/mailgun-php)$/, 'mailgun'],
  [/^(sendgrid\/sendgrid|s-ichikawa\/laravel-sendgrid-driver)$/, 'sendgrid'],
  [/^twilio\/sdk$/, 'twilio'],
  [/^openai-php\/(client|laravel)$/, 'openai'],
  [/^anthropic-ai\/sdk$/, 'anthropic'],
  [/^pusher\/pusher-php-server$/, 'pusher'],
  [/^algolia\/algoliasearch-client-php$/, 'algolia'],
  [/^google\/(apiclient|cloud-.+)$/, 'google-apis'],
  [/^kreait\/(laravel-)?firebase(-php)?$/, 'firebase'],
  [/^(yabacon\/paystack-php|unicodeveloper\/laravel-paystack)$/, 'paystack'],
  [/^(paypal\/.+|srmklive\/paypal)$/, 'paypal'],
  [/^(payfast\/.+)$/, 'payfast'],
  [/^(ctwillie\/expo-server-sdk-php|alymosul\/exponent-server-sdk-php|yieldstudio\/laravel-expo-notifier|symfony\/expo-notifier|laravel-notification-channels\/expo)$/, 'expo-push'],
  [/^(jolicode\/slack-php-api|laravel\/slack-notification-channel)$/, 'slack'],
];

/** Namespace prefix of an SDK -> its service. */
const NAMESPACES: Array<[string, string]> = [
  ['Stripe\\', 'stripe'],
  ['Laravel\\Cashier\\', 'stripe'],
  ['Resend\\', 'resend'],
  ['Resend', 'resend'],
  ['Twilio\\', 'twilio'],
  ['OpenAI\\', 'openai'],
  ['OpenAI', 'openai'],
  ['Anthropic\\', 'anthropic'],
  ['Aws\\', 'aws'],
  ['Pusher\\', 'pusher'],
  ['Sentry\\', 'sentry'],
  ['Postmark\\', 'postmark'],
  ['Mailgun\\', 'mailgun'],
  ['SendGrid', 'sendgrid'],
  ['Kreait\\', 'firebase'],
  ['Yabacon\\Paystack', 'paystack'],
];

const MAILERS = new Set(['resend', 'postmark', 'mailgun', 'sendgrid']);

export const packageServices = (require: ReadonlySet<string>): Array<{ package: string; service: string }> =>
  [...require]
    .sort()
    .flatMap((name) => PACKAGES.filter(([pattern]) => pattern.test(name)).map(([, service]) => ({ package: name, service })));

export const namespaceService = (fqcn: string): string | undefined => NAMESPACES.find(([prefix]) => (prefix.endsWith('\\') ? fqcn.startsWith(prefix) : fqcn === prefix))?.[1];

/** The one service mail goes through, when the app's packages name exactly one. */
export function mailService(require: ReadonlySet<string>): string | undefined {
  const found = new Set(packageServices(require).map((p) => p.service).filter((s) => MAILERS.has(s)));
  return found.size === 1 ? [...found][0] : undefined;
}

/** The host of a public address; nothing for local ones, relative ones and unknown ones. */
export function hostOf(url: string | undefined): string | undefined {
  const host = /^https?:\/\/([^/?#:@\s]+)/i.exec(url ?? '')?.[1]?.toLowerCase();
  if (!host || host.includes('*') || !host.includes('.') || /^(127\.|0\.0\.0\.0)|\.(test|local|localhost|example)$|(^|\.)example\.(com|org|net)$/.test(host)) return undefined;
  return host;
}

/** config('a.b.c') and env('X', 'default') in one app, as far as the files say. */
export class Settings {
  constructor(private readonly project: Project) {}

  /** The value node behind a config key, with the file it is written in. */
  private entry(key: string, app: PhpFile['app']): { value: Node; file: PhpFile } | undefined {
    const [name, ...path] = key.split('.');
    const rel = joinPath(app?.dir ?? '', `config/${name}.php`);
    const file = this.project.file(rel);
    if (!file) return undefined;
    const returned = child(file.root, 'return_statement');
    let value = returned && kids(returned)[0];
    for (const part of path) {
      value = arrayOf(value).find((e) => stringOf(e.key) === part)?.value;
    }
    return value ? { value, file } : undefined;
  }

  /** Text of an expression in `file`, following env() defaults, config() and class constants. */
  text(node: Node | undefined, file: PhpFile, self?: PhpClass, extra: Lookup = {}, depth = 0): string | undefined {
    const lookup: Lookup = {
      constant: (scope, name) => this.project.constant(scope, name, file, self),
      variable: extra.variable,
      call: (call) => {
        const name = lower(field(call, 'function')?.text.replace(/^\\/, '') ?? '');
        if (name === 'env') return this.text(arg(call, 1), file, self, extra, depth + 1);
        if (name === 'rtrim' || name === 'trim') return this.text(arg(call, 0), file, self, extra, depth + 1)?.replace(/\/+$/, '');
        if (name === 'config' && depth < 4) {
          const key = stringOf(arg(call, 0));
          const found = key ? this.entry(key, file.app) : undefined;
          return (found && this.text(found.value, found.file, undefined, {}, depth + 1)) ?? this.text(arg(call, 1), file, self, extra, depth + 1);
        }
        return undefined;
      },
    };
    return stringOf(node, lookup, true);
  }

  /** The service a config key is about, "services.stripe.url" -> "stripe". */
  serviceKey(node: Node | undefined): string | undefined {
    const call = node?.type === 'function_call_expression' ? node : node?.descendantsOfType('function_call_expression')[0];
    if (!call || field(call, 'function')?.text !== 'config') return undefined;
    return /^services\.([a-z0-9_-]+)\./i.exec(stringOf(arg(call, 0)) ?? '')?.[1];
  }
}
