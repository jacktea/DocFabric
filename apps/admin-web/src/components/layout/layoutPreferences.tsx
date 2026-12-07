import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KdocEditorVariant } from "@docfabric/kdoc-editor";
import {
  clampSpaceTreeWidth,
  isSidebarCollapseShortcut,
  loadLayoutPreferences,
  resolveEffectiveSidebarCollapsed,
  saveLayoutPreferences,
  VALID_EDITOR_WIDTH_MODES,
  type EditorWidthMode,
  type PersistedLayoutPreferences,
  type WorkspaceSidebarOverride,
} from "./layoutPreferenceModel.ts";
import {
  loadEditorVariantPreference,
  parseEditorVariantPreference,
  saveEditorVariantPreference,
} from "./editorVariantPreference.ts";

export * from "./layoutPreferenceModel.ts";
export * from "./editorVariantPreference.ts";

export interface LayoutPreferenceContextValue extends PersistedLayoutPreferences {
  zenMode: boolean;
  workspaceSidebarOverride: WorkspaceSidebarOverride;
  inSpaceWorkspace: boolean;
  effectiveSidebarCollapsed: boolean;
  editorVariant: KdocEditorVariant;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setAutoCollapseSidebarInWorkspace: (enabled: boolean) => void;
  setSpaceTreeCollapsed: (collapsed: boolean) => void;
  setSpaceTreeWidth: (width: number) => void;
  setEditorWidthMode: (mode: EditorWidthMode) => void;
  setEditorVariant: (variant: KdocEditorVariant) => void;
  setAssetFolderCollapsed: (collapsed: boolean) => void;
  setZenMode: (zen: boolean) => void;
  setWorkspaceSidebarOverride: (override: WorkspaceSidebarOverride) => void;
  setInSpaceWorkspace: (active: boolean) => void;
  toggleSidebar: () => void;
}

const LayoutPreferenceContext =
  createContext<LayoutPreferenceContextValue | null>(null);

/** Provide shell-wide persisted and transient layout preferences and Cmd/Ctrl+\ shortcut. */
export const LayoutPreferenceProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const [persisted, setPersisted] = useState<PersistedLayoutPreferences>(() =>
    loadLayoutPreferences(),
  );
  const [editorVariant, setEditorVariantState] = useState<KdocEditorVariant>(
    () => loadEditorVariantPreference(),
  );
  const [zenMode, setZenMode] = useState(false);
  const [workspaceSidebarOverride, setWorkspaceSidebarOverride] =
    useState<WorkspaceSidebarOverride>(null);
  const [inSpaceWorkspace, setInSpaceWorkspaceState] = useState(false);

  const effectiveSidebarCollapsed = resolveEffectiveSidebarCollapsed({
    sidebarCollapsed: persisted.sidebarCollapsed,
    autoCollapseSidebarInWorkspace: persisted.autoCollapseSidebarInWorkspace,
    inSpaceWorkspace,
    workspaceSidebarOverride,
  });

  const latestRef = useRef({
    inSpaceWorkspace,
    effectiveSidebarCollapsed,
  });
  latestRef.current = {
    inSpaceWorkspace,
    effectiveSidebarCollapsed,
  };

  const updatePersisted = useCallback(
    (
      updater: (prev: PersistedLayoutPreferences) => PersistedLayoutPreferences,
    ) => {
      setPersisted((prev) => {
        const next = updater(prev);
        saveLayoutPreferences(next);
        return next;
      });
    },
    [],
  );

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      updatePersisted((prev) => ({ ...prev, sidebarCollapsed: collapsed }));
    },
    [updatePersisted],
  );

  const setAutoCollapseSidebarInWorkspace = useCallback(
    (enabled: boolean) => {
      updatePersisted((prev) => ({
        ...prev,
        autoCollapseSidebarInWorkspace: enabled,
      }));
    },
    [updatePersisted],
  );

  const setSpaceTreeCollapsed = useCallback(
    (collapsed: boolean) => {
      updatePersisted((prev) => ({ ...prev, spaceTreeCollapsed: collapsed }));
    },
    [updatePersisted],
  );

  const setSpaceTreeWidth = useCallback(
    (width: number) => {
      const clamped = clampSpaceTreeWidth(width);
      updatePersisted((prev) => ({ ...prev, spaceTreeWidth: clamped }));
    },
    [updatePersisted],
  );

  const setEditorWidthMode = useCallback(
    (mode: EditorWidthMode) => {
      if (!VALID_EDITOR_WIDTH_MODES.has(mode)) return;
      updatePersisted((prev) => ({ ...prev, editorWidthMode: mode }));
    },
    [updatePersisted],
  );

  const setEditorVariant = useCallback((variant: KdocEditorVariant) => {
    const normalized = parseEditorVariantPreference(variant);
    setEditorVariantState(normalized);
    saveEditorVariantPreference(normalized);
  }, []);

  const setAssetFolderCollapsed = useCallback(
    (collapsed: boolean) => {
      updatePersisted((prev) => ({ ...prev, assetFolderCollapsed: collapsed }));
    },
    [updatePersisted],
  );

  const setInSpaceWorkspace = useCallback((active: boolean) => {
    setInSpaceWorkspaceState((prev) => (prev === active ? prev : active));
    if (!active) {
      setWorkspaceSidebarOverride(null);
    }
  }, []);

  const toggleSidebar = useCallback(() => {
    const {
      inSpaceWorkspace: inWorkspace,
      effectiveSidebarCollapsed: currentCollapsed,
    } = latestRef.current;
    if (inWorkspace) {
      // 工作区内的手动展开/收起写入会话覆写，不污染全局 sidebarCollapsed 偏好
      setWorkspaceSidebarOverride(currentCollapsed ? "expanded" : "collapsed");
      return;
    }
    updatePersisted((prev) => ({
      ...prev,
      sidebarCollapsed: !prev.sidebarCollapsed,
    }));
  }, [updatePersisted]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isSidebarCollapseShortcut(event)) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleSidebar]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const resetZenOnRouteChange = () => {
      setZenMode(false);
    };
    window.addEventListener("hashchange", resetZenOnRouteChange);
    return () =>
      window.removeEventListener("hashchange", resetZenOnRouteChange);
  }, []);

  const value = useMemo<LayoutPreferenceContextValue>(
    () => ({
      ...persisted,
      zenMode,
      workspaceSidebarOverride,
      inSpaceWorkspace,
      effectiveSidebarCollapsed,
      editorVariant,
      setSidebarCollapsed,
      setAutoCollapseSidebarInWorkspace,
      setSpaceTreeCollapsed,
      setSpaceTreeWidth,
      setEditorWidthMode,
      setEditorVariant,
      setAssetFolderCollapsed,
      setZenMode,
      setWorkspaceSidebarOverride,
      setInSpaceWorkspace,
      toggleSidebar,
    }),
    [
      persisted,
      zenMode,
      workspaceSidebarOverride,
      inSpaceWorkspace,
      effectiveSidebarCollapsed,
      editorVariant,
      setSidebarCollapsed,
      setAutoCollapseSidebarInWorkspace,
      setSpaceTreeCollapsed,
      setSpaceTreeWidth,
      setEditorWidthMode,
      setEditorVariant,
      setAssetFolderCollapsed,
      setInSpaceWorkspace,
      toggleSidebar,
    ],
  );

  return (
    <LayoutPreferenceContext.Provider value={value}>
      {children}
    </LayoutPreferenceContext.Provider>
  );
};

/** Read required layout preference state inside LayoutPreferenceProvider. */
export function useLayoutPreferences(): LayoutPreferenceContextValue {
  const ctx = useContext(LayoutPreferenceContext);
  if (!ctx) {
    throw new Error(
      "useLayoutPreferences must be used within a LayoutPreferenceProvider",
    );
  }
  return ctx;
}

/** Read layout preferences when mounted inside a provider, or null for standalone renders. */
export function useLayoutPreferencesOptional(): LayoutPreferenceContextValue | null {
  return useContext(LayoutPreferenceContext);
}
