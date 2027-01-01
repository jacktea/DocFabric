import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSchema } from "@tiptap/core";
import { toast } from "@docfabric/ui";
import {
  createAttachmentDisplayRef,
  createFaqEditorExtensions,
  createImageDisplayRef,
  type KdocPreviewHostRef,
} from "@jacktea/kdoc-editor/core";
import type {
  KdocAssetRequest,
  KdocEditorHandle,
  KdocEditorVariant,
} from "@jacktea/kdoc-editor";
import "@jacktea/kdoc-editor/styles.css";

import { AutosaveScheduler } from "../../../editor/contentSessionPrimitives.ts";
import { FaqEditorSession } from "../../../editor/faqEditorSession.ts";
import { createPreviewHost } from "../../../editor/previewHost.ts";
import { buildKdocAiAssistant } from "../../editor/createKdocAiAssistant.ts";
import { useDrawingEditorHost } from "../../editor/useDrawingEditorHost.tsx";
import { useEditorProperties } from "../../editor/EditorProperties.tsx";
import { useInlineDocumentLinks } from "../../editor/useInlineDocumentLinks.tsx";
import {
  loadEditorVariantPreference,
  saveEditorVariantPreference,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../../layout/layoutPreferences.tsx";
import type {
  AiService,
  OrganizationAiSettings,
  ProjectAiSettings,
} from "../../../services/aiService.ts";
import type { AssetService } from "../../../services/assetService.ts";
import { useConsoleServices } from "../../../services/consoleServices.ts";
import type { EditorService } from "../../../services/editorService.ts";
import type {
  CoreFaqRevision,
  FaqService,
} from "../../../services/faqService.ts";
import type { TrashService } from "../../../services/trashService.ts";
import type { Project } from "../../../types.ts";
import { optionalLoadFailure } from "../../../utils/optionalLoad.ts";

export function useFaqEditorData({
  projectId,
  faqId,
  initialLocale = "zh-CN",
  defaultLocale = "zh-CN",
  projectRole,
  projectArchived = false,
  demo = false,
  faqService,
  injectedTrashService,
  injectedAiService,
}: {
  projectId: string;
  faqId: string;
  initialLocale?: string;
  defaultLocale?: string;
  projectRole?: Project["role"];
  projectArchived?: boolean;
  demo?: boolean;
  faqService?: FaqService;
  injectedTrashService?: TrashService;
  injectedAiService?: AiService;
}) {
  const demoMode = demo;
  const consoleServices = useConsoleServices(demoMode);
  const effectiveTrashService = useMemo<TrashService>(
    () => injectedTrashService ?? consoleServices.trash,
    [injectedTrashService, consoleServices],
  );
  const effectiveAiService = useMemo<AiService>(
    () => injectedAiService ?? consoleServices.ai,
    [injectedAiService, consoleServices],
  );
  const baseService = useMemo(
    () => faqService ?? consoleServices.faq,
    [faqService, consoleServices],
  );
  const editorService: EditorService = consoleServices.editor;
  const assetService: AssetService = consoleServices.asset;
  const snippetService = consoleServices.snippet;

  const sessionRef = useRef<FaqEditorSession | null>(null);
  if (
    !sessionRef.current ||
    sessionRef.current.projectId !== projectId ||
    sessionRef.current.faqId !== faqId
  ) {
    sessionRef.current = new FaqEditorSession({
      projectId,
      faqId,
      initialLocale,
      defaultLocale,
      service: baseService,
      projectRole,
      projectArchived,
    });
  }
  const session = sessionRef.current;

  const [, render] = useState(0);
  const refreshTimerRef = useRef<number>(0);
  const refresh = useCallback(() => {
    if (refreshTimerRef.current) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = 0;
    }
    render((x) => x + 1);
  }, []);
  const refreshSoon = useCallback(() => {
    if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = 0;
      render((x) => x + 1);
    }, 300);
  }, []);

  useEffect(
    () => () => {
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const unsub = session.subscribe(refresh);
    const unsubContent = session.subscribeContent(refreshSoon);
    return () => {
      unsub();
      unsubContent();
    };
  }, [session, refresh, refreshSoon]);

  useEffect(() => {
    session.updateContext({
      service: baseService,
      projectRole,
      projectArchived,
    });
  }, [session, baseService, projectRole, projectArchived]);

  useEffect(() => {
    void session.load();
  }, [session]);

  const [aiSettingsError, setAiSettingsError] = useState<string | null>(null);
  const [projectAiSettings, setProjectAiSettings] =
    useState<ProjectAiSettings | null>(null);
  const [orgAiSettings, setOrgAiSettings] =
    useState<OrganizationAiSettings | null>(null);

  useEffect(() => {
    let live = true;
    effectiveAiService
      .getProjectAiSettings(projectId)
      .then(async (settings) => {
        if (!live) return;
        setAiSettingsError(null);
        setProjectAiSettings(settings.value);
        try {
          const orgRes = await effectiveAiService.getOrganizationAiSettings(
            settings.value.organizationId,
          );
          if (live) setOrgAiSettings(orgRes.value);
        } catch (failure: unknown) {
          if (!live) return;
          setOrgAiSettings(null);
          setAiSettingsError(
            optionalLoadFailure(failure, "组织 AI 设置") ?? null,
          );
        }
      })
      .catch((failure: unknown) => {
        if (!live) return;
        setProjectAiSettings(null);
        setOrgAiSettings(null);
        setAiSettingsError(optionalLoadFailure(failure, "项目 AI 设置"));
      });
    return () => {
      live = false;
    };
  }, [effectiveAiService, projectId]);

  const drawingHost = useDrawingEditorHost({
    projectId,
    demo: session.service.demo,
  });
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  const imageDisplay = useMemo(() => createImageDisplayRef(assetService), []);
  imageDisplay.current.assetService = assetService;
  const attachmentDisplay = useMemo(
    () => createAttachmentDisplayRef(assetService),
    [],
  );
  attachmentDisplay.current.assetService = assetService;

  previewHost.current = useMemo(
    () =>
      createPreviewHost({
        locale: session.locale,
        projectId,
        assetService,
        drawings: drawingHost.kdocDrawingService,
        editorService,
        snippetService,
      }),
    [
      assetService,
      drawingHost.kdocDrawingService,
      editorService,
      session.locale,
      projectId,
      snippetService,
    ],
  );

  // Pure UI layout & dialog states
  const [previewMode, setPreviewMode] = useState(false);
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);
  const [fallbackWidthMode, setFallbackWidthMode] =
    useState<EditorWidthMode>("standard");
  const [fallbackEditorVariant, setFallbackEditorVariant] =
    useState<KdocEditorVariant>(() => loadEditorVariantPreference());
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const editorVariant = layoutPrefs
    ? layoutPrefs.editorVariant
    : fallbackEditorVariant;
  const setEditorVariant = useCallback(
    (next: KdocEditorVariant) => {
      if (layoutPrefs) {
        layoutPrefs.setEditorVariant(next);
      } else {
        setFallbackEditorVariant(next);
        saveEditorVariantPreference(next);
      }
    },
    [layoutPrefs],
  );

  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(!zenMode, false, workspaceRef);
  const kdocRef = useRef<KdocEditorHandle>(null);
  const faqMoreTriggerRef = useRef<HTMLButtonElement>(null);
  const faqSchema = useMemo(() => getSchema(createFaqEditorExtensions()), []);

  const [viewMode, setViewMode] = useState<"editor" | "review">("editor");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [addLocaleOpen, setAddLocaleOpen] = useState(false);
  const [addLocaleTarget, setAddLocaleTarget] = useState<string | null>(null);
  const [deleteFaqOpen, setDeleteFaqOpen] = useState(false);
  const [deleteVariantLocale, setDeleteVariantLocale] = useState<string | null>(
    null,
  );
  const [deletedVariantsExpanded, setDeletedVariantsExpanded] = useState(false);
  const [restoreVariantBusyLocale, setRestoreVariantBusyLocale] = useState<
    string | null
  >(null);
  const [purgeVariantLocale, setPurgeVariantLocale] = useState<string | null>(
    null,
  );
  const [purgeVariantBusy, setPurgeVariantBusy] = useState(false);
  const [purgeVariantError, setPurgeVariantError] = useState<string | null>(
    null,
  );
  const [assetPickerRequest, setAssetPickerRequest] =
    useState<KdocAssetRequest | null>(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [pendingNavConfirm, setPendingNavConfirm] = useState<
    { type: "back" } | { type: "locale"; locale: string } | null
  >(null);
  const [discardConfirmMode, setDiscardConfirmMode] = useState<
    "reload" | "copy-and-reload" | null
  >(null);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<CoreFaqRevision | null>(
    null,
  );

  // Open conflict dialog automatically when a fresh 409/412 conflict arrives.
  const lastConflictRef = useRef(session.conflict);
  useEffect(() => {
    if (session.conflict && session.conflict !== lastConflictRef.current) {
      setConflictOpen(true);
    } else if (!session.conflict) {
      setConflictOpen(false);
    }
    lastConflictRef.current = session.conflict;
  }, [session.conflict]);

  const autosaveRef = useRef<AutosaveScheduler | null>(null);
  if (!autosaveRef.current) {
    autosaveRef.current = new AutosaveScheduler(
      () => {
        void session.save();
      },
      { delayMs: 1200 },
    );
  }
  useEffect(() => {
    const scheduler = autosaveRef.current!;
    if (
      !session.dirty ||
      session.saveState === "error" ||
      session.saveState === "conflict" ||
      session.busy ||
      session.restoreBusy ||
      previewMode
    ) {
      scheduler.cancel();
      return;
    }
    scheduler.schedule();
    return () => scheduler.cancel();
  }, [
    session,
    session.dirty,
    session.question,
    session.audience,
    session.answer,
    session.saveState,
    session.busy,
    session.restoreBusy,
    previewMode,
  ]);

  useEffect(() => {
    if (viewMode !== "editor" || !previewMode || typeof window === "undefined")
      return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !document.querySelector('[role="dialog"], [role="alertdialog"], dialog')
      ) {
        event.preventDefault();
        setPreviewMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, previewMode]);

  const kdocAiAssistant = useMemo(
    () =>
      buildKdocAiAssistant({
        projectId,
        targetType: "faq",
        entityId: faqId,
        locale: session.locale,
        aiService: effectiveAiService,
        projectAiSettings,
        orgAiSettings,
        writable: session.writable,
        previewMode,
      }),
    [
      projectId,
      faqId,
      session.locale,
      effectiveAiService,
      projectAiSettings,
      orgAiSettings,
      session.writable,
      previewMode,
    ],
  );

  const inlineLinks = useInlineDocumentLinks(
    editorService,
    projectId,
    session.locale,
    session.writable && !previewMode && !demoMode,
    undefined,
    previewHost,
  );

  const faqSubmitState = session.submissionState(previewMode);

  const requestLocaleSwitch = useCallback(
    (next: string) => {
      if (next === session.locale) return;
      if (session.dirty) {
        setPendingNavConfirm({ type: "locale", locale: next });
        return;
      }
      session.switchLocale(next);
    },
    [session],
  );

  const submitForReviewNow = useCallback(async () => {
    setSubmitOpen(false);
    autosaveRef.current?.cancel();
    await session.submitForReview();
  }, [session]);

  const archiveNow = useCallback(async () => {
    setArchiveOpen(false);
    autosaveRef.current?.cancel();
    await session.archive();
  }, [session]);

  const confirmRestoreNow = useCallback(async () => {
    if (!restoreTarget) return;
    autosaveRef.current?.cancel();
    const res = await session.restoreFromRevision(restoreTarget);
    if (res.ok && res.message) {
      setRestoreTarget(null);
      setHistoryOpen(false);
      setConflictOpen(false);
      if (viewMode === "review") {
        setViewMode("editor");
      }
      toast.success(res.message);
    }
  }, [restoreTarget, session, viewMode]);

  const overwriteConflictNow = useCallback(async () => {
    setOverwriteConfirmOpen(false);
    const result = await session.saveConflictOverwrite();
    if (result.ok) {
      setConflictOpen(false);
    } else if (result.conflicted) {
      setConflictOpen(true);
    }
  }, [session]);

  const applyMergedConflictToEditor = useCallback(
    (merged: {
      question: string;
      audience: string;
      answer: NonNullable<typeof session.answer>;
    }) => {
      if (session.applyMergedConflict(merged)) {
        setConflictOpen(false);
        toast.success("已将合并结果载入编辑器，可继续微调后保存。");
      }
    },
    [session],
  );

  const saveMergedConflictNow = useCallback(
    async (merged: {
      question: string;
      audience: string;
      answer: NonNullable<typeof session.answer>;
    }) => {
      const result = await session.saveConflictMerged(merged);
      if (result.ok) {
        setConflictOpen(false);
        toast.success("已保存合并后的 FAQ 草稿（未生成修订）。");
      } else if (result.conflicted) {
        setConflictOpen(true);
        toast.warning(
          "服务器草稿在合并期间再次变化，已保留合并结果并刷新对比。",
        );
      }
    },
    [session],
  );

  return {
    session,
    faqSubmitState,
    demoMode,
    effectiveTrashService,
    ai: {
      aiSettingsError,
      projectAiSettings,
      orgAiSettings,
      kdocAiAssistant,
    },
    host: {
      workspaceRef,
      kdocRef,
      faqMoreTriggerRef,
      faqSchema,
      properties,
      previewMode,
      setPreviewMode,
      zenMode,
      setZenMode,
      editorWidthMode,
      setEditorWidthMode,
      editorVariant,
      setEditorVariant,
      viewMode,
      setViewMode,
      previewHost,
      imageDisplay,
      attachmentDisplay,
      drawingHost,
      inlineLinks,
      editorService,
      assetService,
      snippetService,
    },
    modals: {
      historyOpen,
      setHistoryOpen,
      categoryManagerOpen,
      setCategoryManagerOpen,
      archiveOpen,
      setArchiveOpen,
      submitOpen,
      setSubmitOpen,
      addLocaleOpen,
      setAddLocaleOpen,
      addLocaleTarget,
      setAddLocaleTarget,
      deleteFaqOpen,
      setDeleteFaqOpen,
      deleteVariantLocale,
      setDeleteVariantLocale,
      deletedVariantsExpanded,
      setDeletedVariantsExpanded,
      restoreVariantBusyLocale,
      setRestoreVariantBusyLocale,
      purgeVariantLocale,
      setPurgeVariantLocale,
      purgeVariantBusy,
      setPurgeVariantBusy,
      purgeVariantError,
      setPurgeVariantError,
      assetPickerRequest,
      setAssetPickerRequest,
      snippetPickerOpen,
      setSnippetPickerOpen,
      conflictOpen,
      setConflictOpen,
      pendingNavConfirm,
      setPendingNavConfirm,
      discardConfirmMode,
      setDiscardConfirmMode,
      overwriteConfirmOpen,
      setOverwriteConfirmOpen,
      restoreTarget,
      setRestoreTarget,
    },
    actions: {
      requestLocaleSwitch,
      submitForReviewNow,
      archiveNow,
      confirmRestoreNow,
      overwriteConflictNow,
      applyMergedConflictToEditor,
      saveMergedConflictNow,
    },
  };
}
