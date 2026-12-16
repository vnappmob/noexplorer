/**
 * One round trip per page: a host can send a page's fonts and its AMBD bytes in one IPC
 * response, framed as
 *
 * ```text
 * u32 little-endian  n = byte length of the JSON
 * n bytes            UTF-8 JSON (the page's `FontUse` list, or any object the host chooses)
 * rest               the AMBD display list
 * ```
 *
 * `splitFramedPage` reads that frame. The AMBD part is copied into its own `ArrayBuffer`, as
 * `PageViewer`'s `fetchPage` returns it.
 */
export class FramedPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FramedPageError";
  }
}

export interface FramedPage<T> {
  /** The parsed JSON part. */
  meta: T;
  /** The AMBD bytes after it, for `fetchPage` or `decodeDisplayList`. */
  ambd: ArrayBuffer;
}

/** Splits a framed page (see the module comment). Throws `FramedPageError` when it is cut short or the JSON is not valid. */
export function splitFramedPage<T = unknown>(buf: ArrayBuffer | Uint8Array): FramedPage<T> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < 4) throw new FramedPageError("framed page shorter than its 4-byte header");
  const n = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  if (4 + n > bytes.byteLength) throw new FramedPageError(`framed page JSON of ${n} bytes past the end (${bytes.byteLength})`);
  let meta: T;
  try {
    meta = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(4, 4 + n))) as T;
  } catch (e) {
    throw new FramedPageError(`framed page JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { meta, ambd: bytes.slice(4 + n).buffer };
}
