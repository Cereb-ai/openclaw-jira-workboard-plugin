/**
 * CP-6288 (0.8.0) — schema-layer checks for the new surface.
 *
 * The handler tests prove behaviour; this file proves the compiled tool
 * registration + schemas a model actually sees:
 *   - jira_changelog is in the registry (dist/index.js loads fine);
 *   - jira_search declares nextPageToken (string only);
 *   - jira_changelog accepts string | number id + pagination params.
 */
import { describe, it, expect } from "vitest";
import { Value } from "typebox/value";
import plugin from "./index.js";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";

const metadata = getToolPluginMetadata(plugin);
if (!metadata) throw new Error("plugin metadata not found");

const byName = new Map<string, { parameters: unknown }>();
for (const t of metadata.tools) {
  byName.set(t.name, { parameters: t.parameters });
}

function accepts(tool: string, params: unknown): boolean {
  const spec = byName.get(tool);
  if (!spec) throw new Error(`unknown tool: ${tool}`);
  return Value.Check(spec.parameters as never, params);
}

describe("CP-6288 — jira_changelog registration + pagination schema", () => {
  it("AC-6288-S-8: jira_changelog is registered and the registry has 15 tools", () => {
    expect(metadata.tools.length).toBe(15);
    expect(byName.has("jira_changelog")).toBe(true);
    expect(metadata.tools.map((t) => t.name)).toContain("jira_changelog");
  });

  it("AC-6288-S-9: jira_changelog schema accepts string | number id + paging", () => {
    expect(accepts("jira_changelog", { issueIdOrKey: "CP-6285" })).toBe(true);
    expect(accepts("jira_changelog", { issueIdOrKey: 29799 })).toBe(true);
    expect(
      accepts("jira_changelog", {
        issueIdOrKey: "CP-6285",
        startAt: 0,
        maxResults: "100",
      }),
    ).toBe(true);
    expect(accepts("jira_changelog", { issueIdOrKey: "CP-6285", maxResults: 100 })).toBe(true);
    // id-class stays strict about objects
    expect(accepts("jira_changelog", { issueIdOrKey: { key: "CP-1" } })).toBe(false);
  });

  it("AC-6288-S-10: jira_search declares nextPageToken as an optional string", () => {
    expect(accepts("jira_search", { jql: "project = CP" })).toBe(true);
    expect(
      accepts("jira_search", { jql: "project = CP", nextPageToken: "tok-2" }),
    ).toBe(true);
    expect(accepts("jira_search", { jql: "project = CP", nextPageToken: 123 })).toBe(false);
    expect(accepts("jira_search", { jql: "project = CP", nextPageToken: true })).toBe(false);
  });
});
