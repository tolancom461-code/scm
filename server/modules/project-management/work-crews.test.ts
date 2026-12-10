import { afterEach, describe, expect, it, vi } from "vitest";
import {
  workCrewSelection,
  crewSelection,
  resolveWorkCrews,
} from "../../../shared/work-crews";
import { routePolicies } from "../../core/policy-registry";
import { readCmmsWorkTeams } from "../cmms-integration/references";
import { validateTaskWorkCrews } from "./work-crews";

vi.mock("../cmms-integration/references", () => ({
  readCmmsWorkTeams: vi.fn(),
}));
const directory = [
  {
    id: 1,
    name: "سباكة",
    members: [
      { id: 11, name: "عامل أول" },
      { id: 12, name: "عامل ثان" },
    ],
  },
  { id: 2, name: "كهرباء", members: [{ id: 21, name: "عامل ثالث" }] },
];
const previous = [
  {
    teamId: 1,
    teamName: "سباكة سابقًا",
    members: [{ id: 11, name: "اسم محفوظ" }],
  },
];
describe("CMMS task work crews", () => {
  afterEach(() => vi.resetAllMocks());
  it("preserves absent fields and unchanged assignments without requiring CMMS", async () => {
    expect(await validateTaskWorkCrews(undefined, previous)).toEqual(previous);
    expect(
      await validateTaskWorkCrews(crewSelection(previous), previous)
    ).toEqual(previous);
    expect(await validateTaskWorkCrews(undefined, null)).toBeNull();
    expect(readCmmsWorkTeams).not.toHaveBeenCalled();
  });
  it("accepts multiple teams and stores authoritative names rather than client labels", async () => {
    vi.mocked(readCmmsWorkTeams).mockResolvedValue(directory);
    const result = await validateTaskWorkCrews(
      [
        { teamId: 1, memberIds: [11, 12] },
        { teamId: 2, memberIds: [21] },
      ],
      null
    );
    expect(result).toEqual([
      { teamId: 1, teamName: "سباكة", members: directory[0].members },
      { teamId: 2, teamName: "كهرباء", members: directory[1].members },
    ]);
    expect(readCmmsWorkTeams).toHaveBeenCalledOnce();
  });
  it("rejects members of another team, inactive/missing teams and workers", async () => {
    vi.mocked(readCmmsWorkTeams).mockResolvedValue(directory);
    for (const selection of [
      [{ teamId: 1, memberIds: [21] }],
      [{ teamId: 9, memberIds: [11] }],
      [{ teamId: 1, memberIds: [99] }],
    ])
      await expect(
        validateTaskWorkCrews(selection, null)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("allows clearing a saved assignment even if CMMS is unavailable", async () => {
    expect(await validateTaskWorkCrews([], previous)).toEqual([]);
    expect(readCmmsWorkTeams).not.toHaveBeenCalled();
  });
  it("propagates reference failures rather than silently erasing assignments", async () => {
    vi.mocked(readCmmsWorkTeams).mockRejectedValue(new Error("unavailable"));
    await expect(
      validateTaskWorkCrews([{ teamId: 2, memberIds: [21] }], previous)
    ).rejects.toThrow("unavailable");
    expect(previous[0].members[0].name).toBe("اسم محفوظ");
  });
  it("bounds assignments and rejects empty or duplicate memberships", () => {
    for (const invalid of [
      [{ teamId: 1, memberIds: [] }],
      [{ teamId: 1, memberIds: [11, 11] }],
      [
        { teamId: 1, memberIds: [11] },
        { teamId: 1, memberIds: [12] },
      ],
    ])
      expect(workCrewSelection.safeParse(invalid).success).toBe(false);
    expect(() =>
      resolveWorkCrews([{ teamId: 1, memberIds: [21] }], directory)
    ).toThrow();
  });
  it("requires task management permission for direct API reads and writes", () => {
    expect(routePolicies["cmmsReferences.workTeams"]).toEqual({
      any: ["pm.tasks.manage"],
    });
    expect(routePolicies["projectManagement.saveTaskWorkCrews"]).toEqual({
      any: ["pm.tasks.manage"],
    });
  });
});
