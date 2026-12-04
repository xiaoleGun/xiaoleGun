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

function githubRequest(token, url) {
  return fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}

async function* githubPages({ secretName, token }, path, query, readingCommits = false) {
  const url = new URL(path, "https://api.github.com");
  url.search = new URLSearchParams({ ...query, per_page: 100 });

  for (let page = 1; ; page += 1) {
    url.searchParams.set("page", String(page));
    const response = await githubRequest(token, url);
    if (readingCommits && response.status === 409) {
      return; // An empty git repository has no commit history.
    }
    if (!response.ok) {
      const operation = readingCommits ? "read private commits" : "list private repositories";
      const permissions = readingCommits && [403, 404].includes(response.status)
        ? " Grant the token Contents: read for the selected repositories."
        : "";
      const error = new Error(`${secretName}: Unable to ${operation} (HTTP ${response.status}).${permissions}`);
      throw Object.assign(error, { status: response.status });
    }

    yield await response.json();
    if (!response.headers.get("link")?.includes('rel="next"')) {
      return;
    }
  }
}

async function repositoryCommitCount(credential, owner, name) {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits`;
  try {
    let count = 0;
    for await (const commits of githubPages(credential, path, { author }, true)) {
      count += commits.length;
    }
    return count;
  } catch (error) {
    if (!(error.status >= 500 && error.status < 600)) {
      throw error;
    }
  }

  // Search scans the default branch and can count commits when the history API fails.
  const url = new URL("/search/commits", "https://api.github.com");
  url.search = new URLSearchParams({ q: `author:${author} repo:${owner}/${name}`, per_page: 1 });
  const response = await githubRequest(credential.token, url);
  if (!response.ok) {
    throw new Error(`${credential.secretName}: Private commit search failed (HTTP ${response.status})`);
  }
  const { total_count: count, incomplete_results: incomplete } = await response.json();
  if (incomplete !== false || !Number.isSafeInteger(count) || count < 0) {
    throw new Error(`${credential.secretName}: Private commit search returned an incomplete count`);
  }
  return count;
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

      privateTotal += await repositoryCommitCount(credential, owner.login, name);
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
const titleRank = /(<title id="titleId">[^<]*, Rank: )([^<]+)(<\/title>)/g;
const rankIcon = /(<text\b[^>]*\bdata-testid="level-rank-icon"[^>]*>\s*)([A-Z][+-]?)(\s*<\/text>)/g;
const rankAnimation = /(@keyframes rankAnimation\s*\{\s*from\s*\{\s*stroke-dashoffset:\s*([^;{}]+);\s*\}\s*to\s*\{\s*stroke-dashoffset:\s*)([^;{}]+)(;\s*\}\s*\})/g;

// GitHub Readme Stats Core 2.3.1 all-time commit scoring and rank thresholds.
const rankThresholds = [
  [1, "S"], [12.5, "A+"], [25, "A"], [37.5, "A-"], [50, "B+"],
  [62.5, "B"], [75, "B-"], [87.5, "C+"], [100, "C"],
];

if (privateTotal > 0) {
  const [descriptions, counts, titles, icons, rings] = [
    description, visibleCount, titleRank, rankIcon, rankAnimation,
  ].map((pattern) => [...card.matchAll(pattern)]);
  if ([descriptions, counts, titles, icons, rings].some((matches) => matches.length !== 1)) {
    throw new Error("Expected one commit total and one rank in the generated card");
  }

  const publicTotal = Number(descriptions[0][2]);
  const total = publicTotal + privateTotal;
  if (!Number.isSafeInteger(total)) {
    throw new Error("Combined commit count is out of range");
  }

  const circumference = Number(rings[0][2]);
  const offset = Number(rings[0][3]);
  if (!Number.isFinite(circumference) || circumference <= 0 || !Number.isFinite(offset) ||
      offset < 0 || offset > circumference || titles[0][2] !== icons[0][2]) {
    throw new Error("Invalid rank in the generated card");
  }

  // Apply only the change in the commits term to the percentile encoded in the ring.
  const rankGain = (2 / 12) * (2 ** (-publicTotal / 1000) - 2 ** (-total / 1000));
  const updatedOffset = Math.max(0, offset - circumference * rankGain);
  const percentile = (updatedOffset / circumference) * 100;
  const [, level] = rankThresholds.find(([threshold]) => percentile <= threshold);
  const displayTotal = total.toLocaleString("en-US");
  const updatedCard = card
    .replace(description, (_, prefix) => `${prefix}${total}`)
    .replace(visibleCount, (_, prefix, suffix) => `${prefix}${displayTotal}${suffix}`)
    .replace(titleRank, (_, prefix, oldLevel, suffix) => `${prefix}${level}${suffix}`)
    .replace(rankIcon, (_, prefix, oldLevel, suffix) => `${prefix}${level}${suffix}`)
    .replace(rankAnimation, (_, prefix, oldCircumference, oldOffset, suffix) => `${prefix}${updatedOffset}${suffix}`);
  writeFileSync(cardPath, updatedCard);
}
