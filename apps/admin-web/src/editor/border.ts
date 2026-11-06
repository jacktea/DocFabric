// 单元格/表格边框纯逻辑（P2-T033）。KDoc V1 合同（schema.json）：
// - borderStyle: none | solid | dashed | dotted
// - borderWidth: 整数 CSS px 1..8
// - borderColor: 6 位十六进制
// - borderOpacity: 整数百分比 1..100（省略 = 100）
// 一组 attrs 统一作用于四条边；缺省/未设置表示继承渲染端默认边框，
// 显式 borderStyle:"none" 表示明确不画边框。
//
// P2-T034：实现已收敛到 @docfabric/kdoc-renderer（编辑器、预览、修订、
// 读者端共用同一份判定）；本文件保留原导入路径的 re-export。

export {
  BORDER_STYLES,
  BORDER_WIDTH_OPTIONS,
  CONTRACT_MAX_BORDER_WIDTH,
  CONTRACT_MIN_BORDER_WIDTH,
  DEFAULT_BORDER_COLOR,
  DEFAULT_BORDER_WIDTH,
  UNSET_BORDER,
  borderAttrsOf,
  borderCss,
  isContractBorderStyle,
  isContractBorderWidth,
  isUnsetBorder,
  readBorder,
} from "@docfabric/kdoc-renderer";
export type {
  BorderAttrs,
  BorderState,
  BorderStyle,
} from "@docfabric/kdoc-renderer";
