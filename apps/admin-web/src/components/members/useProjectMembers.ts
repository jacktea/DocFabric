import { useCallback, useEffect, useState } from "react";
import type {
  CoreProjectMember,
  TeamService,
} from "../../services/teamService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { loadAllProjectMembers } from "./memberDirectoryModel.ts";

export type ProjectMembersState = "loading" | "ready" | "error";

export interface UseProjectMembersResult {
  members: CoreProjectMember[];
  state: ProjectMembersState;
  error: string;
  reload: () => void;
}

/**
 * Shared project member directory loader (direct + team-derived members),
 * reused by the bulk action bar and P2-T162 review assignment surfaces.
 */
export function useProjectMembers(
  projectId: string,
  teamService?: TeamService,
  enabled = true,
): UseProjectMembersResult {
  const services = useConsoleServices();
  const service = teamService ?? services.team;
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [state, setState] = useState<ProjectMembersState>(
    enabled && projectId ? "loading" : "ready",
  );
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !projectId) return;
    const controller = new AbortController();
    let active = true;
    setState("loading");
    setError("");
    loadAllProjectMembers(service, projectId, controller.signal)
      .then((items) => {
        if (!active || controller.signal.aborted) return;
        setMembers(items);
        setState("ready");
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setMembers([]);
        setError(err instanceof Error ? err.message : "无法读取项目成员名单。");
        setState("error");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [service, projectId, attempt, enabled]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { members, state, error, reload };
}
