// A number as Excel shows it, from the cell's number format. Pure.
//
// Covers what real files use: digits and grouping, decimals, percent, exponents, scaling
// commas, quoted text, colours, dates, times and elapsed time, and the four sections
// (positive;negative;zero;text). Fractions and conditions other than those read as General.

/** The formats a workbook may use by number without writing them out. 14 and 22 are the
 *  reader's own short date. */
const BUILT_IN: Record<number, string> = {
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: "$#,##0;($#,##0)",
  6: "$#,##0;[Red]($#,##0)",
  7: "$#,##0.00;($#,##0.00)",
  8: "$#,##0.00;[Red]($#,##0.00)",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  37: "#,##0;(#,##0)",
  38: "#,##0;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "0.0E+0",
  49: "@",
};

export const builtInFormat = (id: number): string => BUILT_IN[id] ?? "General";

export interface Shown {
  text: string;
  /** A colour the format itself asks for, such as [Red]. */
  color?: string;
}

const COLORS: Record<string, string> = {
  red: "#e0433a", blue: "#2f7de1", green: "#2f9e5b", yellow: "#c79a00", cyan: "#1f9aa8", magenta: "#c0399f", black: "", white: "",
};

type Token = { kind: "lit"; text: string } | { kind: "code"; text: string };

/** Literals and codes apart, so a letter in quotes is never read as a date. */
function tokens(section: string): Token[] {
  const out: Token[] = [];
  const lit = (text: string) => {
    const last = out[out.length - 1];
    if (last?.kind === "lit") last.text += text;
    else out.push({ kind: "lit", text });
  };
  for (let i = 0; i < section.length; i++) {
    const ch = section[i];
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      lit(section.slice(i + 1, end < 0 ? undefined : end));
      if (end < 0) break;
      i = end;
    } else if (ch === "\\") lit(section[++i] ?? "");
    else if (ch === "_") {
      // As wide as the next character: a space is near enough.
      i++;
      lit(" ");
    } else if (ch === "*") i++;
    else if (ch === "[") {
      const end = section.indexOf("]", i);
      const inside = section.slice(i + 1, end < 0 ? undefined : end);
      // [$€-407] carries a currency sign; [h] is elapsed time.
      if (inside.startsWith("$")) lit(inside.slice(1).split("-")[0]);
      else if (/^(h+|m+|s+)$/i.test(inside)) out.push({ kind: "code", text: `[${inside.toLowerCase()}]` });
      if (end < 0) break;
      i = end;
    } else {
      const m = /^(am\/pm|a\/p|general|e[+-]0+|y+|m+|d+|h+|s+(?:\.0+)?|[#0?.,]+|%|@)/i.exec(section.slice(i));
      if (m) {
        out.push({ kind: "code", text: m[0] });
        i += m[0].length - 1;
      } else lit(ch);
    }
  }
  return out;
}

const isDate = (t: Token[]) => t.some((x) => x.kind === "code" && /^(\[?[ymdhs]|am\/pm|a\/p)/i.test(x.text));

/** The sections of a format, split outside quotes. */
function sections(format: string): string[] {
  return format.match(/(?:"[^"]*"|\\.|[^;"\\])+|(?<=;)(?=;|$)|^(?=;)/g) ?? [""];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_MS = 86_400_000;

/** An Excel day number as a time in UTC. */
export function serialDate(serial: number, from1904 = false): Date {
  // Excel's 1900 calendar has a 29 February that never was, so days before it are one off.
  const days = from1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  return new Date(Math.round((days - 25_569) * DAY_MS));
}

function showDate(t: Token[], serial: number, from1904: boolean): string {
  const fraction = Math.max(0, ...t.map((x) => (x.kind === "code" ? (/^s+\.(0+)$/i.exec(x.text)?.[1].length ?? 0) : 0)));
  // Rounded to what is shown, so 59.9996 s does not read as 60.
  const unit = 1000 / 10 ** Math.min(3, fraction);
  const d = new Date(Math.round(serialDate(serial, from1904).getTime() / unit) * unit);
  const half = t.some((x) => x.kind === "code" && /^(am\/pm|a\/p)$/i.test(x.text));
  const two = (n: number, code: string) => (code.length > 1 ? String(n).padStart(2, "0") : String(n));
  const codes = t.map((x) => (x.kind === "code" ? x.text.toLowerCase() : ""));
  const near = (i: number, step: number) => {
    for (let k = i + step; k >= 0 && k < codes.length; k += step) if (/^\[?[ymdhs]/.test(codes[k])) return codes[k];
    return "";
  };
  return t
    .map((x, i) => {
      if (x.kind === "lit") return x.text;
      const code = codes[i];
      const total = Math.round((serial * DAY_MS) / unit) * unit;
      if (code.startsWith("[h")) return two(Math.floor(total / 3_600_000), code.slice(1, -1));
      if (code.startsWith("[m")) return two(Math.floor(total / 60_000), code.slice(1, -1));
      if (code.startsWith("[s")) return two(Math.floor(total / 1000), code.slice(1, -1));
      if (code === "am/pm") return d.getUTCHours() < 12 ? "AM" : "PM";
      if (code === "a/p") return d.getUTCHours() < 12 ? "A" : "P";
      if (code[0] === "y") return code.length > 2 ? String(d.getUTCFullYear()) : String(d.getUTCFullYear() % 100).padStart(2, "0");
      if (code[0] === "d") {
        const day = DAYS[d.getUTCDay()];
        return code.length > 3 ? day : code.length === 3 ? day.slice(0, 3) : two(d.getUTCDate(), code);
      }
      if (code[0] === "h") return two(half ? d.getUTCHours() % 12 || 12 : d.getUTCHours(), code);
      if (code[0] === "s") {
        const [whole, part] = code.split(".");
        const s = two(d.getUTCSeconds(), whole);
        return part ? `${s}.${String(d.getUTCMilliseconds()).padStart(3, "0").slice(0, part.length)}` : s;
      }
      if (code[0] === "m") {
        // Minutes after an hour or before seconds, else a month.
        if (/^\[?h/.test(near(i, -1)) || /^s/.test(near(i, 1))) return two(d.getUTCMinutes(), code);
        const month = MONTHS[d.getUTCMonth()];
        if (code.length === 5) return month[0];
        return code.length > 3 ? month : code.length === 3 ? month.slice(0, 3) : two(d.getUTCMonth() + 1, code);
      }
      return x.text;
    })
    .join("");
}

/** What Excel shows with no format: up to eleven characters. */
export function general(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const size = Math.abs(n);
  if (size !== 0 && (size >= 1e11 || size < 1e-9)) {
    const [m, e] = n.toExponential(5).split("e");
    return `${Number(m)}E${e[0]}${e.slice(1).padStart(2, "0")}`;
  }
  return String(Number(n.toPrecision(10)));
}

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function showNumber(t: Token[], value: number): string {
  const pattern = t.filter((x) => x.kind === "code" && /^[#0?.,]+$/.test(x.text)).map((x) => x.text).join("");
  const percents = t.filter((x) => x.kind === "code" && x.text === "%").length;
  let n = value * 100 ** percents;
  const exponent = t.find((x) => x.kind === "code" && /^e[+-]/i.test(x.text))?.text;
  const [whole, part = ""] = pattern.split(".") as [string, string?];
  const scale = /,+$/.exec(part || whole)?.[0].length ?? 0;
  n /= 1000 ** scale;
  const places = part.replace(/,/g, "").length;
  const least = part.replace(/[,#?]+$/, "").length;
  let tail = "";
  if (exponent) {
    const [m, e] = n.toExponential(places).split("e");
    n = Number(m);
    const power = Number(e);
    const sign = power < 0 ? "-" : exponent[1] === "+" ? "+" : "";
    tail = `E${sign}${String(Math.abs(power)).padStart(exponent.length - 2, "0")}`;
  }
  // toFixed keeps binary rounding (1.005 becomes 1.00); Excel rounds the decimal it shows.
  const fixed = Number(`${Math.round(Number(`${n.toPrecision(15)}e${places}`))}e-${places}`);
  let [int, dec = ""] = (Number.isFinite(fixed) ? fixed : n).toFixed(places).split(".");
  while (dec.length > least && dec.endsWith("0")) dec = dec.slice(0, -1);
  const wanted = whole.replace(/[^0]/g, "").length;
  int = wanted === 0 && int === "0" ? "" : int.padStart(wanted, "0");
  if (/[#0?],[#0?]/.test(whole)) int = group(int);
  const shown = `${int}${dec || (part && /[0]/.test(part)) ? `.${dec}` : ""}${tail}`;
  let done = false;
  return t
    .map((x) => {
      if (x.kind === "lit") return x.text;
      if (x.text === "%") return "%";
      if (/^general$/i.test(x.text)) return general(value);
      if (/^e[+-]/i.test(x.text)) return "";
      if (!/^[#0?.,]+$/.test(x.text)) return x.text;
      // Digits split by a literal, as in a phone number, are not laid out one by one.
      if (done) return "";
      done = true;
      return shown;
    })
    .join("");
}

/** A number in a format. */
export function formatNumber(value: number, format: string, from1904 = false): Shown {
  if (!format || /^general$/i.test(format)) return { text: general(value) };
  const parts = sections(format);
  // One section serves every number; a second takes the negatives, without their sign.
  const pick = value < 0 && parts.length > 1 ? 1 : value === 0 && parts.length > 2 ? 2 : 0;
  const section = parts[pick] ?? "";
  const color = COLORS[/\[(red|blue|green|yellow|cyan|magenta|black|white)\]/i.exec(section)?.[1].toLowerCase() ?? ""] || undefined;
  const t = tokens(section);
  if (/\[[<>=]/.test(format) || t.some((x) => x.kind === "lit" && x.text.includes("/") && /[?#]/.test(section) && !isDate(t))) {
    return { text: general(value) };
  }
  if (isDate(t)) {
    // Excel has no dates before its first day.
    return { text: value < 0 ? "########" : showDate(t, value, from1904), color };
  }
  const size = pick === 1 ? -value : value;
  const text = size < 0 ? `-${showNumber(t, -size)}` : showNumber(t, size);
  // Rounded away to nothing: "-0" is not a number anyone wants to see.
  return { text: size < 0 && !/[1-9]/.test(text) ? showNumber(t, 0) : text, color };
}

/** Text in a format: only a fourth section, or one that is just "@", changes it. */
export function formatText(value: string, format: string): string {
  const parts = sections(format);
  const own = parts.length > 3 ? parts[3] : parts.length === 1 && format.includes("@") ? parts[0] : null;
  if (own === null) return value;
  return tokens(own).map((x) => (x.kind === "code" && x.text === "@" ? value : x.kind === "lit" ? x.text : "")).join("");
}

/** The reader's own short date, for the two formats Excel leaves to the computer. */
export function localDate(serial: number, withTime: boolean, from1904 = false): string {
  const options: Intl.DateTimeFormatOptions = { timeZone: "UTC", dateStyle: "short", ...(withTime ? { timeStyle: "short" } : {}) };
  return new Intl.DateTimeFormat(undefined, options).format(serialDate(serial, from1904));
}
