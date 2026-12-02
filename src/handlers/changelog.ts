/**
 * jira.changelog — read a ticket's change history (CP-6288, 0.8.0).
 *
 * Why this tool exists: weekly-report automation (doc 2026-12-02-oRqFimdGDG
 * · R13) needs ticket time-in-status, which requires the changelog. 0.7.0
 * had no way to read it (jira_get deliberately does not expand changelog).
 *
 * Data sources (verified upstream by the planner, 2026-12-02):
 *   1. GET issue/{key}?expand=changelog → `changelog.histories` — in
 *      practice the full history (CP-6267 = 9, CP-6285 = 2), but the
 *      endpoint documents a default page size, so we still verify against
 *      `changelog.total` and continue below when it is short.
 *   2. GET issue/{key}/changelog?startAt&maxResults — this endpoint returns
 *      `values` (NOT `histories`) and caps maxResults at 100. Used only
 *      for the continuation pages; `values` are mapped onto the same
 *      history shape.
 *
 * Output (stable contract):
 *   {ok, method: "changelog", request: {issueIdOrKey}, total, count, histories[]}
 *   histories[] = {id, created, author: {displayName, accountId},
 *                  items: [{field, fieldtype, fieldId, fromString, toString}]}
 *   Noise (self / avatarUrls / expandable) is stripped.
 *
 * Optional startAt / maxResults window the *returned* histories
 * (client-side slice, startAt default 0). `total` always stays the
 * server-reported total so a caller can tell whether more remain
 * (count < total).
 */
import { loadConfig } from "../auth.js";
import { jiraGet, JiraHttpError } from "../http.js";
import { textResult } from "../dispatch.js";
import { normalizeId, normalizeInt } from "../normalize.js";
import type { ToolResult } from "../types.js";

/** Dedicated changelog endpoint page cap (verified upstream: 100). */
const CHANGELOG_PAGE_SIZE = 100;

/** Hard stop for the continuation loop (defensive, never hit in practice). */
const MAX_PAGES = 50;

interface RawHistory {
  id?: string;
  created?: string;
  author?: { displayName?: string; accountId?: string } | null;
  items?: unknown[];
}

export async function changelog(args: Record<string, unknown>): Promise<ToolResult> {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (err) {
    return textResult(
      { error: errorMessage(err) },
      "jira_changelog 失败: 配置加载错误",
    );
  }

  // CP-3751: issueIdOrKey accepts string | number → normalized to string.
  const idNorm = normalizeId(args.issueIdOrKey, "issueIdOrKey");
  if (!idNorm.ok) {
    return textResult(
      { error: idNorm.error },
      "jira_changelog 失败: 缺少 issueIdOrKey",
    );
  }
  const issueIdOrKey = idNorm.value;

  // CP-3751: pagination params accept number | numeric string.
  let startAt = 0;
  if (args.startAt !== undefined && args.startAt !== null) {
    const norm = normalizeInt(args.startAt, "startAt", { min: 0 });
    if (!norm.ok) {
      return textResult({ error: norm.error }, "jira_changelog 失败: startAt 非法");
    }
    startAt = norm.value;
  }
  let maxResults: number | undefined;
  if (args.maxResults !== undefined && args.maxResults !== null) {
    const norm = normalizeInt(args.maxResults, "maxResults", { min: 1 });
    if (!norm.ok) {
      return textResult({ error: norm.error }, "jira_changelog 失败: maxResults 非法");
    }
    maxResults = norm.value;
  }

  try {
    // 1) Primary fetch: issue?expand=changelog. `fields=summary` keeps the
    //    payload small — we only care about the changelog sub-resource.
    const data = (await jiraGet(cfg, `issue/${issueIdOrKey}`, {
      expand: "changelog",
      fields: "summary",
    })) as {
      changelog?: {
        histories?: RawHistory[];
        total?: number;
        maxResults?: number;
        startAt?: number;
      };
    };

    const chunk = data?.changelog ?? {};
    const raw: RawHistory[] = Array.isArray(chunk.histories) ? [...chunk.histories] : [];
    const total = typeof chunk.total === "number" ? chunk.total : raw.length;

    // 2) Continue when the embedded changelog came back short (page cap).
    let pages = 0;
    while (raw.length < total && pages < MAX_PAGES) {
      pages += 1;
      const page = (await jiraGet(cfg, `issue/${issueIdOrKey}/changelog`, {
        startAt: raw.length,
        maxResults: CHANGELOG_PAGE_SIZE,
      })) as {
        values?: RawHistory[];
        total?: number;
        isLast?: boolean;
      };
      const values = Array.isArray(page?.values) ? page.values : [];
      if (values.length === 0) break;
      const seen = new Set(raw.map((h) => h.id));
      for (const h of values) {
        if (h.id && seen.has(h.id)) continue;
        raw.push(h);
        if (h.id) seen.add(h.id);
      }
      if (page?.isLast === true) break;
    }

    const all = raw.map((h) => ({
      id: h.id,
      created: h.created,
      author: {
        displayName: h.author?.displayName,
        accountId: h.author?.accountId,
      },
      items: (Array.isArray(h.items) ? h.items : []).map((item) => {
        const i = item as {
          field?: string;
          fieldtype?: string;
          fieldId?: string;
          fromString?: string | null;
          toString?: string | null;
        };
        return {
          field: i.field,
          fieldtype: i.fieldtype,
          fieldId: i.fieldId,
          fromString: i.fromString,
          toString: i.toString,
        };
      }),
    }));

    const windowed =
      maxResults === undefined
        ? all.slice(startAt)
        : all.slice(startAt, startAt + maxResults);

    return textResult(
      {
        ok: true,
        method: "changelog",
        request: { issueIdOrKey },
        total,
        count: windowed.length,
        histories: windowed,
      },
      changelogDetailsSummary(issueIdOrKey, windowed.length, total),
    );
  } catch (err) {
    if (err instanceof JiraHttpError) {
      return textResult(
        { error: `jira.changelog failed: ${err.message}` },
        `jira_changelog 失败: HTTP ${err.status} ${err.statusText}`,
      );
    }
    return textResult(
      { error: `jira.changelog failed: ${errorMessage(err)}` },
      `jira_changelog 失败: ${errorMessage(err)}`,
    );
  }
}

function changelogDetailsSummary(key: string, returned: number, total: number): string {
  return `成功获取 ${key} changelog: ${returned}/${total} 条历史`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
