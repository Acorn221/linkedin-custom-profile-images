#!/usr/bin/env node
// Store listing rules (see store/LISTING.md, "Search"):
//  - every locale's name ≤ 75 chars and summary ≤ 132 (store caps)
//  - every name carries "LinkedIn"; English locales start with the brand,
//    others lead with a native phrase, then " - " and English search tails
//  - every English query in QUERIES is carried by ≥ MIN_LOCALES names, and no
//    two locales share the same tail (each one claims a distinct pair)
//  - nothing claims banners animate (they don't)
//  - each target phrase appears 2–5 times across the en summary + description
import { readdirSync, readFileSync } from "node:fs";

const DIR = new URL("../public/_locales/", import.meta.url);
const BRAND = "Animated Avatar for LinkedIn";
const len = (s) => [...s].length;
const fails = [];

// English queries the names claim. English tails in every locale's name are
// matched for English-language searchers, so each query rides on several locales.
const QUERIES = [
  "GIF Profile Picture", "Animated Profile Picture", "Moving Profile Picture", "Animated PFP", "GIF PFP",
  "HDR Profile Photo", "LinkedIn GIF", "Animated Avatar", "GIF Avatar", "Animated Profile Photo",
  "HDR Banner", "LinkedIn Profile Picture",
];
const MIN_LOCALES = 5;
const carried = Object.fromEntries(QUERIES.map((q) => [q, 0]));
const tails = new Map();

let enSummary = "";
for (const loc of readdirSync(DIR).sort()) {
  const m = JSON.parse(readFileSync(new URL(`${loc}/messages.json`, DIR), "utf8"));
  const name = m.extName?.message ?? "", sum = m.extDescription?.message ?? "";
  const fail = (why) => fails.push(`${loc}: ${why}`);
  if (loc === "en") enSummary = sum;
  if (!name || !sum) fail("missing extName or extDescription");
  if (len(name) > 75) fail(`name is ${len(name)} chars (max 75)`);
  if (len(sum) > 132) fail(`summary is ${len(sum)} chars (max 132)`);
  if (/\s{2,}|^\s|\s$/.test(name)) fail("stray whitespace in name");
  if (!name.includes("LinkedIn")) fail('name lacks "LinkedIn"');
  if (/animat\w*\s+banner|banner\s+gif/i.test(name + " " + sum)) fail("claims the banner animates");
  if (loc === "en" || loc.startsWith("en_")) {
    if (!name.startsWith(`${BRAND} - `)) fail(`English names start with "${BRAND} - "`);
  } else {
    if (name.startsWith(BRAND)) fail("lead with the native phrase, not the brand");
    if (name.split(" - ").length !== 2) fail('expected "<native phrase> - <English tails>"');
    const tail = name.split(" - ")[1] ?? "";
    if (!QUERIES.some((q) => tail.includes(q))) fail("English tail carries none of QUERIES");
    if (tails.has(tail)) fail(`same English tail as ${tails.get(tail)}`);
    tails.set(tail, loc);
  }
  for (const q of QUERIES) if (name.toLowerCase().includes(q.toLowerCase())) carried[q]++;
  console.log(`${loc.padEnd(7)}${String(len(name)).padStart(3)}  ${name}`);
}

console.log("");
for (const [q, n] of Object.entries(carried)) {
  const ok = n >= MIN_LOCALES;
  if (!ok) fails.push(`"${q}" is in ${n} names (want ≥ ${MIN_LOCALES})`);
  console.log(`${ok ? "ok  " : "FAIL"} ${String(n).padStart(2)} names  ${q}`);
}

const md = readFileSync(new URL("./LISTING.md", import.meta.url), "utf8");
const desc = /## Description[\s\S]*?```text\n([\s\S]*?)```/.exec(md)?.[1];
if (!desc) fails.push("LISTING.md: no ```text description block");
const text = `${enSummary}\n${desc ?? ""}`.toLowerCase();
const PHRASES = [
  "profile picture", "animated profile picture", "profile photo", "animated gif",
  "gif", "headshot", "hdr", "banner", "animate",
];
console.log("");
for (const p of PHRASES) {
  const n = text.split(p).length - 1;
  const ok = n >= 2 && n <= 5;
  if (!ok) fails.push(`"${p}" appears ${n}× (want 2–5)`);
  console.log(`${ok ? "ok  " : "FAIL"} ${String(n).padStart(2)}×  ${p}`);
}

if (fails.length) { console.log(""); for (const f of fails) console.log(`FAIL ${f}`); process.exit(1); }
console.log("\nlisting passes");
