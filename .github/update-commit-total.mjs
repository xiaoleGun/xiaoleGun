import { readFileSync, writeFileSync } from "node:fs";

const [cardPath] = process.argv.slice(2);
const author = process.env.GITHUB_REPOSITORY_OWNER;
const credentials = Object.entries(process.env)
  .filter(([name, token]) => token && (
    name === "PRIVATE_COMMIT_COUNT_TOKEN" || /^ORG_PRIVATE_COMMIT_COUNT_TOKEN_\d+$/.test(name)
  ))
  .map(([secretName, token]) => ({ secretName, token }));
if (credentials.length === 0) {
  process.exit(0);
}

async function* githubPages({ secretName, token }, path, query, readingCommits = false) {
  const url = new URL(path, "https://api.github.com");
  url.search = new URLSearchParams({ ...query, per_page: 100 });

  for (let page = 1; ; page += 1) {
    url.searchParams.set("page", String(page));
    const response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (readingCommits && response.status === 409) {
      return; // An empty git repository has no commit history.
    }
    if (!response.ok) {
      const operation = readingCommits ? "read private commits" : "list private repositories";
      const permissions = readingCommits && [403, 404].includes(response.status)
        ? " Grant the token Contents: read for the selected repositories."
        : "";
      throw new Error(`${secretName}: Unable to ${operation} (HTTP ${response.status}).${permissions}`);
    }

    yield await response.json();
    if (!response.headers.get("link")?.includes('rel="next"')) {
      return;
    }
  }
}

let privateTotal = 0;
const countedRepositories = new Set();
for (const credential of credentials) {
  let visibleRepositories = 0;
  for await (const repositories of githubPages(credential, "/user/repos", { visibility: "private" })) {
    visibleRepositories += repositories.length;
    for (const { id, name, owner } of repositories) {
      if (countedRepositories.has(id)) {
        continue;
      }

      const path = `/repos/${encodeURIComponent(owner.login)}/${encodeURIComponent(name)}/commits`;
      for await (const commits of githubPages(credential, path, { author }, true)) {
        privateTotal += commits.length;
      }
      countedRepositories.add(id);
    }
  }
  if (visibleRepositories === 0) {
    throw new Error(`${credential.secretName}: No visible private repositories`);
  }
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
