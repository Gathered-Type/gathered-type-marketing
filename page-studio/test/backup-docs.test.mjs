import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const documents = ["docs/self-hosting.md"];
if (process.env.BACKUP_TEST_RUNBOOK) documents.push(process.env.BACKUP_TEST_RUNBOOK);

for (const document of documents) {
  test(`fenced shell commands in ${document} parse in Bash`, () => {
    const lines = readFileSync(new URL(document, root), "utf8").split("\n");
    let fence;
    let shellBlocks = 0;
    for (const [index, line] of lines.entries()) {
      const match = /^( *)```(\w*)\s*$/.exec(line);
      if (!match) continue;
      if (!fence) {
        fence = { start: index + 1, indent: match[1].length, language: match[2] };
      } else if (!match[2]) {
        if (["bash", "sh", "shell"].includes(fence.language)) {
          const script = lines.slice(fence.start, index).map((text) => text.slice(fence.indent)).join("\n") + "\n";
          const result = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
          assert.ifError(result.error);
          assert.equal(result.status, 0, `${document}:${fence.start + 1}\n${result.stderr}`);
          shellBlocks++;
        }
        fence = undefined;
      }
    }
    assert.equal(fence, undefined, "Unclosed Markdown fence");
    assert.ok(shellBlocks > 0, "Expected at least one shell block");
  });
}
