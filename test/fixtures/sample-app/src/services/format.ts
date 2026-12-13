import type { User } from '@/models/types';

/** Formats a user's display name. Used by screens and services. */
export function formatName(user: User): string {
  return `${user.name} <${user.email}>`;
}

export default function slugify(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '-');
}
