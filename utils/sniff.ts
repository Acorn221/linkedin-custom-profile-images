// Identify an image by its bytes (not its file extension) and predict what
// survives LinkedIn's server-side re-encode. Findings from testing — see README.
//
// The parsers are deliberately small and structural: they walk the container
// blocks instead of searching for magic values, so a palette byte or an
// embedded thumbnail cannot fool them.

export type Format = "gif" | "png" | "apng" | "jpeg" | "webp" | "avif" | "heic" | "jxl" | "svg" | "unknown";
export type Check = { tone: "ok" | "warn" | "bad"; text: string };
export type Sniffed = {
  format: Format;
  label: string;
  mime: string;
  animated: boolean;
  hdr: boolean;
  /** GIF frame count, when cheaply countable. */
  frames?: number;
  /** PNG/JPEG/WebP carries an ICC profile. */
  icc?: boolean;
  /** PNG carries an acTL chunk. */
  apng?: boolean;
  /** Short human-readable findings for debugging / future UI. */
  notes?: string[];
};

const byte = (u: Uint8Array, i: number): number => u[i] ?? 0;

const ascii = (u: Uint8Array, start: number, len: number): string => {
  let s = "";
  const end = Math.min(u.length, start + len);
  for (let i = start; i < end; i++) s += String.fromCharCode(byte(u, i));
  return s;
};

const u32be = (u: Uint8Array, off: number): number =>
  ((byte(u, off) << 24) | (byte(u, off + 1) << 16) | (byte(u, off + 2) << 8) | byte(u, off + 3)) >>> 0;

const u32le = (u: Uint8Array, off: number): number =>
  (byte(u, off) | (byte(u, off + 1) << 8) | (byte(u, off + 2) << 16) | (byte(u, off + 3) << 24)) >>> 0;

/** Walk GIF blocks instead of searching for 0x2c (palette bytes can contain it). */
function gifInfo(u: Uint8Array): { frames: number; loop: boolean } {
  if (u.length < 14) return { frames: 1, loop: false };
  let p = 13;
  const packed = byte(u, 10);
  if (packed & 0x80) p += 3 * (1 << ((packed & 0x07) + 1));

  let frames = 0;
  let loop = false;
  let guard = 0;
  while (p < u.length && guard++ < 100_000) {
    const block = u[p++];
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      // extension: label, then sub-blocks
      const label = u[p++];
      if (label === 0xff) {
        const size = u[p++] ?? 0;
        const app = ascii(u, p, Math.min(size, 11));
        if (app.startsWith("NETSCAPE")) loop = true;
        p += size;
      }
      while (p < u.length) {
        const n = u[p++];
        if (!n) break;
        p += n;
      }
    } else if (block === 0x2c) {
      frames++;
      if (p + 9 > u.length) break;
      const ipacked = byte(u, p + 8);
      p += 9;
      if (ipacked & 0x80) p += 3 * (1 << ((ipacked & 0x07) + 1));
      p++; // LZW minimum code size
      while (p < u.length) {
        const n = u[p++];
        if (!n) break;
        p += n;
      }
    } else {
      break; // corrupt / unknown block
    }
  }
  return { frames: Math.max(frames, 1), loop };
}

function pngInfo(u: Uint8Array): { apng: boolean; hdr: boolean; icc: boolean; chunks: string[] } {
  let p = 8;
  let apng = false;
  let hdr = false;
  let icc = false;
  const chunks: string[] = [];
  while (p + 12 <= u.length && chunks.length < 64) {
    const len = u32be(u, p);
    const type = ascii(u, p + 4, 4);
    if (!/^[A-Za-z]{4}$/.test(type)) break;
    chunks.push(type);
    if (type === "acTL") apng = true;
    if (type === "iCCP") icc = true;
    if (type === "cICP" || type === "mDCv" || type === "cLLi") hdr = true;
    if (type === "IEND") break;
    p += 12 + len;
    if (len > u.length) break;
  }
  if (icc) hdr = true; // an ICC profile can carry HDR colour too
  return { apng, hdr, icc, chunks };
}

function webpInfo(u: Uint8Array): { animated: boolean; icc: boolean } {
  let p = 12;
  let animated = false;
  let icc = false;
  while (p + 8 <= u.length) {
    const fourcc = ascii(u, p, 4);
    const size = u32le(u, p + 4);
    if (fourcc === "ANIM") animated = true;
    if (fourcc === "ICCP") icc = true;
    if (fourcc === "VP8X" && p + 8 < u.length) {
      const flags = byte(u, p + 8);
      if (flags & 0x02) animated = true;
      if (flags & 0x20) icc = true;
    }
    p += 8 + size + (size & 1); // chunks are even-padded
    if (size > u.length) break;
  }
  return { animated, icc };
}

function avifKind(u: Uint8Array): "avif" | "heic" | null {
  if (ascii(u, 4, 4) !== "ftyp" || u.length < 16) return null;
  const brands = ascii(u, 8, Math.min(u.length - 8, 64));
  if (/avif|avis/.test(brands)) return "avif";
  if (/heic|heix|hevc|hevx|mif1|msf1/.test(brands)) return "heic";
  return null;
}

function isJxl(u: Uint8Array): boolean {
  if (u.length >= 2 && u[0] === 0xff && u[1] === 0x0a) return true; // codestream
  if (u.length >= 12) {
    return ascii(u, 4, 4) === "JXL " && u[0] === 0x00 && u[1] === 0x00 && u[2] === 0x00 && u[3] === 0x0c;
  }
  return false;
}

function looksLikeSvg(u: Uint8Array): boolean {
  const head = ascii(u, 0, Math.min(u.length, 256)).replace(/^\uFEFF/, "").trimStart();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

export function sniff(u: Uint8Array): Sniffed {
  const base: Sniffed = {
    format: "unknown",
    label: "Unknown format",
    mime: "application/octet-stream",
    animated: false,
    hdr: false,
    notes: [],
  };
  if (!u.length) return { ...base, notes: ["empty file"] };

  // GIF
  if (u.length >= 6 && /^GIF8[79]a$/.test(ascii(u, 0, 6))) {
    const { frames, loop } = gifInfo(u);
    return {
      ...base,
      format: "gif",
      label: frames > 1 || loop ? "Animated GIF" : "GIF",
      mime: "image/gif",
      animated: frames > 1 || loop,
      frames,
      notes: frames > 1 ? [`animated (${frames} frames)`] : ["single frame"],
    };
  }

  // PNG / APNG
  if (
    u.length >= 8 &&
    u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47 &&
    u[4] === 0x0d && u[5] === 0x0a && u[6] === 0x1a && u[7] === 0x0a
  ) {
    const { apng, hdr, icc, chunks } = pngInfo(u);
    const notes: string[] = [];
    if (apng) notes.push("APNG — LinkedIn flattens to frame 1");
    if (hdr) notes.push("HDR cICP/mDCv chunks or ICC profile");
    if (icc) notes.push("ICC profile present");
    if (!notes.length) notes.push("still PNG");
    return {
      ...base,
      format: apng ? "apng" : "png",
      label: apng ? "Animated PNG" : hdr ? "PNG with HDR / colour profile" : "PNG",
      mime: "image/png",
      animated: apng,
      hdr,
      icc,
      apng,
      frames: apng ? undefined : 1,
      notes: [...notes, `chunks: ${chunks.slice(0, 8).join(" ")}`],
    };
  }

  // JPEG
  if (u.length >= 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) {
    const icc = ascii(u, 0, Math.min(u.length, 64 * 1024)).includes("ICC_PROFILE");
    return { ...base, format: "jpeg", label: "JPEG", mime: "image/jpeg", icc, frames: 1 };
  }

  // WebP
  if (u.length >= 12 && ascii(u, 0, 4) === "RIFF" && ascii(u, 8, 4) === "WEBP") {
    const { animated, icc } = webpInfo(u);
    return {
      ...base,
      format: "webp",
      label: "WebP",
      mime: "image/webp",
      animated,
      icc,
      notes: [animated ? "animated WebP" : "still WebP", "ingest rejects image/webp"],
    };
  }

  // AVIF / HEIC
  const heif = avifKind(u);
  if (heif) {
    const label = heif === "avif" ? "AVIF" : "HEIC";
    return {
      ...base,
      format: heif,
      label,
      mime: heif === "avif" ? "image/avif" : "image/heic",
      notes: ["ingest rejects this MIME"],
    };
  }

  // JPEG XL
  if (isJxl(u)) {
    return { ...base, format: "jxl", label: "JPEG XL", mime: "image/jxl", notes: ["ingest rejects image/jxl"] };
  }

  // SVG (text)
  if (looksLikeSvg(u)) {
    return { ...base, format: "svg", label: "SVG", mime: "image/svg+xml", notes: ["not an accepted upload type"] };
  }

  return base;
}

const WARN_BYTES = 5 * 1024 * 1024;
const HARD_MAX_BYTES = 10 * 1024 * 1024;

/** What the user should expect, given the file and its pixel size. */
export function checks(s: Sniffed, bytes: number, w: number, h: number): Check[] {
  const out: Check[] = [];
  switch (s.format) {
    case "gif":
      out.push(
        s.animated
          ? { tone: "ok", text: `Stays animated as your profile photo${s.frames ? ` (${s.frames} frames)` : ""}.` }
          : { tone: "warn", text: "Only one frame, so it won't move." },
      );
      if (s.animated) out.push({ tone: "warn", text: "Banners don't animate." });
      break;
    case "png":
      if (s.hdr) out.push({ tone: "ok", text: "HDR is kept, on both photo and banner." });
      break;
    case "apng":
      out.push({ tone: "bad", text: "Animated PNGs come out still. Convert it to a GIF." });
      break;
    case "jpeg":
      out.push({ tone: "warn", text: "JPEGs gain nothing here. Use LinkedIn's normal uploader." });
      break;
    case "webp":
    case "avif":
    case "heic":
    case "jxl":
    case "svg":
      out.push({ tone: "bad", text: `LinkedIn rejects ${s.label}. Use an animated GIF or a PNG.` });
      break;
    default:
      out.push({ tone: "bad", text: "Not a recognised image. Use an animated GIF or a PNG." });
  }
  if (bytes > HARD_MAX_BYTES) {
    out.push({ tone: "bad", text: `${(bytes / 1048576).toFixed(1)} MB is over the 10 MB limit.` });
  } else if (bytes > WARN_BYTES) {
    out.push({ tone: "warn", text: `${(bytes / 1048576).toFixed(1)} MB may be too big. Keep it under 5 MB.` });
  }
  if (w && h) {
    const r = w / h;
    const fits = Math.abs(r - 1) < 0.05 || Math.abs(r - 4) < 0.3; // square photo or 4:1 banner
    if (!fits) out.push({ tone: "warn", text: `${w}×${h} won't be cropped by LinkedIn. Crop it square (photo) or 4:1 (banner) first.` });
  }
  return out;
}
