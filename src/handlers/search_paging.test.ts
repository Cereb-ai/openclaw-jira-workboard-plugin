/**
 * search pagination tests — CP-6288 (0.8.0).
 *
 * Covers the token pass-through contract added on top of the 0.7.0 search:
 *   - a single-page query (no token in, no token out) keeps the exact
 *     0.7.0 envelope — same keys, same order;
 *   - a caller-supplied nextPageToken is forwarded to GET search/jql;
 *   - a server-returned nextPageToken / isLast is appended to the envelope;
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

function parse(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0].text);
}

describe("search pagination (CP-6288)", () => {
  beforeEach(() => {
    vi.mocked(jiraGet).mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("AC-6288-S-1: single-page query keeps the 0.7.0 envelope (keys + order)", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ issues: [ISSUE], total: 1, startAt: 0 });

    const parsed = parse(await search({ jql: "project = CP", maxResults: 1 }));

    expect(Object.keys(parsed)).toEqual([
      "ok",
      "method",
      "request",
      "total",
      "count",
      "issues",
    ]);
    expect(parsed.nextPageToken).toBeUndefined();
    expect(parsed.isLast).toBeUndefined();
    const query = vi.mocked(jiraGet).mock.calls[0][2] as Record<string, unknown>;
    expect(query.nextPageToken).toBeUndefined();
  });

  it("AC-6288-S-2: server nextPageToken / isLast:false are appended", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({
      issues: [ISSUE],
      nextPageToken: "tok-2",
      isLast: false,
    });

    const parsed = parse(await search({ jql: "project = CP", maxResults: 1 }));

    expect(parsed.nextPageToken).toBe("tok-2");
    expect(parsed.isLast).toBe(false);
    // extras are appended after the 0.7.0 fields, never interleaved.
    expect(Object.keys(parsed).slice(0, 6)).toEqual([
      "ok",
      "method",
      "request",
      "total",
      "count",
      "issues",
    ]);
    expect(parsed.count).toBe(1);
    // upstream without total → total falls back to this page's count (0.7.0 rule)
    expect(parsed.total).toBe(1);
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
    expect(parsed.isLast).toBeUndefined();
  });

  it("AC-6288-S-7: non-string nextPageToken is rejected before any Jira call", async () => {
    for (const bad of [123, true, { t: "x" }, ["a"]]) {
      const parsed = parse(await search({ jql: "project = CP", nextPageToken: bad }));
      expect(parsed.error).toMatch(/nextPageToken must be a string/);
    }
    expect(jiraGet).not.toHaveBeenCalled();
  });
});
