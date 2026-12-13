import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadIvrMenuTree, ScriptedIvrSession } from "../src/ivr/menu-tree.js";

const fixture = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/sample-ivr-tree.json",
);

describe("ScriptedIvrSession", () => {
  it("walks configurable menu tree on digits", async () => {
    const tree = await loadIvrMenuTree(fixture);
    const session = new ScriptedIvrSession(tree);
    expect(session.current().id).toBe("root");
    expect(session.applyDigits("1").id).toBe("balance");
    expect(session.applyDigits("9").id).toBe("root");
    expect(session.applyDigits("2").id).toBe("transfers");
    expect(session.applyDigits("1").terminal).toBe(true);
  });
});
