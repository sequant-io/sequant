/**
 * #1525 AC-1: the per-AC parse against #1524's hand-labelled fixture.
 * Offline: the fixture files only.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AcStatus,
  acRecordFor,
  leadingIdsInBody,
  parseAcRows,
  parseAcStatuses,
} from "./ac-status.js";
import type { StateManager } from "./state-manager.js";
import type { AcceptanceCriteria } from "./state-schema.js";

const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../__tests__/fixtures/qa-comments",
);

interface ExpectedEntry {
  issue: number;
  commentId: number;
  acs: Array<{ id: string; status: AcStatus }>;
}

const expected = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "expected.json"), "utf-8"),
) as Record<string, ExpectedEntry>;

const readBody = (fixture: string): string =>
  fs.readFileSync(path.join(FIXTURE_DIR, fixture), "utf-8");

/**
 * The three ACs #1524 measured the parse getting wrong (its precision and
 * recall), pinned by `scripts/qa/ac-status-parse-coverage.test.ts`. Each
 * entry pins both sides: the `expected.json` label and what the parse reads
 * instead. A miss that appears or disappears fails its fixture's case,
 * whichever side moved: the parse (checked against `reads`) or the label
 * (checked against `label`, so any edit to a pinned label is caught).
 */
const KNOWN_MISSES: Record<
  string,
  Record<string, { label: AcStatus; reads: AcStatus }>
> = {
  // "## Closing — AC-3 resolved against the gate": no status token.
  "922-5236374780.md": { "AC-3": { label: "met", reads: "unknown" } },
  // "| AC-2 | MET (locally) / PENDING (CI) |": the first token wins.
  "1265-5933933577.md": {
    "AC-2": { label: "pending", reads: "met" },
    "AC-7": { label: "pending", reads: "met" },
  },
};

describe("parseAcStatuses against the qa-comments fixture (AC-1)", () => {
  it.each(Object.keys(expected).sort())(
    "fixture %s: every labelled AC parses to its expected.json status",
    (fixture) => {
      const entry = expected[fixture];
      const got = parseAcStatuses(
        readBody(fixture),
        entry.acs.map((a) => a.id),
      );
      const want = Object.fromEntries(
        entry.acs.map((a) => [
          a.id,
          KNOWN_MISSES[fixture]?.[a.id]?.reads ?? a.status,
        ]),
      );
      expect(Object.fromEntries(got)).toEqual(want);
      for (const [id, miss] of Object.entries(KNOWN_MISSES[fixture] ?? {})) {
        const label = entry.acs.find((a) => a.id === id)?.status;
        expect(label, `${fixture} ${id}: pinned label moved`).toBe(miss.label);
      }
    },
  );

  it("fixture 879-5167288457.md: an AC id absent from the comment yields unknown", () => {
    const body = readBody("879-5167288457.md");
    expect(body).not.toContain("AC-99");
    const got = parseAcStatuses(body, ["AC-1", "AC-99"]);
    expect(got.get("AC-99")).toBe("unknown");
    expect(got.get("AC-1")).toBe("met");
  });
});

describe("parseAcRows", () => {
  it("keeps the row text after the id as notes, separators trimmed", () => {
    const body =
      "| AC-1 | MET | `npx vitest run x` → 4 passed |\n- AC-2: ❌ not wired";
    const got = parseAcRows(body, ["AC-1", "AC-2", "AC-3"]);
    expect(got.get("AC-1")).toEqual({
      status: "met",
      notes: "MET | `npx vitest run x` → 4 passed",
    });
    expect(got.get("AC-2")).toEqual({
      status: "not_met",
      notes: "❌ not wired",
    });
    expect(got.get("AC-3")).toEqual({ status: "unknown" });
  });

  it("caps long row text at 200 characters", () => {
    const body = `| AC-1 | MET | ${"x".repeat(500)} |`;
    const notes = parseAcRows(body, ["AC-1"]).get("AC-1")?.notes ?? "";
    expect(notes.length).toBe(200);
    expect(notes.endsWith("…")).toBe(true);
  });

  it("matches ids case-insensitively against the declared list", () => {
    const got = parseAcRows("| AC-1 | MET |", ["ac-1"]);
    expect(got.get("AC-1")?.status).toBe("met");
  });
});

describe("leadingIdsInBody", () => {
  it("lists every id leading a status-carrying row, and no prose mention", () => {
    const body = [
      "| AC-1 | MET |",
      "| AC-7/8 | NOT_MET |",
      "AC-9 is MET in prose.",
      "| AC-10 | no status here |",
    ].join("\n");
    expect(leadingIdsInBody(body).sort()).toEqual(["AC-1", "AC-7", "AC-8"]);
  });
});

describe("refresh the AC record from the issue body (#1692)", () => {
  const VITEST = "`npx vitest run a.test.ts` → `3 passed`";
  const line = (id: string, text: string, evidence: string) =>
    `- [ ] ${id}: ${text}. Evidence: ${evidence}`;
  const bodyOf = (...lines: string[]) =>
    ["## Acceptance Criteria", "", ...lines].join("\n");

  const STORED: AcceptanceCriteria = {
    items: [
      {
        id: "AC-1",
        description: "Unit tests pass.",
        verificationMethod: "unit_test",
        status: "met",
        verifiedAt: "2026-11-01T00:00:00.000Z",
        notes: "MET | ok",
        evidence: VITEST,
      },
      {
        id: "AC-2",
        description: "The old wording.",
        verificationMethod: "unit_test",
        status: "not_met",
        notes: "NOT_MET | missing",
        evidence: "`npx vitest run old.test.ts`",
      },
    ],
    extractedAt: "2026-11-01T00:00:00.000Z",
    summary: { total: 2, met: 1, notMet: 1, pending: 0, blocked: 0 },
  };

  function managerWith(record: AcceptanceCriteria | undefined): StateManager {
    return {
      getIssueState: vi
        .fn()
        .mockResolvedValue({ issueNumber: 1692, acceptanceCriteria: record }),
      updateAcceptanceCriteria: vi.fn().mockResolvedValue(undefined),
    } as unknown as StateManager;
  }

  it("refresh: an amended AC is pending with its new Evidence, a new AC is added, and an unchanged AC keeps its status", async () => {
    const manager = managerWith(STORED);
    const body = bodyOf(
      line("AC-1", "Unit tests pass", VITEST),
      line("AC-2", "The new wording", "`npx vitest run new.test.ts`"),
      line("AC-3", "A new criterion", "`npx vitest run c.test.ts`"),
    );
    const record = await acRecordFor(1692, manager, () => body);

    expect(record?.items.map((i) => [i.id, i.status])).toEqual([
      ["AC-1", "met"],
      ["AC-2", "pending"],
      ["AC-3", "pending"],
    ]);
    expect(record?.items[0]).toMatchObject({
      verifiedAt: STORED.items[0].verifiedAt,
      notes: "MET | ok",
    });
    expect(record?.items[1]).toMatchObject({
      description: "The new wording.",
      evidence: "`npx vitest run new.test.ts`",
    });
    expect(record?.items[1].notes).toBeUndefined();
    expect(record?.summary).toMatchObject({
      total: 3,
      met: 1,
      notMet: 0,
      pending: 2,
    });
    expect(manager.updateAcceptanceCriteria).toHaveBeenCalledTimes(1);
    expect(manager.updateAcceptanceCriteria).toHaveBeenCalledWith(1692, record);
  });

  it("refresh: an AC dropped from the body is dropped from the record", async () => {
    const manager = managerWith(STORED);
    const record = await acRecordFor(1692, manager, () =>
      bodyOf(line("AC-1", "Unit tests pass", VITEST)),
    );
    expect(record?.items.map((i) => i.id)).toEqual(["AC-1"]);
    expect(record?.items[0].status).toBe("met");
    expect(manager.updateAcceptanceCriteria).toHaveBeenCalledTimes(1);
  });

  it("refresh: an unchanged body writes nothing and returns the stored record", async () => {
    const manager = managerWith(STORED);
    const body = bodyOf(
      line("AC-1", "Unit tests pass", VITEST),
      line("AC-2", "The old wording", "`npx vitest run old.test.ts`"),
    );
    const record = await acRecordFor(1692, manager, () => body);
    expect(record).toBe(STORED);
    expect(manager.updateAcceptanceCriteria).not.toHaveBeenCalled();
  });

  it("refresh: a failed or throwing fetch, or a body with no ACs, keeps the stored record and writes nothing", async () => {
    for (const fetchBody of [
      () => null,
      () => "## Problem\n\nNo criteria here.",
      () => {
        throw new Error("gh unavailable");
      },
    ]) {
      const manager = managerWith(STORED);
      expect(await acRecordFor(1692, manager, fetchBody)).toBe(STORED);
      expect(manager.updateAcceptanceCriteria).not.toHaveBeenCalled();
    }
  });
});
