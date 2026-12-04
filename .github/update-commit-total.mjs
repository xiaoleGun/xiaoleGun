import { readFileSync, writeFileSync } from "node:fs";

const [cardPath, rawPrivateTotal] = process.argv.slice(2);
const privateTotal = Number(rawPrivateTotal);
if (!/^\d+$/.test(rawPrivateTotal) || !Number.isSafeInteger(privateTotal)) {
  throw new Error("Expected a non-negative private commit count");
}

const card = readFileSync(cardPath, "utf8");
const description = /(<desc id="descId">[^<]*?\bTotal Commits\s*:\s*)(\d+)(?=,|<\/desc>)/g;
const visibleCount = /(<text\b[^>]*\bdata-testid="commits"[^>]*>\s*)[\d.,]+[a-zA-Z]?(\s*<\/text>)/g;
const descriptions = [...card.matchAll(description)];
if (descriptions.length !== 1 || [...card.matchAll(visibleCount)].length !== 1) {
  throw new Error("Expected one commit total in the card and its description");
}

const publicTotal = Number(descriptions[0][2]);
const total = publicTotal + privateTotal;
if (!Number.isSafeInteger(total)) {
  throw new Error("Combined commit count is out of range");
}

if (privateTotal > 0) {
  const displayTotal = total.toLocaleString("en-US");
  const updatedCard = card
    .replace(description, (_, prefix) => `${prefix}${total}`)
    .replace(visibleCount, (_, prefix, suffix) => `${prefix}${displayTotal}${suffix}`);
  writeFileSync(cardPath, updatedCard);
}
