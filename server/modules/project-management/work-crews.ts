import { TRPCError } from "@trpc/server";
import {
  crewSelection,
  sameCrewSelection,
  resolveWorkCrews,
  type TaskWorkCrew,
  type WorkCrewSelection,
} from "../../../shared/work-crews";
import { readCmmsWorkTeams } from "../cmms-integration/references";

// An omitted field (older clients / Gantt saves) and unchanged selections preserve the snapshot.
export async function validateTaskWorkCrews(
  selection: WorkCrewSelection | undefined,
  previous: TaskWorkCrew[] | null | undefined
) {
  if (
    selection === undefined ||
    sameCrewSelection(selection, crewSelection(previous))
  )
    return previous ?? null;
  if (!selection.length) return [];
  const teams = await readCmmsWorkTeams();
  try {
    return resolveWorkCrews(selection, teams);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: (error as Error).message,
    });
  }
}
