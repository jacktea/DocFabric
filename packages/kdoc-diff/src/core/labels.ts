export interface KdocDiffUiLabels {
  emptyCopy: string;
  toolbarLabel: string;
  viewTabsLabel: string;
  unifiedView: string;
  splitView: string;
  sourceView: string;
  statsLabel: string;
  zeroChanges: string;
  addedCount: (n: number) => string;
  modifiedCount: (n: number) => string;
  movedCount: (n: number) => string;
  removedCount: (n: number) => string;
  collapseUnchanged: string;
  expandAll: string;
  stepperLabel: string;
  prevChange: string;
  prevChangeAria: string;
  nextChange: string;
  nextChangeAria: string;
  outlineToggle: string;
  outlineTitle: string;
  outlineNavLabel: string;
  outlineCloseAria: string;
  outlineEmpty: string;
  fullscreenEnter: string;
  fullscreenExit: string;
  fullscreenDialogAria: string;
  narrowSplitFallback: string;
  compactSplitHint: string;
  sourceTruncatedNotice: string;
  diffBodyRegionAria: string;
  expandContextBlocks: (count: number) => string;
  missingInSide: string;
  tocSidebarAria: string;
}

export const KDOC_DIFF_ZH_LABELS: KdocDiffUiLabels = {
  emptyCopy: "两版内容相同。",
  toolbarLabel: "差异对比控制栏",
  viewTabsLabel: "对比视图切换",
  unifiedView: "融合对比",
  splitView: "并排对比",
  sourceView: "源码对比",
  statsLabel: "差异统计",
  zeroChanges: "0 处变更",
  addedCount: (n) => `+${n} 新增`,
  modifiedCount: (n) => `~${n} 修改`,
  movedCount: (n) => `↕${n} 移动`,
  removedCount: (n) => `-${n} 删除`,
  collapseUnchanged: "折叠未变更",
  expandAll: "展开全部",
  stepperLabel: "变更位置步进",
  prevChange: "上一处",
  prevChangeAria: "上一处变更",
  nextChange: "下一处",
  nextChangeAria: "下一处变更",
  outlineToggle: "目录",
  outlineTitle: "变更目录",
  outlineNavLabel: "章节级变更目录",
  outlineCloseAria: "关闭变更目录",
  outlineEmpty: "当前文档无 H1～H3 章节标题。",
  fullscreenEnter: "全屏对比",
  fullscreenExit: "退出全屏",
  fullscreenDialogAria: "全屏差异对比",
  narrowSplitFallback:
    "当前视口宽度较窄（< 768px），并排对比已自动降级为融合视图。",
  compactSplitHint:
    "当前容器较紧凑（< 1040px），可点击右上角「全屏对比」获得更宽敞的双栏对照空间。",
  sourceTruncatedNotice: "文档源码较长，超长区间已切换为分段摘要展示。",
  diffBodyRegionAria: "文档差异内容",
  expandContextBlocks: (count) => `↕ 展开中间 ${count} 个未变更块`,
  missingInSide: "此版本无该块",
  tocSidebarAria: "章节变更目录",
};

export const KDOC_DIFF_EN_LABELS: KdocDiffUiLabels = {
  emptyCopy: "Both versions are identical.",
  toolbarLabel: "Diff toolbar",
  viewTabsLabel: "Diff view switcher",
  unifiedView: "Unified",
  splitView: "Split",
  sourceView: "Source",
  statsLabel: "Diff summary",
  zeroChanges: "0 changes",
  addedCount: (n) => `+${n} Added`,
  modifiedCount: (n) => `~${n} Modified`,
  movedCount: (n) => `↕${n} Moved`,
  removedCount: (n) => `-${n} Removed`,
  collapseUnchanged: "Collapse unchanged",
  expandAll: "Expand all",
  stepperLabel: "Change navigation",
  prevChange: "Prev",
  prevChangeAria: "Previous change",
  nextChange: "Next",
  nextChangeAria: "Next change",
  outlineToggle: "Outline",
  outlineTitle: "Change Outline",
  outlineNavLabel: "Section change outline",
  outlineCloseAria: "Close change outline",
  outlineEmpty: "No H1–H3 headings in this document.",
  fullscreenEnter: "Fullscreen",
  fullscreenExit: "Exit Fullscreen",
  fullscreenDialogAria: "Fullscreen document diff",
  narrowSplitFallback:
    "Viewport is narrow (< 768px); split view automatically fell back to unified view.",
  compactSplitHint:
    "Container is compact (< 1040px); enter Fullscreen for a wider side-by-side comparison.",
  sourceTruncatedNotice:
    "Source diff is long; unchanged segments were folded into summary hunks.",
  diffBodyRegionAria: "Document diff content",
  expandContextBlocks: (count) =>
    `↕ Expand ${count} unchanged block${count === 1 ? "" : "s"}`,
  missingInSide: "Not present in this version",
  tocSidebarAria: "Section change outline",
};

export function kdocDiffUiLabels(locale?: string): KdocDiffUiLabels {
  if (locale && /^en(?:$|[-_])/i.test(locale.trim())) {
    return KDOC_DIFF_EN_LABELS;
  }
  return KDOC_DIFF_ZH_LABELS;
}
