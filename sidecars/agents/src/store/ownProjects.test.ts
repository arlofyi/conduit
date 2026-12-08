import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDb, type Db } from "./db";
import { ensureDirectChats, listDirectChats } from "./directChats";
import { addProject, getProject, listProjects, projectAt, removeProject, syncProjects, updateProject } from "./projects";
import { createRoom, listRoomMembers } from "./rooms";

let db: Db;

const conduitProject = (id: string, name: string) => ({
  id,
  name,
  path: `/${id}`,
  color: "#c4906c",
  activity: { projectId: id, status: "idle" as const, sessions: [] },
  sessions: [],
});

const handles = () => listProjects(db).map((project) => project.handle);

beforeEach(() => {
  db = openMemoryDb();
  syncProjects(db, [conduitProject("p1", "arlo"), conduitProject("p2", "lavvo")]);
});

describe("adding a project here", () => {
  it("makes a project of Rooms' own, after Conduit's, with a handle from its name", () => {
    const project = addProject(db, "/code/Milega.pk", "Milega.pk");

    expect(project).toMatchObject({ kind: "project", source: "rooms", handle: "milega-pk", repoPath: "/code/Milega.pk" });
    expect(handles()).toEqual(["arlo", "lavvo", "milega-pk"]);
  });

  it("gives it another handle when the name is taken", () => {
    expect(addProject(db, "/elsewhere/arlo", "arlo").handle).toBe("arlo-2");
  });

  it("lists its room at once, because adding it was the adding", () => {
    const project = addProject(db, "/code/orbit", "orbit");
    ensureDirectChats(db);

    const room = listDirectChats(db).find((chat) => chat.projectId === project.id);
    expect(room?.addedAt).not.toBeNull();
  });

  it("stays after Conduit's projects however many Conduit gains", () => {
    addProject(db, "/code/orbit", "orbit");
    syncProjects(db, [conduitProject("p1", "arlo"), conduitProject("p2", "lavvo"), conduitProject("p3", "hash")]);

    expect(handles()).toEqual(["arlo", "lavvo", "hash", "orbit"]);
  });

  it("is found by its folder", () => {
    const project = addProject(db, "/code/orbit", "orbit");

    expect(projectAt(db, "/code/orbit")?.id).toBe(project.id);
    expect(projectAt(db, "/code/other")).toBeNull();
  });
});

describe("a sync with Conduit", () => {
  it("hides a project Conduit dropped, and leaves the ones added here alone", () => {
    addProject(db, "/code/orbit", "orbit");
    syncProjects(db, [conduitProject("p1", "arlo")]);

    expect(handles()).toEqual(["arlo", "orbit"]);
  });
});

describe("renaming and removing", () => {
  it("renames a project added here and keeps its handle", () => {
    const project = addProject(db, "/code/orbit", "orbit");
    updateProject(db, project.id, { name: "Orbit Web" });

    expect(getProject(db, project.id)).toMatchObject({ displayName: "Orbit Web", handle: "orbit" });
  });

  it("keeps a new name and color on a project mirrored from Conduit through the next sync", () => {
    updateProject(db, "p1", { name: "Arlo Web" });
    updateProject(db, "p1", { color: "#93ad7c" });
    syncProjects(db, [conduitProject("p1", "arlo"), conduitProject("p2", "lavvo")]);

    expect(getProject(db, "p1")).toMatchObject({ displayName: "Arlo Web", color: "#93ad7c", handle: "arlo" });
  });

  it("keeps a project mirrored from Conduit removed, until its folder is added again", () => {
    expect(removeProject(db, "p1")).toBe(true);
    syncProjects(db, [conduitProject("p1", "arlo"), conduitProject("p2", "lavvo")]);
    expect(handles()).toEqual(["lavvo"]);

    expect(addProject(db, "/p1", "arlo")).toMatchObject({ id: "p1", handle: "arlo" });
    syncProjects(db, [conduitProject("p2", "lavvo")]);
    expect(handles()).toContain("arlo");
  });

  it("takes a removed project out of the list and every room, and frees its handle", () => {
    const project = addProject(db, "/code/orbit", "orbit");
    const room = createRoom(db, "launch", ["p1", project.id]);

    expect(removeProject(db, project.id)).toBe(true);
    expect(handles()).toEqual(["arlo", "lavvo"]);
    expect(listRoomMembers(db, room.id).map((member) => member.id)).toEqual(["p1"]);
    expect(addProject(db, "/elsewhere/orbit", "orbit").handle).toBe("orbit");
  });

  it("brings a removed project back as itself when its folder is added again", () => {
    const project = addProject(db, "/code/orbit", "orbit");
    removeProject(db, project.id);

    const back = addProject(db, "/code/orbit", "Orbit");
    expect(back).toMatchObject({ id: project.id, displayName: "Orbit", handle: "orbit" });
  });
});
