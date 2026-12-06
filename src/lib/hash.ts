export function normalizeContentForHash(text: string): string {
  return text.trim().replace(/\r\n/g, '\n');
}

export async function computeContentHash(text: string): Promise<string> {
  const normalized = normalizeContentForHash(text);
  const bytes = new TextEncoder().encode(normalized);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
