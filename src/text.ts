/** Text files as the scan reads them: by the mark at their start, else as UTF-8. Windows PowerShell and Notepad write such marks. */
import { readFileSync } from 'node:fs';

export function textOf(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le', 2);
  // swapped in a copy, and by whole pairs only
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, bytes.length & ~1)).swap16().toString('utf16le');
  return bytes.toString('utf8', bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0);
}

export const readJsonFile = (file: string): unknown => JSON.parse(textOf(readFileSync(file)));
