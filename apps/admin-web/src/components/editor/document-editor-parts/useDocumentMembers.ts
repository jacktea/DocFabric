import { useEffect, useState } from "react";
import type { EditorSession } from "../../../editor/editorSession.ts";
import type {
  CoreProjectMember,
  TeamService,
} from "../../../services/teamService.ts";

/**
 * P8-T001: project roster for the governance owner picker. It is read-only
 * metadata; a failed read only switches the picker state, never the document.
 */
export function useDocumentMembers({
  s,
  teamService,
}: {
  s: EditorSession;
  teamService: TeamService;
}) {
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [membersState, setMembersState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [membersAttempt, setMembersAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setMembersState("loading");
    void (async () => {
      try {
        const items = [];
        let cursor: string | undefined;
        do {
          const result = await teamService.listProjectMembers(
            s.snapshot.document.projectId,
            { limit: 100, cursor },
          );
          items.push(...result.items);
          if (!result.nextCursor || result.nextCursor === cursor) break;
          cursor = result.nextCursor;
        } while (cursor);
        if (!live) return;
        setMembers(items);
        setMembersState("ready");
      } catch {
        if (live) setMembersState("error");
      }
    })();
    return () => {
      live = false;
    };
  }, [teamService, s, membersAttempt]);

  return { members, membersState, membersAttempt, setMembersAttempt };
}
