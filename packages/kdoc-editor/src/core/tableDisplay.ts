// 表格单元格显示 attrs 纯逻辑（P2-T031）。KDoc V1 合同（schema.json 的
// tableCell/tableHeader）：
// - colspan/rowspan：整数 1..1000（合并跨度）。
// - colwidth：非空数组，每项为整数 CSS px 1..2000——"每跨列一个已解析宽度"，
//   无 null 项。prosemirror-tables 的 null 项表示"该列未定宽"，是编辑器侧
//   状态，永不落盘（保存边界按未定宽剥离）。
// - backgroundColor：6 位十六进制颜色（与 textStyle.color 同 pattern）；
// - backgroundOpacity：整数百分比 1..100（P2-T033，省略 = 100）；
// - 单元格边框四件套（P2-T033，见 editor/border.ts）。
// 全部只影响呈现。
//
// P2-T034：实现已收敛到 @docfabric/kdoc-renderer（编辑器、预览、修订、
// 读者端共用同一份判定）；本文件保留原导入路径的 re-export。

export {
  CONTRACT_MAX_SPAN,
  CONTRACT_MAX_WIDTH,
  CONTRACT_MIN_WIDTH,
  DEFAULT_TABLE_COL_WIDTH,
  EDITOR_DRAG_MIN_WIDTH,
  cellBackgroundStyle,
  cellWidthStyle,
  clampDragWidth,
  isContractWidth,
  isResolvedColwidth,
  isUnsetOrPartialColwidth,
  spannedAttribute,
  tableSpan,
  tableWidthStyle,
} from "@docfabric/kdoc-renderer";
