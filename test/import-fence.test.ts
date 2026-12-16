import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/**
 * Review item 6: access.ts is the only ACL implementor, and the ban that says
 * so must hold for @inrupt/solid-client's SUBPATHS too — the same functions by
 * another specifier. Pattern as test/guardrails.test.ts: lint at a covered path.
 */

const eslint = new ESLint({ cwd: process.cwd() });

async function lint(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath, warnIgnored: false });
  return result?.messages ?? [];
}
const ruleIds = (msgs: Awaited<ReturnType<typeof lint>>) => msgs.map((m) => m.ruleId);
const fatals = (msgs: Awaited<ReturnType<typeof lint>>) => msgs.filter((m) => m.fatal).map((m) => m.message);

describe("the ACL import fence covers @inrupt/solid-client subpaths", () => {
  // Not belted public modules (lib/pod/read.ts, cached.ts): those already refuse
  // every @inrupt subpath through the boundary patterns, so they prove nothing here.
  it.each([
    ["access/universal", "setPublicAccess", "lib/pod/write.ts"],
    ["acp/acp", "getResourceInfoWithAcr", "lib/pod/save-entry.ts"],
    ["acl/agent", "setAgentResourceAccess", "lib/studio/trips.ts"],
    ["acl/class", "setPublicDefaultAccess", "hooks/studio/use-publish.ts"],
    ["acp/acp", "getResourceInfoWithAcr", "app/(public)/thing.tsx"],
  ])("rejects the %s subpath (%s) at %s", async (sub, name, path) => {
    const root = `import { universalAccess } from "@inrupt/solid-client";\nexport default universalAccess;\n`;
    expect(ruleIds(await lint(path, root)), "control: the root ban covers this path").toContain(
      "no-restricted-imports",
    );

    const msgs = await lint(path, `import { ${name} } from "@inrupt/solid-client/${sub}";\nexport default ${name};\n`);
    expect(fatals(msgs)).toEqual([]);
    expect(ruleIds(msgs)).toContain("no-restricted-imports");
  });

  it.each([
    ["access/universal", "setPublicAccess"],
    ["acp/acp", "getResourceInfoWithAcr"],
    ["acl/class", "setPublicDefaultAccess"],
  ])("still allows the %s subpath inside lib/pod/access.ts", async (sub, name) => {
    const msgs = await lint(
      "lib/pod/access.ts",
      `import { ${name} } from "@inrupt/solid-client/${sub}";\nexport default ${name};\n`,
    );
    expect(fatals(msgs)).toEqual([]);
    expect(ruleIds(msgs)).not.toContain("no-restricted-imports");
  });
});

// Here, not in guardrails.test.ts: that file sits at 997 of its 1000-line bound.
// Mirrors its save-entry rows (~L724): three public paths, relative, `.ts`.
describe.each([
  ["delete", "hooks/studio/use-delete.ts"],
  ["privacy-write", "hooks/studio/use-privacy-settings.ts"],
])("lib/pod/%s is fenced like lib/pod/write", (mod, studioHook) => {
  const importing = (spec: string) =>
    `import * as mod from "${spec}";\nexport default function T() { return <div>{String(mod)}</div>; }\n`;

  it.each([
    ["app/(public)/thing.tsx", `@/lib/pod/${mod}`],
    ["components/public/thing.tsx", `@/lib/pod/${mod}`],
    ["app/not-found.tsx", `@/lib/pod/${mod}`],
    ["components/public/thing.tsx", `../../lib/pod/${mod}`],
    ["app/(public)/trips/[slug]/page.tsx", `../../../../lib/pod/${mod}`],
    ["app/(public)/thing.tsx", `@/lib/pod/${mod}.ts`],
  ])("rejects %s importing %s", async (path, spec) => {
    const control = spec.replace(mod, "save-entry");
    expect(control, "control specifier must differ").not.toBe(spec);
    expect(ruleIds(await lint(path, importing(control))), "control: save-entry is fenced here").toContain(
      "no-restricted-imports",
    );

    const msgs = await lint(path, importing(spec));
    expect(fatals(msgs)).toEqual([]);
    const restricted = msgs.filter((m) => m.ruleId === "no-restricted-imports").map((m) => m.message);
    expect(restricted.join("\n")).toContain(spec);
  });

  it.each([
    ["app/(studio)/studio/page.tsx"],
    ["components/studio/trip-list/trip-list.tsx"],
    [studioHook],
  ])("allows %s to import it", async (path) => {
    const msgs = await lint(path, `import * as mod from "@/lib/pod/${mod}";\nexport default String(mod);\n`);
    expect(fatals(msgs)).toEqual([]);
    expect(ruleIds(msgs)).not.toContain("no-restricted-imports");
  });
});
