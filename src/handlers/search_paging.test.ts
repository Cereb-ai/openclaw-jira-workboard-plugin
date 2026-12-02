/**
 * search pagination + total semantics tests — CP-6288 (0.8.0) / CP-6291 (0.8.1).
 *
 * Covers:
 *   - a single-page query (no token in, no token out) keeps the 0.8.0 field
 *     order and always carries `isLast`;
 *   - a caller-supplied nextPageToken is forwarded to GET search/jql;
 *   - a server-returned nextPageToken / isLast is appended to the envelope;
 *   - `total` is emitted only when the server reports one — a missing
 *     upstream total never falls back to the page length (CP-6291);
 *   - the text summary never claims "命中 N 票" without a server total;
 *   - the last page of a token sequence reports isLast: true (and no token);
 *   - a non-string token is rejected BEFORE any Jira call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../http.js", () => ({
  jiraGet: vi.fn(),
  jiraPost: vi.fn(),
  jiraPut: vi.fn(),
  JiraHttpError: class extends Error {
    constructor(public status: number, public statusText: string, public body: string) {
      super(`HTTP ${status} ${statusText}`);
    }
  },
}));

vi.mock("../auth.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    loadConfig: () => ({
      atstToken: "test-token",
      cloudId: "test-cloud",
      proxy: "",
      defaultAssigneeAccountId: "",
    }),
  };
});

import { jiraGet } from "../http.js";
import { search } from "../handlers/search.js";

const ISSUE = {
  key: "CP-1",
  id: "10001",
  fields: {
    summary: "one",
    status: { name: "To Do" },
    issuetype: { name: "子任务" },
    labels: [],
    created: "2026-12-01T10:00:00.000+0800",
    parent: { key: "CP-0" },
  },
};

function parse(result: {
  content: { text: string }[];
  details?: unknown;
}): Record<string, unknown> {
  return JSON.parse(result.content[0].text);
}

describe("search pagination + total (CP-6288 / CP-6291)", () => {
  beforeEach(() => {
    vi.mocked(jiraGet).mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("AC-6288-S-1: single-page query keeps the 0.8.0 field order and appends isLast:true", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [ISSUE], total: 1, startAt: 0 });

    const parsed = parse(await search({ jql: "project = CP", maxResults: 1 }));

    expect(Object.keys(parsed)).toEqual([
      "ok",
      "method",
      "request",
      "total",
      "count",
      "issues",
      "isLast",
    ]);
    expect(parsed.total).toBe(1);
    expect(parsed.nextPageToken).toBeUndefined();
    expect(parsed.isLast).toBe(true);
    const query = vi.mocked(jiraGet).mock.calls[0][2] as Record<string, unknown>;
    expect(query.nextPageToken).toBeUndefined();
  });

  it("AC-6288-S-2: server nextPageToken / isLast:false are appended; a missing total is never invented", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({
      issues: [ISSUE],
      nextPageToken: "tok-2",
      isLast: false,
    });

    const parsed = parse(await search({ jql: "project = CP", maxResults: 1 }));

    expect(parsed.nextPageToken).toBe("tok-2");
    expect(parsed.isLast).toBe(false);
    // CP-6291: upstream without total → the key is absent (no page-count fallback).
    expect("total" in parsed).toBe(false);
    expect(parsed.count).toBe(1);
    // 0.8.0 fields stay in order; extras append after them.
    expect(Object.keys(parsed)).toEqual([
      "ok",
      "method",
      "request",
      "count",
      "issues",
      "nextPageToken",
      "isLast",
    ]);
  });

  it("AC-6288-S-3: caller token is forwarded to search/jql", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [], isLast: false, nextPageToken: "tok-3" });

    await search({ jql: "project = CP", maxResults: 1, nextPageToken: "tok-2" });

    const query = vi.mocked(jiraGet).mock.calls[0][2] as Record<string, unknown>;
    expect(query.nextPageToken).toBe("tok-2");
  });

  it("AC-6288-S-4: last page of a token sequence reports isLast:true and no token", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [ISSUE], isLast: true });

    const parsed = parse(
      await search({ jql: "project = CP", maxResults: 1, nextPageToken: "tok-2" }),
    );

    expect(parsed.isLast).toBe(true);
    expect(parsed.nextPageToken).toBeUndefined();
  });

  it("AC-6288-S-5: isLast is derived when the server omits it", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({
      issues: [ISSUE],
      nextPageToken: "tok-2",
    });

    const parsed = parse(await search({ jql: "project = CP", maxResults: 1 }));

    expect(parsed.isLast).toBe(false);
    expect(parsed.nextPageToken).toBe("tok-2");
  });

  it("AC-6288-S-6: empty-string token is treated as absent", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [], total: 0 });

    const parsed = parse(await search({ jql: "project = CP", nextPageToken: "" }));

    const query = vi.mocked(jiraGet).mock.calls[0][2] as Record<string, unknown>;
    expect(query.nextPageToken).toBeUndefined();
    expect(parsed.nextPageToken).toBeUndefined();
    // CP-6291: isLast is always present, even for a single empty page.
    expect(parsed.isLast).toBe(true);
  });

  it("AC-6288-S-7: non-string nextPageToken is rejected before any Jira call", async () => {
    for (const bad of [123, true, { t: "x" }, ["a"]]) {
      const parsed = parse(await search({ jql: "project = CP", nextPageToken: bad }));
      expect(parsed.error).toMatch(/nextPageToken must be a string/);
    }
    expect(jiraGet).not.toHaveBeenCalled();
  });

  it("AC-6291-S-1: missing server total → no total key and no 命中 wording", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [ISSUE] });

    const result = await search({ jql: "project = CP", maxResults: 5 });
    const parsed = parse(result);
    const details = result.details as string;

    expect("total" in parsed).toBe(false);
    expect(parsed.total).toBeUndefined();
    expect(parsed.count).toBe(1);
    expect(parsed.isLast).toBe(true);
    expect(details).not.toMatch(/命中/);
    expect(details).not.toMatch(/\d+ 票.*命中/);
    expect(details).toMatch(/本次返回 1 票/);
    expect(details).toMatch(/服务端未提供总数/);
    expect(details.length).toBeLessThan(100);
  });

  it("AC-6291-S-2: server total is emitted verbatim (not the page length)", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({
      issues: [ISSUE],
      total: 137,
      nextPageToken: "tok-2",
      isLast: false,
    });

    const result = await search({ jql: "project = CP", maxResults: 5 });
    const parsed = parse(result);
    const details = result.details as string;

    expect(parsed.total).toBe(137);
    expect(parsed.count).toBe(1);
    expect(details).toMatch(/JQL 命中 137 票/);
    expect(details).toMatch(/本次返回 1 票/);
  });

  it("AC-6291-S-3: isLast is always boolean on success (single page and token page)", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [] });
    const single = parse(await search({ jql: "project = CP" }));
    expect(single.isLast).toBe(true);

    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [], nextPageToken: "tok-9" });
    const next = parse(await search({ jql: "project = CP" }));
    expect(next.isLast).toBe(false);
    expect(next.nextPageToken).toBe("tok-9");
  });
});
