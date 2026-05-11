import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseFrontmatter } from "../src/discover/frontmatter.ts";

describe("parseFrontmatter", () => {
  it("parses valid frontmatter with multiple fields", () => {
    const content = `---
name: test-agent
description: A test agent
model: claude-sonnet-4
---
Body text here.`;

    const { frontmatter, body } = parseFrontmatter(content);
    assert.equal(frontmatter["name"], "test-agent");
    assert.equal(frontmatter["description"], "A test agent");
    assert.equal(frontmatter["model"], "claude-sonnet-4");
    assert.equal(body, "Body text here.");
  });

  it("returns empty frontmatter for content without ---", () => {
    const content = "No frontmatter here.\nJust plain text.";
    const { frontmatter, body } = parseFrontmatter(content);
    assert.deepEqual(frontmatter, {});
    assert.equal(body, content);
  });

  it("returns empty frontmatter when closing --- is missing", () => {
    const content = `---
name: orphaned
description: no closing delimiter`;

    const { frontmatter, body } = parseFrontmatter(content);
    assert.deepEqual(frontmatter, {});
    assert.equal(body, content);
  });

  it("strips double quotes from values", () => {
    const content = `---
name: "quoted-name"
description: "quoted description"
---
Body.`;

    const { frontmatter } = parseFrontmatter(content);
    assert.equal(frontmatter["name"], "quoted-name");
    assert.equal(frontmatter["description"], "quoted description");
  });

  it("strips single quotes from values", () => {
    const content = `---
name: 'single-quoted'
---
Body.`;

    const { frontmatter } = parseFrontmatter(content);
    assert.equal(frontmatter["name"], "single-quoted");
  });

  it("returns body after frontmatter, trimmed", () => {
    const content = `---
name: agent
---

  Body with leading whitespace.
`;

    const { body } = parseFrontmatter(content);
    assert.equal(body, "Body with leading whitespace.");
  });

  it("returns empty body when no content follows frontmatter", () => {
    const content = `---
name: agent
---`;

    const { body } = parseFrontmatter(content);
    assert.equal(body, "");
  });

  it("handles CRLF line endings", () => {
    const content = "---\r\nname: agent\r\n---\r\nBody.";
    const { frontmatter, body } = parseFrontmatter(content);
    assert.equal(frontmatter["name"], "agent");
    assert.equal(body, "Body.");
  });
});
