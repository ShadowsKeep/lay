import { createClient } from '@supabase/supabase-js';
import { S3Client } from '@aws-sdk/client-s3';
import type { PutObjectCommandInput } from '@aws-sdk/client-s3';

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_KEY!);
const s3 = new S3Client({});

export async function listUsers() {
  return db.from('users').select('*');
}

export async function addUser(name: string) {
  return db.from('users').insert({ name });
}

export async function audit() {
  const table = 'audit_log';
  return db.from(table).insert({ at: Date.now() });
}

export function dynamicTable(t: string) {
  return db.from(t).select('*');
}

export function decoys() {
  return [Array.from('abc'), Buffer.from('x'), s3];
}

export type Upload = PutObjectCommandInput;
