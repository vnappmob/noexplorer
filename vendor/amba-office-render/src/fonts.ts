/**
 * Font faces for glyph runs. A canvas draws a run's text with `ctx.font = cssFont(font, size)`,
 * that is `[italic ]<weight> <size>px "<family>"` from the run's font record. The browser only
 * draws the engine's face when a face with exactly that family, weight and style is registered,
 * so `family` and `weight` here must equal the crate's `FontUse` for the face (what `cssFont`
 * writes), and `italic` its style. Any other face falls back to a browser font and the pen
 * inside a run drifts (see `glyphRun.ts`).
 *
 * The bytes go straight into `new FontFace(family, ArrayBuffer)`: no `data:` or `blob:` URL, so
 * a strict CSP (`font-src 'self'`) is enough.
 */

/** One face to register: the font file bytes (TTF/OTF/WOFF/WOFF2) and the CSS identity. */
export interface FontFaceData {
  /** CSS family name, as in the crate's `FontUse` (unquoted). */
  family: string;
  /** CSS `font-weight`, as in the crate's `FontUse`. */
  weight: number;
  italic: boolean;
  /**
   * The crate's `FontUse.synthetic_bold`: the layout used a regular face and emboldened it.
   * The face is then registered at weight 400, so the browser synthesises the bold that
   * `cssFont` asks for, instead of drawing the regular face as if it were bold.
   */
  syntheticBold?: boolean;
  /** As `syntheticBold`, for `FontUse.synthetic_italic`: registered upright, slanted by the browser. */
  syntheticItalic?: boolean;
  /** Snake-case spellings, as a serde-serialised `FontUse` carries them. */
  synthetic_bold?: boolean;
  synthetic_italic?: boolean;
  data: ArrayBuffer;
}

/** The weight and style a face is registered under (synthetic styles registered plain). */
export function faceDescriptor(f: FontFaceData): { weight: string; italic: boolean } {
  const bold = f.syntheticBold ?? f.synthetic_bold ?? false;
  const slant = f.syntheticItalic ?? f.synthetic_italic ?? false;
  return { weight: bold ? "400" : String(f.weight), italic: f.italic && !slant };
}

/** The part of a `FontFaceSet` (`document.fonts`) used here. */
export interface FontTarget {
  add(face: FontFace): unknown;
  delete?(face: FontFace): unknown;
  forEach(cb: (face: FontFace) => void): void;
}

export interface RegisterFontsResult {
  /** Faces added and loaded. */
  added: number;
  /** Faces already registered (same family, weight and style). */
  skipped: number;
  /** Faces whose bytes the browser refused; they are not left in the target. */
  failed: { family: string; weight: number; italic: boolean; error: unknown }[];
}

/** Family as `cssFont` writes it: double quotes, backslash and quote escaped. */
export function quoteFamily(family: string): string {
  return `"${family.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Family name with the CSS quoting browsers may keep on `FontFace.family` removed. */
function bareFamily(family: string): string {
  const m = /^\s*(["'])(.*)\1\s*$/.exec(family);
  return m ? m[2].replace(/\\(.)/g, "$1") : family.trim();
}

function weightOf(weight: string | number): string {
  const w = String(weight).trim().toLowerCase();
  return w === "normal" ? "400" : w === "bold" ? "700" : w;
}

const keyOf = (family: string, weight: string | number, italic: boolean) => `${bareFamily(family).toLowerCase()}|${weightOf(weight)}|${italic ? "italic" : "normal"}`;

/**
 * Adds each face to `target` (default `document.fonts`) and loads it. Faces already in the
 * target with the same family, weight and style are skipped, whoever added them. Resolves once
 * every new face has loaded or failed; never rejects for a bad face (see `failed`).
 */
export async function registerFonts(faces: readonly FontFaceData[], target: FontTarget = document.fonts): Promise<RegisterFontsResult> {
  // A face is in the target from `add` on, so faces still loading count as registered too.
  const known = new Set<string>();
  target.forEach((f) => known.add(keyOf(f.family, f.weight, f.style === "italic")));
  const result: RegisterFontsResult = { added: 0, skipped: 0, failed: [] };
  const loads: Promise<void>[] = [];
  for (const f of faces) {
    const d = faceDescriptor(f);
    const key = keyOf(f.family, d.weight, d.italic);
    if (known.has(key)) {
      result.skipped++;
      continue;
    }
    known.add(key);
    const fail = (error: unknown) => {
      result.failed.push({ family: f.family, weight: f.weight, italic: f.italic, error });
    };
    let face: FontFace;
    try {
      face = new FontFace(quoteFamily(f.family), f.data, { weight: d.weight, style: d.italic ? "italic" : "normal" });
    } catch (e) {
      fail(e);
      continue;
    }
    target.add(face);
    loads.push(
      face.load().then(
        () => void result.added++,
        (e: unknown) => {
          target.delete?.(face);
          fail(e);
        },
      ),
    );
  }
  await Promise.all(loads);
  return result;
}
