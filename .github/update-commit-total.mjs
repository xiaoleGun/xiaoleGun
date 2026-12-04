import { readFileSync, writeFileSync } from "node:fs";

const [cardPath, rawTotal] = process.argv.slice(2);
const total = Number(rawTotal);
if (!/^\d+$/.test(rawTotal) || !Number.isSafeInteger(total)) {
  throw new Error("Expected a non-negative GitHub commit count");
}

const card = readFileSync(cardPath, "utf8");
const description = /(<desc id="descId">[^<]*?\bTotal Commits\s*:\s*)(\d+)(?=,|<\/desc>)/g;
const visibleCount = /(<text\b[^>]*\bdata-testid="commits"[^>]*>\s*)[\d.,]+[a-zA-Z]?(\s*<\/text>)/g;
const descriptions = [...card.matchAll(description)];
if (descriptions.length !== 1 || [...card.matchAll(visibleCount)].length !== 1) {
  throw new Error("Expected one commit total in the card and its description");
}

const publicTotal = Number(descriptions[0][2]);
if (total < publicTotal) {
  throw new Error("Authenticated commit total is smaller than the public total");
}

if (total > publicTotal) {
  const displayTotal = new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(total).toLowerCase();
  const updatedCard = card
    .replace(description, (_, prefix) => `${prefix}${total}`)
    .replace(visibleCount, (_, prefix, suffix) => `${prefix}${displayTotal}${suffix}`);
  writeFileSync(cardPath, updatedCard);
}
