/**
 * changelog handler tests — CP-6288 (0.8.0).
 *
 * Covers:
 *   - shape mapping: issue?expand=changelog → {id, created, author, items}
 *     with noise (self / avatarUrls / expandable / from / to) stripped;
 *   - continuation merge: embedded histories shorter than total → follow-up
 *     issue/{key}/changelog pages (values → histories), de-duplicated by id;
 *   - missing issueIdOrKey → error envelope, zero Jira calls;
 *   - optional startAt / maxResults window (count < total when windowed);
 *   - numeric issue id accepted (CP-3751 normalization);
 *   - HTTP error surfaces as an error envelope.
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
import { changelog } from "../handlers/changelog.js";

function history(id: string, from: string, to: string) {
  return {
    id,
    author: {
      displayName: "张三",
      accountId: "712020:abc",
      self: "https://example.atlassian.com/rest/api/3/user?accountId=712020:abc",
      avatarUrls: { "48x48": "https://example.atlassian.com/avatar.png" },
    },
    created: "2026-12-01T12:00:00.000+0800",
    self: `https://example.atlassian.com/rest/api/3/issue/29799/changelog/${id}`,
    expandable: { items: `.../${id}/changelog/expand` },
    items: [
      {
        field: "status",
        fieldtype: "jira",
        fieldId: "status",
        from: "10000",
        fromString: from,
        to: "3",
        toString: to,
      },
    ],
  };
}

function parse(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0].text);
}

describe("changelog (CP-6288)", () => {
  beforeEach(() => {
    vi.mocked(jiraGet).mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("AC-6288-C-1: maps the embedded changelog to the stable shape (noise stripped)", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({
      changelog: {
        total: 2,
        maxResults: 100,
        startAt: 0,
        histories: [
          history("1", "To Do", "In Progress"),
          history("2", "In Progress", "complete"),
        ],
      },
    });

    const parsed = parse(await changelog({ issueIdOrKey: "CP-6285" }));

    expect(Object.keys(parsed)).toEqual([
      "ok",
      "method",
      "request",
      "total",
      "count",
      "histories",
    ]);
    expect(parsed.ok).toBe(true);
    expect(parsed.method).toBe("changelog");
    expect(parsed.request).toEqual({ issueIdOrKey: "CP-6285" });
    expect(parsed.total).toBe(2);
    expect(parsed.count).toBe(2);
    const histories = parsed.histories as Record<string, unknown>[];
    expect(histories).toHaveLength(2);
    expect(Object.keys(histories[0])).toEqual(["id", "created", "author", "items"]);
    expect(histories[0].author).toEqual({
      displayName: "张三",
      accountId: "712020:abc",
    });
    const item = (histories[0].items as Record<string, unknown>[])[0];
    expect(Object.keys(item)).toEqual([
      "field",
      "fieldtype",
      "fieldId",
      "fromString",
      "toString",
    ]);
    expect(item).toEqual({
      field: "status",
      fieldtype: "jira",
      fieldId: "status",
      fromString: "To Do",
      toString: "In Progress",
    });
    // noise must not leak anywhere in the envelope
    expect(jsonView(parsed)).not.toMatch(/avatarUrls|expandable|"self"/);

    const [, callPath, callQuery] = vi.mocked(jiraGet).mock.calls[0];
    expect(callPath).toContain("issue/CP-6285");
    expect((callQuery as Record<string, unknown>).expand).toBe("changelog");
    expect(jiraGet).toHaveBeenCalledTimes(1);
  });

  it("AC-6288-C-2: continues with issue/{key}/changelog pages until total is reached", async () => {
    const first = [history("1", "a", "b"), history("2", "b", "c")];
    const rest = [
      history("3", "c", "d"),
      history("4", "d", "e"),
      history("5", "e", "f"),
      history("6", "f", "g"),
      history("7", "g", "h"),
      history("8", "h", "i"),
      history("9", "i", "j"),
    ];
    vi.mocked(jiraGet)
      .mockResolvedValueOnce({ changelog: { total: 9, histories: first } })
      // mimic a server that repeats one id at the page boundary
      .mockResolvedValueOnce({ total: 9, isLast: true, values: [first[1], ...rest] });

    const parsed = parse(await changelog({ issueIdOrKey: "CP-6267" }));

    expect(parsed.total).toBe(9);
    expect(parsed.count).toBe(9);
    const ids = (parsed.histories as { id: string }[]).map((h) => h.id);
    expect(ids).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);

    expect(jiraGet).toHaveBeenCalledTimes(2);
    const [, pagePath, pageQuery] = vi.mocked(jiraGet).mock.calls[1];
    expect(pagePath).toContain("issue/CP-6267/changelog");
    expect(pageQuery).toEqual({ startAt: 2, maxResults: 100 });
  });

  it("AC-6288-C-3: missing issueIdOrKey is rejected with zero Jira calls", async () => {
    const parsed = parse(await changelog({}));
    expect(parsed.error).toMatch(/issueIdOrKey/);
    expect(jiraGet).not.toHaveBeenCalled();
  });

  it("AC-6288-C-4: startAt / maxResults window the returned histories", async () => {
    const histories = Array.from({ length: 9 }, (_, i) =>
      history(String(i + 1), "a", "b"),
    );
    vi.mocked(jiraGet).mockResolvedValueOnce({ changelog: { total: 9, histories } });

    const parsed = parse(
      await changelog({ issueIdOrKey: "CP-6267", startAt: 2, maxResults: 3 }),
    );

    expect(parsed.total).toBe(9);
    expect(parsed.count).toBe(3);
    expect((parsed.histories as { id: string }[]).map((h) => h.id)).toEqual([
      "3",
      "4",
      "5",
    ]);
  });

  it("AC-6288-C-5: numeric issue id is accepted (CP-3751 normalization)", async () => {
    vi.mocked(jiraGet).mockResolvedValueOnce({ changelog: { total: 0, histories: [] } });

    const parsed = parse(await changelog({ issueIdOrKey: 29799 }));

    expect(parsed.ok).toBe(true);
    expect(parsed.request).toEqual({ issueIdOrKey: "29799" });
    expect(vi.mocked(jiraGet).mock.calls[0][1]).toContain("issue/29799");
  });

  it("AC-6288-C-6: invalid startAt / maxResults are rejected", async () => {
    const badStart = parse(await changelog({ issueIdOrKey: "CP-1", startAt: -1 }));
    expect(badStart.error).toMatch(/startAt/);
    const badMax = parse(await changelog({ issueIdOrKey: "CP-1", maxResults: 0 }));
    expect(badMax.error).toMatch(/maxResults/);
    expect(jiraGet).not.toHaveBeenCalled();
  });

  it("AC-6288-C-7: HTTP error surfaces as an error envelope", async () => {
    const { JiraHttpError } = await import("../http.js");
    vi.mocked(jiraGet).mockRejectedValueOnce(
      new JiraHttpError(404, "Not Found", "no issue"),
    );
    const parsed = parse(await changelog({ issueIdOrKey: "CP-404" }));
    expect(parsed.error).toMatch(/jira\.changelog failed/);
    expect(parsed.error).toMatch(/HTTP 404/);
  });
});

/** JSON view of the envelope — lets us assert no stripped key leaked. */
function jsonView(parsed: unknown): string {
  return JSON.stringify(parsed);
}
