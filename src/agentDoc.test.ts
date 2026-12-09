import { describe, expect, it } from "vitest";
import {
  TRUNCATED_MARK,
  backdropCloses,
  docBody,
  isTruncated,
  kindOfSection,
  mcpRowDetail,
  saveVerdict,
} from "./agentDoc";

const sections = [
  {
    id: "memory",
    items: [
      { name: "MEMORY.md", body: "remembered" },
      { name: "USER.md", body: "inferred" },
    ],
  },
  {
    id: "skills",
    items: [
      { name: "Find My", key: "findmy", body: "skill text" },
      { name: "MEMORY.md", key: "MEMORY.md", body: "a skill with a memory's name" },
      { name: "no body", key: "bare", body: null },
    ],
  },
  { id: "mcp", items: [{ name: "srv" }] },
];

describe("docBody", () => {
  it("finds a memory document by file name and a skill by its key", () => {
    expect(docBody(sections, "memory", "USER.md")).toBe("inferred");
    expect(docBody(sections, "skill", "findmy")).toBe("skill text");
  });

  it("never crosses kinds, even when the names collide", () => {
    expect(docBody(sections, "memory", "MEMORY.md")).toBe("remembered");
    expect(docBody(sections, "skill", "MEMORY.md")).toBe("a skill with a memory's name");
    // A skill is addressed by its key, not the name it shows.
    expect(docBody(sections, "skill", "Find My")).toBeNull();
  });

  it("is null for a document the read does not list, or lists with no text", () => {
    expect(docBody(sections, "memory", "SOUL.md")).toBeNull();
    expect(docBody(sections, "skill", "bare")).toBeNull();
    expect(docBody(undefined, "memory", "MEMORY.md")).toBeNull();
  });
});

describe("saveVerdict", () => {
  it("saves only when the file still reads as it did when opened", () => {
    expect(saveVerdict("a", "a")).toBe("save");
    expect(saveVerdict("a", "a\nthe agent added this")).toBe("changed");
    expect(saveVerdict("a", null)).toBe("changed");
  });
});

describe("isTruncated / kindOfSection", () => {
  it("knows a cut-short preview by Rust's mark", () => {
    expect(isTruncated(`long text\n\n${TRUNCATED_MARK}`)).toBe(true);
    expect(isTruncated("whole text")).toBe(false);
  });

  it("treats only the skills section as skills", () => {
    expect(kindOfSection("skills")).toBe("skill");
    expect(kindOfSection("memory")).toBe("memory");
  });
});

describe("backdropCloses", () => {
  it("needs the press to begin on the backdrop and nothing unsaved", () => {
    expect(backdropCloses(true, false)).toBe(true);
    // A selection dragged out of the box: the click lands on the backdrop, the press did not.
    expect(backdropCloses(false, false)).toBe(false);
    expect(backdropCloses(true, true)).toBe(false);
  });
});

describe("mcpRowDetail", () => {
  it("never shows a connected service's address, which carries its key", () => {
    const row = mcpRowDetail({
      serviceId: "sentry",
      transport: "http",
      url: "http://127.0.0.1:8559/api/mcp/sentry?key=SECRET",
    });
    expect(row).toBe("connected service");
    expect(row).not.toContain("SECRET");
  });

  it("shows an ordinary server's address or command", () => {
    expect(mcpRowDetail({ transport: "http", url: "https://mcp.example.com" })).toBe(
      "https://mcp.example.com",
    );
    expect(mcpRowDetail({ transport: "http" })).toBe("http");
    expect(mcpRowDetail({ transport: "stdio", command: "npx thing" })).toBe("npx thing");
    expect(mcpRowDetail({})).toBe("stdio");
  });
});
