/**
 * CP-6662 — config.cloudId SecretRef support.
 *
 * The plugin manifest must declare `cloudId` as a secretInputs path AND
 * widen both the manifest configSchema and the defineToolPlugin runtime
 * configSchema to accept a plain string or an OpenClaw SecretRef object
 * ({source, provider, id}). Invalid values (numbers, missing fields, bad
 * source, extra properties) must still be rejected; other config fields
 * and tool parameter schemas stay unchanged.
 */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "typebox/value";
import plugin from "./index.js";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";

const metadata = getToolPluginMetadata(plugin);
if (!metadata) throw new Error("plugin metadata not found");

const manifestPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../openclaw.plugin.json",
);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
  configSchema: Record<string, unknown>;
  configContracts?: {
    secretInputs?: {
      paths?: Array<{ path: string; expected?: string }>;
    };
  };
};

const runtimeConfigSchema = metadata.configSchema as unknown;
const manifestConfigSchema = manifest.configSchema as unknown;

function acceptsConfig(schema: unknown, value: unknown): boolean {
  return Value.Check(schema as never, value);
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const validSecretRef = { source: "env", provider: "default", id: "JIRA_CLOUD_ID" };

describe("CP-6662 — manifest configContracts.secretInputs", () => {
  it("declares cloudId as a string secret input path", () => {
    expect(manifest.configContracts?.secretInputs?.paths).toEqual([
      { path: "cloudId", expected: "string" },
    ]);
  });
});

describe("CP-6662 — configSchema cloudId accepts string or SecretRef", () => {
  const schemas = [
    ["runtime configSchema", runtimeConfigSchema],
    ["manifest configSchema", manifestConfigSchema],
  ] as const;

  for (const [label, schema] of schemas) {
    it(`${label}: plain string and valid SecretRef objects pass`, () => {
      const accepted = [
        "b1a2c3d4-0000-0000-0000-000000000000",
        validSecretRef,
        { source: "file", provider: "mounted-json", id: "/jira/cloudId" },
        { source: "exec", provider: "vault", id: "jira/cloudId" },
        { source: "store", provider: "default", id: "JIRA_CLOUD_ID" },
      ];
      for (const cloudId of accepted) {
        expect(acceptsConfig(schema, { cloudId }), JSON.stringify(cloudId)).toBe(true);
      }
      // cloudId remains optional
      expect(acceptsConfig(schema, {})).toBe(true);
      // A full config mixing string fields with a SecretRef cloudId still passes
      expect(
        acceptsConfig(schema, {
          atstToken: "token",
          cloudId: validSecretRef,
          proxy: "http://proxy.example.com:8080",
        }),
      ).toBe(true);
    });

    it(`${label}: invalid cloudId values are rejected`, () => {
      const rejected = [
        123,
        true,
        null,
        [],
        {},
        { source: "env", provider: "default" }, // missing id
        { source: "env", id: "JIRA_CLOUD_ID" }, // missing provider
        { provider: "default", id: "JIRA_CLOUD_ID" }, // missing source
        { source: "vault", provider: "default", id: "JIRA_CLOUD_ID" }, // unsupported source
        { ...validSecretRef, extra: true }, // additional property
        { ...validSecretRef, id: 42 }, // wrong id type
        { ...validSecretRef, provider: 42 }, // wrong provider type
      ];
      for (const cloudId of rejected) {
        expect(acceptsConfig(schema, { cloudId }), JSON.stringify(cloudId)).toBe(false);
      }
    });
  }

  it("runtime and manifest schemas agree on cloudId", () => {
    const runtimeProps =
      (runtimeConfigSchema as { properties?: Record<string, unknown> }).properties ?? {};
    const manifestProps = manifest.configSchema.properties as Record<string, unknown>;
    expect(plain(runtimeProps.cloudId)).toEqual(plain(manifestProps.cloudId));
  });

  it("other config properties remain unchanged (plain strings, cloudId-only relaxation)", () => {
    const runtimeProps =
      (runtimeConfigSchema as { properties?: Record<string, unknown> }).properties ?? {};
    expect(Object.keys(runtimeProps).sort()).toEqual(["atstToken", "cloudId", "proxy"]);
    expect(plain(runtimeProps.atstToken)).toEqual(plain((manifest.configSchema.properties as Record<string, unknown>).atstToken));
    expect(plain(runtimeProps.proxy)).toEqual(plain((manifest.configSchema.properties as Record<string, unknown>).proxy));
    expect(acceptsConfig(runtimeConfigSchema, { atstToken: 123 })).toBe(false);
    expect(acceptsConfig(runtimeConfigSchema, { proxy: 123 })).toBe(false);
  });
});
