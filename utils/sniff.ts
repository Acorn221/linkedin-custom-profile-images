// Identify an image by its bytes (not its file extension) and predict what
// survives LinkedIn's server-side re-encode. Findings from testing — see README.

export type Format = "gif" | "png" | "apng" | "jpeg" | "webp" | "avif" | "jxl" | "unknown";
export type Check = { tone: "ok" | "warn" | "bad"; text: string };
export type Sniffed = { format: Format; label: string; mime: string; animated: boolean; hdr: boolean };

const ascii = (u: Uint8Array, at: number, len: number) => String.fromCharCode(...u.subarray(at, at + len));

/** PNG chunk types present, e.g. {"IHDR","acTL","cICP",…}. */
function pngChunks(u: Uint8Array): Set<string> {
  const seen = new Set<string>();
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  for (let p = 8; p + 8 <= u.length; ) {
    const len = dv.getUint32(p);
    const type = ascii(u, p + 4, 4);
    seen.add(type);
    if (type === "IDAT" || type === "IEND") break; // metadata chunks we care about come first
    p += 12 + len;
  }
  return seen;
}

/** More than one Graphic Control Extension ≈ more than one frame. */
function gifFrames(u: Uint8Array): number {
  let n = 0;
  for (let i = 0; i + 2 < u.length; i++) if (u[i] === 0x21 && u[i + 1] === 0xf9 && u[i + 2] === 0x04) n++;
  return n;
}

export function sniff(u: Uint8Array): Sniffed {
  const base = { animated: false, hdr: false };
  if (ascii(u, 0, 4) === "GIF8") {
    const animated = gifFrames(u) > 1;
    return { ...base, format: "gif", label: animated ? "Animated GIF" : "GIF", mime: "image/gif", animated };
  }
  if (u[0] === 0x89 && ascii(u, 1, 3) === "PNG") {
    const c = pngChunks(u);
    if (c.has("acTL")) return { ...base, format: "apng", label: "Animated PNG", mime: "image/png", animated: true };
    const hdr = c.has("cICP") || c.has("iCCP");
    return { ...base, format: "png", label: hdr ? "PNG with HDR / colour profile" : "PNG", mime: "image/png", hdr };
  }
  if (u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return { ...base, format: "jpeg", label: "JPEG", mime: "image/jpeg" };
  if (ascii(u, 0, 4) === "RIFF" && ascii(u, 8, 4) === "WEBP") return { ...base, format: "webp", label: "WebP", mime: "image/webp" };
  if (ascii(u, 4, 4) === "ftyp" && /^avi[fs]$/.test(ascii(u, 8, 4))) return { ...base, format: "avif", label: "AVIF", mime: "image/avif" };
  if ((u[0] === 0xff && u[1] === 0x0a) || ascii(u, 4, 4) === "JXL ") return { ...base, format: "jxl", label: "JPEG XL", mime: "image/jxl" };
  return { ...base, format: "unknown", label: "Unknown format", mime: "application/octet-stream" };
}

const MAX_BYTES = 5 * 1024 * 1024;

/** What the user should expect, given the file and its pixel size. */
export function checks(s: Sniffed, bytes: number, w: number, h: number): Check[] {
  const out: Check[] = [];
  switch (s.format) {
    case "gif":
      out.push(s.animated
        ? { tone: "ok", text: "Stays animated as your profile photo." }
        : { tone: "warn", text: "Only one frame, so it won't move." });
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
    case "webp": case "avif": case "jxl":
      out.push({ tone: "bad", text: `LinkedIn rejects ${s.label}. Use an animated GIF or a PNG.` });
      break;
    default:
      out.push({ tone: "bad", text: "Not a recognised image. Use an animated GIF or a PNG." });
  }
  if (bytes > MAX_BYTES) out.push({ tone: "warn", text: `${(bytes / 1048576).toFixed(1)} MB may be too big. Keep it under 5 MB.` });
  if (w && h) {
    const r = w / h;
    const fits = Math.abs(r - 1) < 0.05 || Math.abs(r - 4) < 0.3; // square photo or 4:1 banner
    if (!fits) out.push({ tone: "warn", text: `${w}×${h} won't be cropped by LinkedIn. Crop it square (photo) or 4:1 (banner) first.` });
  }
  return out;
}
