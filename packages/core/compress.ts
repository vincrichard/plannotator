/**
 * Portable deflate-raw + base64url compression.
 *
 * Uses only Web APIs (CompressionStream, TextEncoder, btoa) so it works
 * in browsers, Bun, and edge runtimes.  Both @plannotator/server and
 * @plannotator/ui import from here — single source of truth.
 */

export const compress = async (data: unknown): Promise<string> => {
  const json = JSON.stringify(data);
  const byteArray = new TextEncoder().encode(json);

  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  void writer.write(byteArray);
  void writer.close();

  const buffer = await new Response(stream.readable).arrayBuffer();
  const compressed = new Uint8Array(buffer);

  // Loop instead of spread to avoid RangeError on large payloads
  // (String.fromCodePoint(...arr) has a ~65K argument limit)
  let binary = "";
  for (const byte of compressed) {
    binary += String.fromCodePoint(byte);
  }
  const base64 = btoa(binary);
  return base64.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

export const decompress = async (b64: string): Promise<unknown> => {
  const base64 = b64.replaceAll("-", "+").replaceAll("_", "/");

  const binary = atob(base64);
  const byteArray = Uint8Array.from(binary, (c) => c.codePointAt(0) ?? 0);

  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  void writer.write(byteArray);
  void writer.close();

  const buffer = await new Response(stream.readable).arrayBuffer();
  const json = new TextDecoder().decode(buffer);

  return JSON.parse(json);
};
