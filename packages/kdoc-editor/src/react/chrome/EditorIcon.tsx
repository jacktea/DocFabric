// 编辑器统一图标入口（引擎自带 SVG 数据，不依赖构建器的 ?raw 导入）。
// 图标来源与宿主 src/assets/editor-icons/*.svg 保持同名同序；组件只负责尺寸
// 与 currentColor 着色。SVG 源文件不含 width/height，由这里控制。
import type { CSSProperties } from "react";

const ICONS = {
  "align-center":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="18" y1="10" x2="6" y2="10"/>\n  <line x1="21" y1="6" x2="3" y2="6"/>\n  <line x1="21" y1="14" x2="3" y2="14"/>\n  <line x1="18" y1="18" x2="6" y2="18"/>\n</svg>',
  "align-justify":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="21" y1="6" x2="3" y2="6"/>\n  <line x1="21" y1="10" x2="3" y2="10"/>\n  <line x1="21" y1="14" x2="3" y2="14"/>\n  <line x1="21" y1="18" x2="3" y2="18"/>\n</svg>',
  "align-left":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="17" y1="10" x2="3" y2="10"/>\n  <line x1="21" y1="6" x2="3" y2="6"/>\n  <line x1="21" y1="14" x2="3" y2="14"/>\n  <line x1="17" y1="18" x2="3" y2="18"/>\n</svg>',
  "align-right":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="21" y1="10" x2="7" y2="10"/>\n  <line x1="21" y1="6" x2="3" y2="6"/>\n  <line x1="21" y1="14" x2="3" y2="14"/>\n  <line x1="21" y1="18" x2="7" y2="18"/>\n</svg>',
  "arrow-down":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="12" y1="5" x2="12" y2="19"/>\n  <polyline points="19 12 12 19 5 12"/>\n</svg>',
  "arrow-up":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="12" y1="19" x2="12" y2="5"/>\n  <polyline points="5 12 12 5 19 12"/>\n</svg>',
  bold: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M7 4h6a4 4 0 0 1 0 8H7z"/>\n  <path d="M7 12h7a4 4 0 0 1 0 8H7z"/>\n</svg>',
  border:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <g stroke="var(--editor-icon-accent, currentColor)">\n    <path d="M5 3a2 2 0 0 0-2 2"/>\n    <path d="M19 3a2 2 0 0 1 2 2"/>\n    <path d="M21 19a2 2 0 0 1-2 2"/>\n    <path d="M5 21a2 2 0 0 1-2-2"/>\n    <path d="M9 3h1"/>\n    <path d="M14 3h1"/>\n    <path d="M9 21h1"/>\n    <path d="M14 21h1"/>\n    <path d="M3 9v1"/>\n    <path d="M21 9v1"/>\n    <path d="M3 14v1"/>\n    <path d="M21 14v1"/>\n  </g>\n</svg>',
  "bullet-list":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="9" y1="6" x2="20" y2="6"/>\n  <line x1="9" y1="12" x2="20" y2="12"/>\n  <line x1="9" y1="18" x2="20" y2="18"/>\n  <circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/>\n  <circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/>\n  <circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/>\n</svg>',
  "clear-format":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M4 7V4h16v3"/>\n  <path d="M5 20h6"/>\n  <path d="M13 4 8 20"/>\n  <path d="m15 15 5 5"/>\n  <path d="m20 15-5 5"/>\n</svg>',
  callout:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="5" y1="5" x2="5" y2="19"/>\n  <line x1="9" y1="7" x2="20" y2="7"/>\n  <line x1="9" y1="12" x2="18" y2="12"/>\n  <line x1="9" y1="17" x2="15" y2="17"/>\n</svg>',
  "caret-down":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="currentColor">\n  <path d="M2.25 4 L6 8.25 L9.75 4 Z"/>\n</svg>',
  lock: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="4" y="11" width="16" height="10" rx="2"/>\n  <path d="M8 11V7a4 4 0 0 1 8 0v4"/>\n</svg>',
  check:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="20 6 9 17 4 12"/>\n</svg>',
  "chevron-down":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="6 9 12 15 18 9"/>\n</svg>',
  "chevron-right":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="9 6 15 12 9 18"/>\n</svg>',
  code: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="16 18 22 12 16 6"/>\n  <polyline points="8 6 2 12 8 18"/>\n</svg>',
  "code-block":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M8 5a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2"/>\n  <path d="M16 5a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2"/>\n</svg>',
  "columns-even":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="18" rx="2"/>\n  <path d="M9 3v18"/>\n  <path d="M15 3v18"/>\n</svg>',
  columns:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="4" width="18" height="16" rx="2"/>\n  <line x1="12" y1="4" x2="12" y2="20"/>\n</svg>',
  comment:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M12 4H5a2 2 0 0 0-2 2v14l4-4h12a2 2 0 0 0 2-2v-2"/>\n  <path d="M18 3v6"/>\n  <path d="M15 6h6"/>\n  <path d="M7 8h6"/>\n  <path d="M7 12h4"/>\n</svg>',
  copy: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="9" y="9" width="12" height="12" rx="2"/>\n  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>\n</svg>',
  crop: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M6 2v14a2 2 0 0 0 2 2h14"/>\n  <path d="M18 22V8a2 2 0 0 0-2-2H2"/>\n</svg>',
  divider:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="7" y1="6" x2="17" y2="6"/>\n  <line x1="3" y1="12" x2="7" y2="12"/>\n  <line x1="10" y1="12" x2="14" y2="12"/>\n  <line x1="17" y1="12" x2="21" y2="12"/>\n  <line x1="7" y1="18" x2="17" y2="18"/>\n</svg>',
  download:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>\n  <polyline points="7 10 12 15 17 10"/>\n  <line x1="12" y1="15" x2="12" y2="3"/>\n</svg>',
  duplicate:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="8" y="8" width="12" height="12" rx="2"/>\n  <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>\n  <line x1="14" y1="11" x2="14" y2="17"/>\n  <line x1="11" y1="14" x2="17" y2="14"/>\n</svg>',
  edit: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M12 20h9"/>\n  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/>\n</svg>',
  "external-link":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M15 3h6v6"/>\n  <path d="M10 14 21 3"/>\n  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>\n</svg>',
  "file-text":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/>\n  <path d="M14 2v4a2 2 0 0 0 2 2h4"/>\n  <line x1="8" y1="13" x2="16" y2="13"/>\n  <line x1="8" y1="17" x2="14" y2="17"/>\n</svg>',
  fill: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z"/>\n  <path d="m5 2 5 5"/>\n  <path d="M2 13h15"/>\n  <path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/>\n  <path d="M4 22h16" stroke="var(--editor-icon-accent, currentColor)" stroke-width="2"/>\n</svg>',
  "grip-vertical":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="9" cy="5" r="1.3" fill="currentColor" stroke="none"/>\n  <circle cx="15" cy="5" r="1.3" fill="currentColor" stroke="none"/>\n  <circle cx="9" cy="12" r="1.3" fill="currentColor" stroke="none"/>\n  <circle cx="15" cy="12" r="1.3" fill="currentColor" stroke="none"/>\n  <circle cx="9" cy="19" r="1.3" fill="currentColor" stroke="none"/>\n  <circle cx="15" cy="19" r="1.3" fill="currentColor" stroke="none"/>\n</svg>',
  help: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="12" cy="12" r="9"/>\n  <path d="M9.6 9.3a2.5 2.5 0 0 1 4.8 1c0 1.8-2.4 2.1-2.4 4.1"/>\n  <circle cx="12" cy="17.2" r="1" fill="currentColor" stroke="none"/>\n</svg>',
  "heading-1":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M4 6v12"/>\n  <path d="M12 6v12"/>\n  <path d="M4 12h8"/>\n  <path d="M17 11.5 19 10v8"/>\n  <path d="M17 18h4"/>\n</svg>',
  "heading-2":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M4 6v12"/>\n  <path d="M12 6v12"/>\n  <path d="M4 12h8"/>\n  <path d="M16 11.5a2.2 2.2 0 0 1 4.2.8c0 1.7-4.2 3.2-4.2 5.7h4.5"/>\n</svg>',
  "heading-3":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M4 6v12"/>\n  <path d="M12 6v12"/>\n  <path d="M4 12h8"/>\n  <path d="M16.5 10.5h3.5l-2 2.8a2.2 2.2 0 1 1-1.7 3.7"/>\n</svg>',
  "heading-4":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M4 6v12"/>\n  <path d="M12 6v12"/>\n  <path d="M4 12h8"/>\n  <path d="M19.5 18v-8l-3.8 5.4h4.8"/>\n</svg>',
  highlight:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m9 11-6 6v3h9l3-3"/>\n  <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>\n</svg>',
  image:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="18" rx="2"/>\n  <circle cx="9" cy="9" r="2"/>\n  <path d="m21 15-4.35-4.35a1.5 1.5 0 0 0-2.12 0L5 20"/>\n</svg>',
  "indent-decrease":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="7 8 3 12 7 16"/>\n  <line x1="21" y1="6" x2="11" y2="6"/>\n  <line x1="21" y1="12" x2="11" y2="12"/>\n  <line x1="21" y1="18" x2="11" y2="18"/>\n</svg>',
  "indent-increase":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="3 8 7 12 3 16"/>\n  <line x1="21" y1="6" x2="11" y2="6"/>\n  <line x1="21" y1="12" x2="11" y2="12"/>\n  <line x1="21" y1="18" x2="11" y2="18"/>\n</svg>',
  italic:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="19" y1="4" x2="10" y2="4"/>\n  <line x1="14" y1="20" x2="5" y2="20"/>\n  <line x1="15" y1="4" x2="9" y2="20"/>\n</svg>',
  link: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>\n  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>\n</svg>',
  "merge-cells":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M9 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-3"/>\n  <path d="M15 8V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-3"/>\n  <path d="M6 12h4.5"/>\n  <path d="m8.5 10 2 2-2 2"/>\n  <path d="M18 12h-4.5"/>\n  <path d="m15.5 10-2 2 2 2"/>\n</svg>',
  "more-horizontal":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/>\n  <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>\n  <circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>\n</svg>',
  "no-color":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="12" cy="12" r="9" stroke-width="1.6"/>\n  <line x1="5.6" y1="18.4" x2="18.4" y2="5.6" stroke-width="1.6"/>\n</svg>',
  "ordered-list":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="10" y1="6" x2="21" y2="6"/>\n  <line x1="10" y1="12" x2="21" y2="12"/>\n  <line x1="10" y1="18" x2="21" y2="18"/>\n  <path d="M4 6h1v4"/>\n  <path d="M4 10h2"/>\n  <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>\n</svg>',
  outline:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="4" y1="6" x2="20" y2="6"/>\n  <line x1="8" y1="12" x2="20" y2="12"/>\n  <line x1="8" y1="18" x2="17" y2="18"/>\n  <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/>\n  <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none"/>\n</svg>',
  paperclip:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>\n</svg>',
  plus: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="12" y1="5" x2="12" y2="19"/>\n  <line x1="5" y1="12" x2="19" y2="12"/>\n</svg>',
  "plus-square":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="18" rx="3"/>\n  <line x1="12" y1="8" x2="12" y2="16"/>\n  <line x1="8" y1="12" x2="16" y2="12"/>\n</svg>',
  refresh:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/>\n  <path d="M21 3v5h-5"/>\n  <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/>\n  <path d="M8 16H3v5"/>\n</svg>',
  sparkles:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>\n  <path d="M5 3v4"/>\n  <path d="M19 17v4"/>\n  <path d="M3 5h4"/>\n  <path d="M17 19h4"/>\n</svg>',
  quote:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" stroke="none">\n  <path d="M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v7c0 2.2-1.4 4-3.5 4.6a.8.8 0 0 1-1-.6l-.2-.6a.8.8 0 0 1 .5-1c1.1-.4 1.7-1.2 1.8-2.4H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v4Z"/>\n  <path d="M19 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v7c0 2.2-1.4 4-3.5 4.6a.8.8 0 0 1-1-.6l-.2-.6a.8.8 0 0 1 .5-1c1.1-.4 1.7-1.2 1.8-2.4H15a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v4Z"/>\n</svg>',
  replace:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m17 2 4 4-4 4"/>\n  <path d="M3 11v-1a4 4 0 0 1 4-4h14"/>\n  <path d="m7 22-4-4 4-4"/>\n  <path d="M21 13v1a4 4 0 0 1-4 4H3"/>\n</svg>',
  maximize:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="15 3 21 3 21 9"/>\n  <polyline points="9 21 3 21 3 15"/>\n  <line x1="21" y1="3" x2="14" y2="10"/>\n  <line x1="3" y1="21" x2="10" y2="14"/>\n</svg>',
  scissors:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="6" cy="6" r="3"/>\n  <circle cx="6" cy="18" r="3"/>\n  <line x1="20" y1="4" x2="8.12" y2="15.88"/>\n  <line x1="14.47" y1="14.48" x2="20" y2="20"/>\n  <line x1="8.12" y1="8.12" x2="12" y2="12"/>\n</svg>',
  sigma:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M18 7V4H6l6 8-6 8h12v-3"/>\n</svg>',
  mermaid:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="7" height="5" rx="1"/>\n  <rect x="14" y="3" width="7" height="5" rx="1"/>\n  <rect x="8.5" y="16" width="7" height="5" rx="1"/>\n  <path d="M6.5 8v2.5a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5V8"/>\n  <line x1="12" y1="12" x2="12" y2="16"/>\n</svg>',
  drawing:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="14" rx="2"/>\n  <path d="M7 21h10"/>\n  <path d="M12 17v4"/>\n  <rect x="6.5" y="6.5" width="4.5" height="3.5" rx="0.8"/>\n  <circle cx="15.5" cy="11.5" r="2"/>\n  <path d="M11 8.5h2.5v3"/>\n</svg>',
  settings:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>\n  <circle cx="12" cy="12" r="3"/>\n</svg>',
  section:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="4" width="18" height="16"/>\n  <line x1="3" y1="9" x2="21" y2="9"/>\n  <line x1="7" y1="13" x2="15" y2="13"/>\n  <line x1="7" y1="16.5" x2="12" y2="16.5"/>\n</svg>',
  snippet:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m12 2 3.5 3.5L12 9 8.5 5.5Z"/>\n  <path d="m12 15 3.5 3.5L12 22l-3.5-3.5Z"/>\n  <path d="m5.5 8.5 3.5 3.5-3.5 3.5L2 12Z"/>\n  <path d="m18.5 8.5 3.5 3.5-3.5 3.5L15 12Z"/>\n</svg>',
  "split-cells":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M4 8V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3"/>\n  <path d="M20 8V5a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-3"/>\n  <path d="M7 12H2"/>\n  <path d="m4 10-2 2 2 2"/>\n  <path d="M17 12h5"/>\n  <path d="m20 10 2 2-2 2"/>\n</svg>',
  strikethrough:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M16 4H9a3 3 0 0 0-2.83 4"/>\n  <path d="M14 12a4 4 0 0 1 0 8H6"/>\n  <line x1="4" y1="12" x2="20" y2="12"/>\n</svg>',
  "table-header-column":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="18" rx="2"/>\n  <path d="M9 5v14H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" fill="currentColor" fill-opacity=".22" stroke="none"/>\n  <path d="M9 3v18"/>\n  <path d="M9 9h12"/>\n  <path d="M9 15h12"/>\n</svg>',
  "table-header-row":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="18" rx="2"/>\n  <path d="M5 3h14a2 2 0 0 1 2 2v4H3V5a2 2 0 0 1 2-2Z" fill="currentColor" fill-opacity=".22" stroke="none"/>\n  <path d="M3 9h18"/>\n  <path d="M9 9v12"/>\n  <path d="M15 9v12"/>\n</svg>',
  "table-row-above":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M3 11h18"/>\n  <path d="M3 16h18"/>\n  <rect x="3" y="11" width="18" height="10" rx="1.5"/>\n  <path d="M12 3v5"/>\n  <path d="M9.5 5.5h5"/>\n</svg>',
  "table-row-below":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M3 8h18"/>\n  <rect x="3" y="3" width="18" height="10" rx="1.5"/>\n  <path d="M12 16v5"/>\n  <path d="M9.5 18.5h5"/>\n</svg>',
  "table-row-delete":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="5" width="18" height="14" rx="2"/>\n  <path d="M3 10h18"/>\n  <path d="M3 14h18"/>\n  <path d="m10 15.5 4 4"/>\n  <path d="m14 15.5-4 4"/>\n</svg>',
  "table-col-before":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="11" y="3" width="10" height="18" rx="1.5"/>\n  <path d="M16 3v18"/>\n  <path d="M5.5 9.5v5"/>\n  <path d="M3 12h5"/>\n</svg>',
  "table-col-after":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="10" height="18" rx="1.5"/>\n  <path d="M8 3v18"/>\n  <path d="M18.5 9.5v5"/>\n  <path d="M16 12h5"/>\n</svg>',
  "table-col-delete":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="5" y="3" width="14" height="18" rx="2"/>\n  <path d="M10 3v18"/>\n  <path d="M14 3v18"/>\n  <path d="m15.5 10 4 4"/>\n  <path d="m19.5 10-4 4"/>\n</svg>',
  // 2026-11-23：Steps/Tabs 插入菜单图标（冻结原型「知识块」组）。
  steps:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="5" cy="6" r="2"/>\n  <circle cx="5" cy="12" r="2"/>\n  <circle cx="5" cy="18" r="2"/>\n  <line x1="10" y1="6" x2="20" y2="6"/>\n  <line x1="10" y1="12" x2="20" y2="12"/>\n  <line x1="10" y1="18" x2="20" y2="18"/>\n</svg>',
  tabs: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="4" width="8" height="4" rx="1"/>\n  <rect x="13" y="4" width="8" height="4" rx="1"/>\n  <rect x="3" y="9" width="18" height="11" rx="2"/>\n</svg>',
  details:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="4" width="18" height="16" rx="2"/>\n  <polyline points="7 8.5 9.5 11 7 13.5"/>\n  <line x1="12" y1="11" x2="17" y2="11"/>\n  <line x1="7" y1="16" x2="17" y2="16"/>\n</svg>',
  table:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="3" y="3" width="18" height="18" rx="2"/>\n  <line x1="3" y1="9" x2="21" y2="9"/>\n  <line x1="3" y1="15" x2="21" y2="15"/>\n  <line x1="9" y1="3" x2="9" y2="21"/>\n  <line x1="15" y1="3" x2="15" y2="21"/>\n</svg>',
  "task-list":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <rect x="4" y="4" width="16" height="16" rx="3"/>\n  <polyline points="8.5 12.2 11 14.8 15.8 9.5"/>\n</svg>',
  "text-color":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M5 17.5 11 5h2l6 12.5"/>\n  <path d="M8.2 12.5h7.6"/>\n  <path d="M4 21.5h16" stroke="var(--editor-icon-accent, currentColor)" stroke-width="3"/>\n</svg>',
  "text-type":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <polyline points="4 7 4 4 20 4 20 7"/>\n  <line x1="9" y1="20" x2="15" y2="20"/>\n  <line x1="12" y1="4" x2="12" y2="20"/>\n</svg>',
  trash:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M3 6h18"/>\n  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>\n  <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>\n  <line x1="10" y1="11" x2="10" y2="17"/>\n  <line x1="14" y1="11" x2="14" y2="17"/>\n</svg>',
  underline:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M6 4v6a6 6 0 0 0 12 0V4"/>\n  <line x1="4" y1="20" x2="20" y2="20"/>\n</svg>',
  redo: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M21 7v6h-6"/>\n  <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13"/>\n</svg>',
  "rotate-ccw":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>\n  <path d="M3 3v5h5"/>\n</svg>',
  "rotate-cw":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/>\n  <path d="M21 3v5h-5"/>\n</svg>',
  undo: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="M3 7v6h6"/>\n  <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>\n</svg>',
  unlink:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <path d="m18.84 12.25 1.72-1.71a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/>\n  <path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/>\n  <line x1="8" y1="2" x2="8" y2="5"/>\n  <line x1="2" y1="8" x2="5" y2="8"/>\n  <line x1="16" y1="19" x2="16" y2="22"/>\n  <line x1="19" y1="16" x2="22" y2="16"/>\n</svg>',
  x: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <line x1="18" y1="6" x2="6" y2="18"/>\n  <line x1="6" y1="6" x2="18" y2="18"/>\n</svg>',
  "zoom-in":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="11" cy="11" r="8"/>\n  <line x1="21" y1="21" x2="16.65" y2="16.65"/>\n  <line x1="11" y1="8" x2="11" y2="14"/>\n  <line x1="8" y1="11" x2="14" y2="11"/>\n</svg>',
  "zoom-out":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n  <circle cx="11" cy="11" r="8"/>\n  <line x1="21" y1="21" x2="16.65" y2="16.65"/>\n  <line x1="8" y1="11" x2="14" y2="11"/>\n</svg>',
} as const;

export type EditorIconName = keyof typeof ICONS;

/**
 * `dangerouslySetInnerHTML` 必须使用稳定对象：React 按引用比较该 prop，
 * 每次渲染新建 `{ __html }` 会重新写入 innerHTML，把 <svg> 节点替换掉。
 * 若替换发生在 mousedown 与 mouseup 之间（例如点击工具栏导致编辑器失焦、
 * 触发一次重渲染），浏览器会因命中节点不同而不再派发 click，表现为
 * “第一次点击无效、第二次才生效”。这里按图标名缓存，保证重渲染不换节点。
 */
const ICON_MARKUP = Object.fromEntries(
  Object.entries(ICONS).map(([name, html]) => [name, { __html: html }]),
) as Record<EditorIconName, { __html: string }>;

export function EditorIcon({
  name,
  size = 16,
  className,
  accent,
}: {
  name: EditorIconName;
  size?: number;
  className?: string;
  accent?: string;
}) {
  const style = {
    width: size,
    height: size,
    ...(accent ? { "--editor-icon-accent": accent } : {}),
  } as CSSProperties;
  return (
    <span
      className={`editor-icon${className ? ` ${className}` : ""}`}
      style={style}
      aria-hidden="true"
      dangerouslySetInnerHTML={ICON_MARKUP[name]}
    />
  );
}
