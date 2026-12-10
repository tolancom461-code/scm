import { useState } from "react";
import { trpc } from "@/lib/trpc";
import type { Locale } from "@/lib/i18n";
import type { TaskWorkCrew, WorkCrewSelection } from "@shared/work-crews";
import "./work-crews.css";

export function WorkCrewPicker({
  value,
  snapshots,
  onChange,
  disabled,
  canEdit,
  locale,
}: {
  value: WorkCrewSelection;
  snapshots?: TaskWorkCrew[] | null;
  onChange: (value: WorkCrewSelection) => void;
  disabled: boolean;
  canEdit: boolean;
  locale: Locale;
}) {
  const t = (ar: string, en: string, ur: string) =>
    locale === "ar" ? ar : locale === "en" ? en : ur;
  const [teamId, setTeamId] = useState("");
  const directory = trpc.cmmsReferences.workTeams.useQuery(
    { locale },
    { enabled: canEdit, retry: false }
  );
  return (
    <fieldset className="pm-work-crews" disabled={disabled}>
      <legend>
        {t(
          "فرق العمل والعمال المنفّذون — من CMMS",
          "Work teams and workers — CMMS",
          "کام کی ٹیمیں اور کارکن — CMMS"
        )}
      </legend>
      {canEdit && (
        <>
          {directory.isPending && (
            <p role="status">
              {t(
                "جاري تحميل فرق العمل…",
                "Loading teams…",
                "ٹیمیں لوڈ ہو رہی ہیں…"
              )}
            </p>
          )}
          {directory.isError && (
            <div role="alert">
              <p>{directory.error.message}</p>
              <button type="button" onClick={() => void directory.refetch()}>
                {t("إعادة المحاولة", "Retry", "دوبارہ کوشش کریں")}
              </button>
            </div>
          )}
          {directory.data && (
            <div className="pm-crew-add">
              <select
                aria-label={t("فريق العمل", "Work team", "کام کی ٹیم")}
                value={teamId}
                onChange={e => setTeamId(e.target.value)}
              >
                <option value="">
                  {t("اختر فريق العمل…", "Choose a team…", "ٹیم منتخب کریں…")}
                </option>
                {directory.data
                  .filter(
                    team => !value.some(selected => selected.teamId === team.id)
                  )
                  .map(team => (
                    <option
                      key={team.id}
                      value={team.id}
                      disabled={!team.members.length}
                    >
                      {team.name}
                      {!team.members.length
                        ? t(
                            " — لا يوجد عمال نشطون",
                            " — no active workers",
                            " — فعال کارکن نہیں"
                          )
                        : ""}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={!teamId || value.length >= 20}
                onClick={() => {
                  onChange([
                    ...value,
                    { teamId: Number(teamId), memberIds: [] },
                  ]);
                  setTeamId("");
                }}
              >
                {t("إضافة فريق", "Add team", "ٹیم شامل کریں")}
              </button>
            </div>
          )}
        </>
      )}
      {!value.length && (
        <p>
          {t(
            "لم تُحدّد فرق تنفيذ لهذه المهمة.",
            "No work teams assigned to this task.",
            "اس کام کے لیے کوئی ٹیم منتخب نہیں۔"
          )}
        </p>
      )}
      {value.map(selected => {
        const live = directory.data?.find(team => team.id === selected.teamId);
        const saved = snapshots?.find(team => team.teamId === selected.teamId);
        const members = [...(live?.members ?? [])];
        for (const member of saved?.members ?? [])
          if (
            !members.some(item => item.id === member.id) &&
            selected.memberIds.includes(member.id)
          )
            members.push(member);
        return (
          <section key={selected.teamId} className="pm-crew">
            <div className="pm-crew-heading">
              <strong>
                {live?.name ?? saved?.teamName ?? selected.teamId}
              </strong>
              {canEdit && (
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      value.filter(team => team.teamId !== selected.teamId)
                    )
                  }
                >
                  {t("إزالة الفريق", "Remove team", "ٹیم ہٹائیں")}
                </button>
              )}
            </div>
            {canEdit && !selected.memberIds.length && (
              <p role="alert">
                {t(
                  "اختر عاملًا واحدًا على الأقل لهذا الفريق.",
                  "Select at least one worker for this team.",
                  "اس ٹیم کا کم از کم ایک کارکن منتخب کریں۔"
                )}
              </p>
            )}
            <div className="pm-crew-members">
              {members
                .filter(
                  member => canEdit || selected.memberIds.includes(member.id)
                )
                .map(member => (
                  <label key={member.id}>
                    {canEdit && (
                      <input
                        type="checkbox"
                        checked={selected.memberIds.includes(member.id)}
                        disabled={
                          !live?.members.some(item => item.id === member.id) &&
                          !selected.memberIds.includes(member.id)
                        }
                        onChange={() =>
                          onChange(
                            value.map(team =>
                              team.teamId === selected.teamId
                                ? {
                                    ...team,
                                    memberIds: team.memberIds.includes(
                                      member.id
                                    )
                                      ? team.memberIds.filter(
                                          id => id !== member.id
                                        )
                                      : [...team.memberIds, member.id],
                                  }
                                : team
                            )
                          )
                        }
                      />
                    )}
                    <span>
                      {member.name}
                      {canEdit &&
                      directory.data &&
                      !live?.members.some(item => item.id === member.id)
                        ? t(
                            " (غير متاح حاليًا)",
                            " (currently inactive)",
                            " (فی الحال غیر فعال)"
                          )
                        : ""}
                    </span>
                  </label>
                ))}
            </div>
          </section>
        );
      })}
    </fieldset>
  );
}
