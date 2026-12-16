/*
 * Copy of the AMBA app file `src/components/spreadsheet/canvas/generalFit.ts` at commit 71782aa38.
 * Until the app adopts this package, a fix goes to both files. Changes here: none.
 */
/**
 * Excel's `General` number text shortened to a cell (X2P-F12), the twin of the crate's
 * `numfmt::decimal::general_fit`: the 11-character form when it fits, else fewer decimals
 * (never rounded to zero), else scientific notation with fewer digits, else `null` (the cell
 * shows `#`s). Numbers are taken at 15 significant digits, as Excel does.
 */

/** `0.d1 d2 d3 … × 10^point`, trailing zeros removed; no digits for zero. */
interface Dec {
  digits: number[];
  point: number;
}

function dec(x: number): Dec {
  const a = Math.abs(x);
  if (a === 0 || !Number.isFinite(a)) return { digits: [], point: 0 };
  const [m, e] = a.toExponential(14).split("e");
  return trim({ digits: [...m.replace(".", "")].map(Number), point: Number(e) + 1 });
}

function trim(d: Dec): Dec {
  const digits = d.digits.slice();
  while (digits.length && digits[digits.length - 1] === 0) digits.pop();
  return { digits, point: digits.length ? d.point : 0 };
}

/** Keeps the first `keep` digits, rounding half up. */
function roundAt(d: Dec, keep: number): Dec {
  if (keep >= d.digits.length) return d;
  if (keep < 0) return { digits: [], point: 0 };
  const digits = d.digits.slice(0, keep);
  let point = d.point;
  if (d.digits[keep] >= 5) {
    let i = digits.length - 1;
    while (i >= 0 && digits[i] === 9) digits[i--] = 0;
    if (i < 0) {
      digits.unshift(1);
      point++;
    } else digits[i]++;
  }
  return trim({ digits, point });
}

const roundFrac = (d: Dec, n: number) => roundAt(d, d.point + n);

function plain(d: Dec, decimal: string): string {
  const at = (i: number) => (i >= 0 && i < d.digits.length ? d.digits[i] : 0);
  let int = "";
  for (let i = 0; i < d.point; i++) int += at(i);
  let frac = "";
  for (let i = Math.max(0, d.point); i < d.digits.length; i++) frac += at(i);
  // Leading zeros of a number below 0.1 (point < 0).
  if (d.point < 0) frac = "0".repeat(-d.point) + frac;
  return (int || "0") + (frac ? decimal + frac : "");
}

function scientific(d: Dec, sig: number, decimal: string): string {
  const r = roundAt(d, sig);
  const e = r.point - 1;
  const mant = String(r.digits[0] ?? 0) + (r.digits.length > 1 ? decimal + r.digits.slice(1).join("") : "");
  return `${mant}E${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
}

/** `x` in `General`: at most 11 characters besides the sign, scientific beyond that. */
export function general(x: number, decimal = "."): string {
  if (!Number.isFinite(x)) return "#NUM!";
  const d = dec(x);
  if (!d.digits.length) return "0";
  const sign = x < 0 ? "-" : "";
  const e = d.point - 1;
  let body: string | null = null;
  if (e >= -4 && e <= -1) body = plain(roundFrac(d, 9), decimal);
  else if (e >= 0 && e <= 9) body = plain(roundAt(d, 10), decimal);
  else if (e === 10) {
    const r = roundFrac(d, 0);
    body = r.point <= 11 ? plain(r, decimal) : null;
  } else if (e >= -9 && e <= -5) {
    const s = plain(roundFrac(d, 12), decimal);
    body = s.length <= 11 ? s : null;
  }
  return sign + (body ?? scientific(d, 6, decimal));
}

/** `x` in `General` shortened until `fits` accepts it; `null` when nothing fits. */
export function generalFit(x: number, decimal: string, fits: (text: string) => boolean): string | null {
  const full = general(x, decimal);
  if (fits(full) || !Number.isFinite(x)) return full;
  const sign = x < 0 ? "-" : "";
  const d = dec(x);
  if (!full.includes("E")) {
    const shown = full.includes(decimal) ? full.length - full.indexOf(decimal) - 1 : 0;
    for (let n = shown - 1; n >= 0; n--) {
      const r = roundFrac(d, n);
      if (!r.digits.length) break;
      const s = sign + plain(r, decimal);
      if (fits(s)) return s;
    }
  }
  for (let sig = 5; sig >= 1; sig--) {
    const s = sign + scientific(d, sig, decimal);
    if (fits(s)) return s;
  }
  return null;
}

/** The decimal separator of a `General` display text (`,` in locales that use it). */
export function decimalOf(text: string): string {
  return text.includes(",") && !text.includes(".") ? "," : ".";
}
