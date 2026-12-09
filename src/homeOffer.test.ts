import { describe, expect, it } from "vitest";
import { projectOfSavedPath, projectToOffer } from "./homeOffer";
import { parseRoute } from "./router/routes";

const A = { id: "a", name: "Alpha" };
const B = { id: "b", name: "Beta" };

describe("projectToOffer", () => {
  it("offers the project last shown when this window still lists it", () => {
    expect(projectToOffer("b", [A, B])).toEqual(B);
  });

  it("never guesses the first project when the memory names nothing visible", () => {
    expect(projectToOffer(null, [A, B])).toBeNull();
    expect(projectToOffer("gone", [A, B])).toBeNull();
  });

  it("offers the only project there is", () => {
    expect(projectToOffer(null, [A])).toEqual(A);
  });

  it("offers nothing with no projects", () => {
    expect(projectToOffer("a", [])).toBeNull();
  });
});

describe("projectOfSavedPath", () => {
  it("reads the project out of a remembered project route, whatever its mode", () => {
    expect(projectOfSavedPath("/project/p1/s/x", parseRoute)).toBe("p1");
    expect(projectOfSavedPath("/project/p1/board", parseRoute)).toBe("p1");
  });

  it("reads nothing from no memory or from a route that is not a project", () => {
    expect(projectOfSavedPath(null, parseRoute)).toBeNull();
    expect(projectOfSavedPath("/now", parseRoute)).toBeNull();
    expect(projectOfSavedPath("garbage", parseRoute)).toBeNull();
  });
});
