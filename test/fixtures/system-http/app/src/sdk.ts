import * as Sentry from '@sentry/node';
import type OpenAI from 'openai';
import { Resend } from 'resend';
import Stripe from 'stripe';

export const stripe = new Stripe(process.env.STRIPE_KEY!);

export function mailer() {
  return new Resend(process.env.RESEND_KEY);
}

export type Client = OpenAI;

export const report = (error: unknown) => Sentry.captureException(error);
