import { z } from "zod";

const id = z.number().int().positive().max(2_147_483_647);
export const workCrewSelection = z
  .array(
    z.object({
      teamId: id,
      memberIds: z
        .array(id)
        .min(1)
        .max(100)
        .refine(ids => new Set(ids).size === ids.length),
    })
  )
  .max(20)
  .refine(
    teams => new Set(teams.map(team => team.teamId)).size === teams.length
  );
export const workCrewDirectory = z
  .array(
    z.object({
      id,
      name: z.string().trim().min(1).max(255),
      members: z
        .array(z.object({ id, name: z.string().trim().min(1).max(255) }))
        .max(1000)
        .refine(
          members =>
            new Set(members.map(member => member.id)).size === members.length
        ),
    })
  )
  .max(1000)
  .refine(teams => new Set(teams.map(team => team.id)).size === teams.length);
export type WorkCrewSelection = z.infer<typeof workCrewSelection>;
export type WorkCrewDirectory = z.infer<typeof workCrewDirectory>;
export type TaskWorkCrew = {
  teamId: number;
  teamName: string;
  members: { id: number; name: string }[];
};

export function crewSelection(
  crews: TaskWorkCrew[] | null | undefined
): WorkCrewSelection {
  return (crews ?? []).map(crew => ({
    teamId: crew.teamId,
    memberIds: crew.members.map(member => member.id),
  }));
}
export function sameCrewSelection(a: WorkCrewSelection, b: WorkCrewSelection) {
  const key = (crews: WorkCrewSelection) =>
    JSON.stringify(
      crews
        .map(crew => ({
          teamId: crew.teamId,
          memberIds: [...crew.memberIds].sort((a, b) => a - b),
        }))
        .sort((a, b) => a.teamId - b.teamId)
    );
  return key(a) === key(b);
}
export function resolveWorkCrews(
  selection: WorkCrewSelection,
  directory: WorkCrewDirectory
): TaskWorkCrew[] {
  return selection.map(selected => {
    const team = directory.find(team => team.id === selected.teamId);
    if (
      !team ||
      selected.memberIds.some(
        id => !team.members.some(member => member.id === id)
      )
    ) {
      throw new Error(
        "تغيّرت فرق العمل أو عضوية العمال في CMMS. حدّث القائمة وأعد الاختيار. / CMMS team membership changed. Refresh and select active members."
      );
    }
    return {
      teamId: team.id,
      teamName: team.name,
      members: selected.memberIds.map(id => ({
        ...team.members.find(member => member.id === id)!,
      })),
    };
  });
}
