import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as s from "../../../drizzle/construction";
import type { AccessContext } from "../../core/policy";
import { saveTaskWorkCrews } from "./service";
import { readCmmsWorkTeams } from "../cmms-integration/references";

const mocks = vi.hoisted(() => ({
  database: vi.fn(),
  canAccess: vi.fn(),
  assertAccess: vi.fn(),
  audit: vi.fn(),
  touch: vi.fn(),
}));
vi.mock("../../core/database", () => ({ database: mocks.database }));
vi.mock("../../core/policy", () => ({
  canAccess: mocks.canAccess,
  assertConstructionAccess: mocks.assertAccess,
}));
vi.mock("../../core/idempotency", () => ({
  once: (
    _tx: unknown,
    _actor: number,
    _operation: string,
    _key: string,
    _input: unknown,
    run: () => unknown
  ) => run(),
}));
vi.mock("../../core/audit", () => ({ recordChange: mocks.audit }));
vi.mock("../gantt/studio-state", () => ({
  touchGanttStudioStates: mocks.touch,
}));
vi.mock("../cmms-integration/references", () => ({
  readCmmsWorkTeams: vi.fn(),
}));

const actor = { user: { id: 8 } } as AccessContext;
const dialect = new MySqlDialect();
function fixture({ projectStatus = "active", foreign = false } = {}) {
  const task = {
    id: 20,
    projectId: foreign ? 9 : 7,
    version: 3,
    name: "مهمة",
    workCrews: null,
  };
  const writes = vi.fn();
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: Parameters<typeof dialect.sqlToQuery>[0]) => ({
          for: async () => {
            if (table === s.constructionProjects)
              return [{ id: 7, status: projectStatus }];
            const { params } = dialect.sqlToQuery(condition);
            return task.id === params[0] && task.projectId === params[1]
              ? [task]
              : [];
          },
        }),
      }),
    }),
    update: () => ({
      set: (data: unknown) => ({ where: async () => writes(data) }),
    }),
  };
  mocks.database.mockResolvedValue({
    transaction: (run: (tx: unknown) => unknown) => run(tx),
  });
  return writes;
}
function input() {
  return {
    key: crypto.randomUUID(),
    projectId: 7,
    taskId: 20,
    version: 3,
    workCrews: [{ teamId: 1, memberIds: [11] }],
  };
}
describe("Save task work crews", () => {
  beforeEach(() => {
    mocks.canAccess.mockReturnValue(true);
    mocks.assertAccess.mockResolvedValue(undefined);
    vi.mocked(readCmmsWorkTeams).mockResolvedValue([
      { id: 1, name: "سباكة", members: [{ id: 11, name: "عامل" }] },
    ]);
  });
  afterEach(() => vi.resetAllMocks());
  it("saves the task assignment and audit through the existing project guard", async () => {
    const writes = fixture();
    await expect(saveTaskWorkCrews(input(), actor)).resolves.toEqual({
      id: 20,
    });
    expect(mocks.assertAccess).toHaveBeenCalledWith(
      actor,
      7,
      expect.anything()
    );
    expect(writes).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 4,
        workCrews: [
          { teamId: 1, teamName: "سباكة", members: [{ id: 11, name: "عامل" }] },
        ],
      })
    );
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.touch).toHaveBeenCalledOnce();
  });
  it("denies a role without task management permission", async () => {
    const writes = fixture();
    mocks.canAccess.mockReturnValue(false);
    await expect(saveTaskWorkCrews(input(), actor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(writes).not.toHaveBeenCalled();
    expect(readCmmsWorkTeams).not.toHaveBeenCalled();
  });
  it("denies an inaccessible project before reading its workers", async () => {
    const writes = fixture();
    mocks.assertAccess.mockRejectedValue(new Error("Access denied"));
    await expect(saveTaskWorkCrews(input(), actor)).rejects.toThrow(
      "Access denied"
    );
    expect(writes).not.toHaveBeenCalled();
    expect(readCmmsWorkTeams).not.toHaveBeenCalled();
  });
  it("rejects a foreign or missing task even for a valid project", async () => {
    const writes = fixture({ foreign: true });
    await expect(saveTaskWorkCrews(input(), actor)).rejects.toThrow(
      "NOT_FOUND"
    );
    expect(writes).not.toHaveBeenCalled();
    expect(readCmmsWorkTeams).not.toHaveBeenCalled();
  });
  it("rejects stale writes and projects outside execution", async () => {
    const writes = fixture();
    await expect(
      saveTaskWorkCrews({ ...input(), version: 2 }, actor)
    ).rejects.toThrow("CONFLICT");
    expect(writes).not.toHaveBeenCalled();
    const inactiveWrites = fixture({ projectStatus: "completed" });
    await expect(saveTaskWorkCrews(input(), actor)).rejects.toThrow();
    expect(inactiveWrites).not.toHaveBeenCalled();
    expect(readCmmsWorkTeams).not.toHaveBeenCalled();
  });
  it("performs fresh authorization and membership checks for consecutive saves", async () => {
    const writes = fixture();
    await saveTaskWorkCrews(input(), actor);
    vi.mocked(readCmmsWorkTeams).mockResolvedValue([
      { id: 1, name: "سباكة", members: [] },
    ]);
    await expect(saveTaskWorkCrews(input(), actor)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(writes).toHaveBeenCalledOnce();
    expect(mocks.assertAccess).toHaveBeenCalledTimes(2);
    expect(readCmmsWorkTeams).toHaveBeenCalledTimes(2);
  });
});
