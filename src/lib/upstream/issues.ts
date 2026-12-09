/**
 * GitHub issue management for upstream assessments
 * Handles issue creation, deduplication, and commenting
 *
 * Security: All gh CLI calls use spawn() with argument arrays to prevent
 * command injection. No shell interpolation is used.
 */

import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubProvider } from "../workflow/platforms/github.js";
import type {
  DuplicateCheckResult,
  Finding,
  IssueParams,
  IssueResult,
} from "./types.js";
import {
  ASSESSMENT_LABELS,
  FINDING_BASE_LABELS,
  FINDING_EXTRA_LABELS,
  generateFindingIssue,
} from "./report.js";
import { noteSuppressed } from "../workflow/suppressed.js";

/**
 * Regex pattern for valid GitHub owner/repo names
 * Only alphanumeric, hyphens, underscores, and dots allowed
 */
const REPO_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Validate owner and repo names to prevent injection
 */
function validateRepoParams(owner: string, repo: string): void {
  if (!REPO_NAME_PATTERN.test(owner)) {
    throw new Error(`Invalid owner name: "${owner}"`);
  }
  if (!REPO_NAME_PATTERN.test(repo)) {
    throw new Error(`Invalid repo name: "${repo}"`);
  }
}

/** Shared GitHubProvider instance for upstream gh CLI calls. */
const ghProvider = new GitHubProvider();

/** Every label the upstream code can apply to an issue. */
export const REQUIRED_LABELS: readonly string[] = [
  ...new Set([
    ...ASSESSMENT_LABELS,
    ...FINDING_BASE_LABELS,
    ...FINDING_EXTRA_LABELS,
  ]),
];

/**
 * Fail before any issue is filed when a required label is missing (#1179).
 * Labels are never created from code; a human creates them.
 */
export function assertLabelsExist(owner: string, repo: string): void {
  validateRepoParams(owner, repo);
  const existing = ghProvider.listLabelsSync(`${owner}/${repo}`);
  if (existing === null) {
    throw new Error(`Could not list labels for ${owner}/${repo}`);
  }
  const missing = REQUIRED_LABELS.filter((l) => !existing.includes(l));
  if (missing.length > 0) {
    throw new Error(
      `Missing labels in ${owner}/${repo}: ${missing.join(", ")}. Create them, then re-run.`,
    );
  }
}

/**
 * Check if a similar upstream issue already exists, open or closed.
 *
 * Closed issues count: a finding triaged and closed as not planned must not
 * come back as a new issue on the next run. A failed search throws instead of
 * reading as "no duplicate" (as #1179 does for assessment issues): the weekly
 * workflow filed one finding four times (#1667, #1694, #1706, #1713).
 */
export async function checkForDuplicate(
  title: string,
  owner: string = "sequant-io",
  repo: string = "sequant",
): Promise<DuplicateCheckResult> {
  validateRepoParams(owner, repo);

  const searchTerms = extractSearchTerms(title);
  const issues = ghProvider.searchIssuesOrNullSync(
    `${owner}/${repo}`,
    ["upstream"],
    searchTerms,
    10,
    "all",
  );
  if (issues === null) {
    throw new Error(
      `Could not check ${owner}/${repo} for an existing issue like "${title}"`,
    );
  }

  for (const issue of issues) {
    if (isSimilarTitle(title, issue.title)) {
      return {
        isDuplicate: true,
        existingIssue: issue.number,
        existingTitle: issue.title,
      };
    }
  }

  return { isDuplicate: false };
}

/**
 * Extract search terms from a title
 * Removes common words and version info
 */
export function extractSearchTerms(title: string): string {
  const stopWords = [
    "the",
    "a",
    "an",
    "from",
    "to",
    "in",
    "for",
    "of",
    "on",
    "with",
    "claude",
    "code",
  ];

  // Remove version patterns like v2.1.29
  let cleaned = title.replace(/v?\d+\.\d+\.\d+/g, "");

  // Remove prefixes, stacked ones too ("chore: Deprecated: ...")
  const prefix =
    /^\s*(BREAKING|Deprecated|New tool|Hook change|feat|fix|chore):?\s*/i;
  while (prefix.test(cleaned)) {
    cleaned = cleaned.replace(prefix, "");
  }

  // Split into words and filter. Quotes, backticks and colons are search
  // syntax: a stray `"` from a quoted phrase in a release note would leave
  // the query unbalanced, so they are dropped from each word.
  const words = cleaned
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/["`:]/g, ""))
    .filter((w) => w.length > 2 && !stopWords.includes(w));

  // Take first 5 meaningful words
  return words.slice(0, 5).join(" ");
}

/**
 * Check if two titles are similar enough to be duplicates
 */
export function isSimilarTitle(title1: string, title2: string): boolean {
  const terms1 = new Set(
    extractSearchTerms(title1)
      .split(" ")
      .filter((t) => t.length > 0),
  );
  const terms2 = new Set(
    extractSearchTerms(title2)
      .split(" ")
      .filter((t) => t.length > 0),
  );

  // Calculate Jaccard similarity
  const intersection = new Set([...terms1].filter((x) => terms2.has(x)));
  const union = new Set([...terms1, ...terms2]);

  // Handle edge case where both are empty
  if (union.size === 0) return false;

  const similarity = intersection.size / union.size;

  // Consider similar if > 60% overlap
  return similarity > 0.6;
}

/**
 * GitHub refuses an issue or comment body over 65,536 characters ("Body is
 * too long"). The budget leaves room for the note and for characters GitHub
 * may count differently from JavaScript's UTF-16 length.
 */
export const GITHUB_BODY_LIMIT = 65536;
const BODY_BUDGET = 60000;

/**
 * Fit a body under GitHub's limit. A longer body is cut at the last line
 * break inside the budget and ends with a note naming how much was kept, so
 * a long assessment still files instead of failing the run.
 */
export function fitIssueBody(body: string): string {
  if (body.length <= BODY_BUDGET) return body;
  const lastBreak = body.lastIndexOf("\n", BODY_BUDGET);
  const kept = body.slice(0, lastBreak > 0 ? lastBreak : BODY_BUDGET);
  return (
    `${kept}\n\n---\n\n` +
    `*Truncated: ${kept.length.toLocaleString("en-US")} of ` +
    `${body.length.toLocaleString("en-US")} characters shown, to stay under ` +
    `GitHub's ${GITHUB_BODY_LIMIT.toLocaleString("en-US")}-character limit. ` +
    "The full report is saved under `.sequant/upstream/`.*\n"
  );
}

/**
 * Create a GitHub issue using a temporary file for the body
 * This avoids any shell escaping issues with complex markdown content
 */
export async function createIssue(
  params: IssueParams,
  owner: string = "sequant-io",
  repo: string = "sequant",
): Promise<IssueResult> {
  validateRepoParams(owner, repo);

  // Write body to a temp file to avoid any escaping issues
  const tempFile = join(tmpdir(), `gh-issue-body-${Date.now()}.md`);

  try {
    await writeFile(tempFile, fitIssueBody(params.body), "utf-8");

    const result = ghProvider.createIssueWithBodyFileSync(
      `${owner}/${repo}`,
      params.title,
      tempFile,
      params.labels,
    );

    if (!result) {
      throw new Error("Failed to create issue");
    }

    return result;
  } finally {
    // Clean up temp file
    try {
      await unlink(tempFile);
    } catch (err) {
      // Ignore cleanup errors
      noteSuppressed("other", err, "issues:createIssue");
    }
  }
}

/**
 * Add a comment to an existing issue
 */
export async function addIssueComment(
  issueNumber: number,
  comment: string,
  owner: string = "sequant-io",
  repo: string = "sequant",
): Promise<void> {
  validateRepoParams(owner, repo);

  // Validate issue number
  if (!Number.isInteger(issueNumber) || issueNumber < 1) {
    throw new Error(`Invalid issue number: ${issueNumber}`);
  }

  // Write comment to a temp file to avoid escaping issues
  const tempFile = join(tmpdir(), `gh-comment-${Date.now()}.md`);

  try {
    await writeFile(tempFile, fitIssueBody(comment), "utf-8");

    const success = ghProvider.commentOnIssueWithBodyFileSync(
      `${owner}/${repo}`,
      issueNumber,
      tempFile,
    );

    if (!success) {
      throw new Error(`Failed to comment on issue #${issueNumber}`);
    }
  } finally {
    // Clean up temp file
    try {
      await unlink(tempFile);
    } catch (err) {
      // Ignore cleanup errors
      noteSuppressed("other", err, "issues:addIssueComment");
    }
  }
}

/**
 * Create or link an issue for a finding
 */
export async function createOrLinkFinding(
  finding: Finding,
  version: string,
  assessmentIssueNumber: number | undefined,
  dryRun: boolean = false,
  owner: string = "sequant-io",
  repo: string = "sequant",
): Promise<Finding> {
  // Generate issue content
  const issueContent = generateFindingIssue(
    finding,
    version,
    assessmentIssueNumber,
  );

  // Check for duplicate
  const duplicate = await checkForDuplicate(issueContent.title, owner, repo);

  if (duplicate.isDuplicate && duplicate.existingIssue) {
    // Link to existing issue
    if (!dryRun) {
      await addIssueComment(
        duplicate.existingIssue,
        `Also relevant in Claude Code ${version} assessment${assessmentIssueNumber ? ` (#${assessmentIssueNumber})` : ""}.`,
        owner,
        repo,
      );
    }

    return {
      ...finding,
      existingIssue: duplicate.existingIssue,
    };
  }

  // Create new issue
  if (!dryRun) {
    const result = await createIssue(issueContent, owner, repo);
    return {
      ...finding,
      issueNumber: result.number,
    };
  }

  return finding;
}

/**
 * Create the assessment summary issue
 */
export async function createAssessmentIssue(
  title: string,
  body: string,
  dryRun: boolean = false,
  owner: string = "sequant-io",
  repo: string = "sequant",
): Promise<number | undefined> {
  if (dryRun) {
    return undefined;
  }

  assertLabelsExist(owner, repo);

  // Reuse an open assessment issue with the exact title (#1179). A failed
  // lookup is not "no match": filing anyway is the duplicate this prevents.
  const candidates = ghProvider.searchIssuesOrNullSync(
    `${owner}/${repo}`,
    [...ASSESSMENT_LABELS],
    title,
    10,
  );
  if (candidates === null) {
    throw new Error(
      `Could not check ${owner}/${repo} for an existing "${title}" issue`,
    );
  }
  const existing = candidates.find((i) => i.title === title);
  if (existing) {
    return existing.number;
  }

  const result = await createIssue(
    {
      title,
      body,
      labels: [...ASSESSMENT_LABELS],
    },
    owner,
    repo,
  );

  return result.number;
}
