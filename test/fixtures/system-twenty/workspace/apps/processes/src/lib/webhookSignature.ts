export function assertWebhookSignature(source: string, event: unknown): void {
  if (!source || !event) throw new Error('unauthorized');
}
