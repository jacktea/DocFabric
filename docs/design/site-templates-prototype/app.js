/* AirPLM 协同云 — 纯净站点预览引擎与交互实现
 * 覆盖：5 套模板切换 / 明暗系统模式 / 自定义主色对比度自适应 /
 *       Cmd+K 检索 / Scrollspy + 锚点复制 / 代码复制 & Tabs / Lightbox / Excerpt Popover / 移动抽屉
 */
(function (global) {
  "use strict";

  var data = global.DocFabricProto.data;
  var TEMPLATES = data.TEMPLATES;
  var DOCUMENTS = data.DOCUMENTS;
  var API_ENDPOINTS = data.API_ENDPOINTS;
  var FAQS = data.FAQS;
  var HOME_CATEGORIES = data.HOME_CATEGORIES;
  var PARTNER_SCENARIOS = data.PARTNER_SCENARIOS;
  var NAV_TREE = data.NAV_TREE;
  var RECENT_UPDATES = data.RECENT_UPDATES;
  var highlightCode = data.highlightCode;
  var esc = data.escapeHtml;

  var DEFAULT_STATE = {
    template: "help-center",
    page: "home", // home | doc | api | faq
    docId: "multi-site-runtime",
    apiId: "create-publication",
    faqId: "faq-build-vs-activate",
    mode: "light", // light | dark | system
    homeMode: "portal", // portal | first-doc
    width: "standard", // standard | wide
    announce: true,
    logo: true,
    hasApi: true,
    hasFaq: true,
    brand: "", // 空表示采用模板默认色板
  };

  var state = Object.assign({}, DEFAULT_STATE);
  var activeTabs = {}; // tabGroupId -> tabId
  var activeApiLang = "curl";
  var activeHeroApiId = "create-publication";
  var openFaqIds = { "faq-build-vs-activate": true };
  var collapsedNavIds = {};
  var faqCategory = "all";
  var faqSearchQuery = "";
  var toastTimer = null;
  var scrollSpyObserver = null;
  var lastFocusedBeforeModal = null;
  var cmdkSelectedIdx = 0;
  var cmdkCurrentList = [];

  /* =========================================================
   * 统一 16/18px 线框 SVG 图标集（stroke-width="1.5"）
   * ========================================================= */
  function icon(name, size) {
    var s = size || 16;
    var paths = {
      search:
        '<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path>',
      sun: '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"></path>',
      moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>',
      monitor:
        '<rect x="2" y="3" width="20" height="14" rx="2"></rect><path d="M8 21h8m-4-4v4"></path>',
      menu: '<path d="M4 6h16M4 12h16M4 18h16"></path>',
      arrowRight: '<path d="M5 12h14m-6-6 6 6-6 6"></path>',
      chevronDown: '<path d="m6 9 6 6 6-6"></path>',
      copy: '<rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
      check: '<path d="M20 6 9 17l-5-5"></path>',
      info: '<circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4m0-4h.01"></path>',
      warn: '<path d="m10.29 3.86-8.2 14.2A2 2 0 0 0 3.82 21h16.36a2 2 0 0 0 1.73-2.94l-8.2-14.2a2 2 0 0 0-3.42 0z"></path><path d="M12 9v4m0 4h.01"></path>',
      compass:
        '<circle cx="12" cy="12" r="10"></circle><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"></polygon>',
      server:
        '<rect x="2" y="3" width="20" height="8" rx="2"></rect><rect x="2" y="13" width="20" height="8" rx="2"></rect><path d="M6 7h.01M6 17h.01"></path>',
      shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>',
      zoom: '<circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35M11 8v6m-3-3h6"></path>',
      quote:
        '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"></path><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"></path>',
      external:
        '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6m4-3h6v6m-11 5L21 3"></path>',
      file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6"></path>',
      brandMark:
        '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4H12v16H6.5A2.5 2.5 0 0 0 4 22V6.5z"></path><path d="M20 6.5A2.5 2.5 0 0 0 17.5 4H12v16h5.5a2.5 2.5 0 0 1 2.5 2V6.5z"></path>',
    };
    return (
      '<svg width="' +
      s +
      '" height="' +
      s +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (paths[name] || "") +
      "</svg>"
    );
  }

  /* =========================================================
   * WCAG 亮度与对比度计算（支持自定义 brandPrimary）
   * ========================================================= */
  function parseHex(hex) {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex || "")) return null;
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }

  function toHex(rgb) {
    return (
      "#" +
      rgb
        .map(function (c) {
          var v = Math.max(0, Math.min(255, Math.round(c)));
          return (v < 16 ? "0" : "") + v.toString(16);
        })
        .join("")
    );
  }

  function luminance(rgb) {
    var a = rgb.map(function (v) {
      var c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  }

  function contrastRatio(hexA, hexB) {
    var a = parseHex(hexA);
    var b = parseHex(hexB);
    if (!a || !b) return 1;
    var l1 = luminance(a);
    var l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function mixRgb(rgb, targetRgb, t) {
    return [
      rgb[0] + (targetRgb[0] - rgb[0]) * t,
      rgb[1] + (targetRgb[1] - rgb[1]) * t,
      rgb[2] + (targetRgb[2] - rgb[2]) * t,
    ];
  }

  function ensureContrast(hex, bgHex, towardHex, minRatio) {
    var rgb = parseHex(hex);
    var target = parseHex(towardHex);
    if (!rgb || !target) return hex;
    if (contrastRatio(hex, bgHex) >= minRatio) return hex;
    for (var step = 1; step <= 20; step++) {
      var candidate = toHex(mixRgb(rgb, target, step / 20));
      if (contrastRatio(candidate, bgHex) >= minRatio) return candidate;
    }
    return towardHex;
  }

  function resolvedMode() {
    if (state.mode === "system") {
      return global.matchMedia &&
        global.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    }
    return state.mode === "dark" ? "dark" : "light";
  }

  function applyThemeToDocument() {
    var root = document.documentElement;
    var mode = resolvedMode();
    var tpl = TEMPLATES[state.template] ? state.template : "help-center";
    root.setAttribute("data-template", tpl);
    root.setAttribute("data-mode", mode);
    root.setAttribute(
      "data-width",
      state.width === "wide" ? "wide" : "standard",
    );

    var custom = parseHex(state.brand) ? state.brand : "";
    if (!custom) {
      root.style.removeProperty("--brand-primary");
      root.style.removeProperty("--brand-ink");
      root.style.removeProperty("--brand-on-solid");
      root.style.removeProperty("--brand-tint");
      root.style.removeProperty("--brand-tint-border");
      return;
    }

    if (mode === "light") {
      var inkLight = ensureContrast(custom, "#FFFFFF", "#0F172A", 4.6);
      var onSolidLight =
        contrastRatio(custom, "#FFFFFF") >= contrastRatio(custom, "#0F172A")
          ? "#FFFFFF"
          : "#0F172A";
      var rgbLight = parseHex(custom);
      root.style.setProperty("--brand-primary", custom);
      root.style.setProperty("--brand-ink", inkLight);
      root.style.setProperty("--brand-on-solid", onSolidLight);
      root.style.setProperty(
        "--brand-tint",
        "rgba(" +
          rgbLight[0] +
          "," +
          rgbLight[1] +
          "," +
          rgbLight[2] +
          ",0.09)",
      );
      root.style.setProperty(
        "--brand-tint-border",
        "rgba(" +
          rgbLight[0] +
          "," +
          rgbLight[1] +
          "," +
          rgbLight[2] +
          ",0.28)",
      );
    } else {
      var darkCardBg = "#161F30";
      var adaptedDark = ensureContrast(custom, darkCardBg, "#F1F5F9", 4.8);
      var onSolidDark =
        contrastRatio(adaptedDark, "#090D11") >=
        contrastRatio(adaptedDark, "#FFFFFF")
          ? "#090D11"
          : "#FFFFFF";
      var rgbDark = parseHex(adaptedDark);
      root.style.setProperty("--brand-primary", adaptedDark);
      root.style.setProperty("--brand-ink", adaptedDark);
      root.style.setProperty("--brand-on-solid", onSolidDark);
      root.style.setProperty(
        "--brand-tint",
        "rgba(" + rgbDark[0] + "," + rgbDark[1] + "," + rgbDark[2] + ",0.15)",
      );
      root.style.setProperty(
        "--brand-tint-border",
        "rgba(" + rgbDark[0] + "," + rgbDark[1] + "," + rgbDark[2] + ",0.35)",
      );
    }
  }

  function effectivePage() {
    if (state.page === "home" && state.homeMode === "first-doc") {
      return "doc";
    }
    if (state.page === "api" && !state.hasApi) return "home";
    if (state.page === "faq" && !state.hasFaq) return "home";
    return state.page;
  }

  /* =========================================================
   * SVG 架构拓扑图（同步响应浅/深色 Token，支持 Lightbox 放大）
   * ========================================================= */
  function topologySvg() {
    return (
      '<svg viewBox="0 0 780 260" role="img" aria-label="AirPLM 多站点发布与运行时请求拓扑图" style="display:block;width:100%;height:auto;font-family:var(--font-sans);">' +
      '<rect x="1" y="1" width="778" height="258" rx="12" fill="var(--card-bg)" stroke="var(--border)" stroke-width="1.5"/>' +
      // Node 1: 读者浏览器
      '<rect x="28" y="84" width="150" height="92" rx="10" fill="var(--surface-bg)" stroke="var(--border-strong)" stroke-width="1.5"/>' +
      '<text x="103" y="118" text-anchor="middle" font-size="13" font-weight="600" fill="var(--text-primary)">读者浏览器</text>' +
      '<text x="103" y="140" text-anchor="middle" font-size="11.5" fill="var(--text-muted)">help.example.com</text>' +
      '<text x="103" y="158" text-anchor="middle" font-size="11.5" fill="var(--text-muted)">/s/{slug} · ⌘K 搜索</text>' +
      // Arrow 1 -> 2
      '<line x1="178" y1="130" x2="236" y2="130" stroke="var(--brand-primary)" stroke-width="2"/>' +
      '<polygon points="236,125 246,130 236,135" fill="var(--brand-primary)"/>' +
      // Node 2: SiteRenderer
      '<rect x="248" y="64" width="214" height="132" rx="10" fill="var(--brand-tint)" stroke="var(--brand-primary)" stroke-width="1.5"/>' +
      '<text x="355" y="96" text-anchor="middle" font-size="14" font-weight="600" fill="var(--text-primary)">SiteRenderer 多站点节点</text>' +
      '<text x="355" y="118" text-anchor="middle" font-size="11.5" fill="var(--text-secondary)">无状态路由解析 (3s TTL)</text>' +
      '<rect x="268" y="132" width="174" height="22" rx="5" fill="var(--card-bg)" stroke="var(--border)"/>' +
      '<text x="355" y="147" text-anchor="middle" font-size="11" fill="var(--text-secondary)">公开站：SHA-256 静态物化</text>' +
      '<rect x="268" y="160" width="174" height="22" rx="5" fill="var(--card-bg)" stroke="var(--border)"/>' +
      '<text x="355" y="175" text-anchor="middle" font-size="11" fill="var(--text-secondary)">受限站：no-store + 同源鉴权</text>' +
      // Arrow 2 -> Core & Object Store
      '<path d="M462 104 L536 74" stroke="var(--border-strong)" stroke-width="1.5" fill="none"/>' +
      '<polygon points="534,69 544,71 537,79" fill="var(--border-strong)"/>' +
      '<path d="M462 156 L536 186" stroke="var(--border-strong)" stroke-width="1.5" fill="none"/>' +
      '<polygon points="537,181 544,189 534,191" fill="var(--border-strong)"/>' +
      // Node 3: Knowledge Core
      '<rect x="546" y="34" width="206" height="82" rx="10" fill="var(--surface-bg)" stroke="var(--border-strong)" stroke-width="1.5"/>' +
      '<text x="649" y="64" text-anchor="middle" font-size="13" font-weight="600" fill="var(--text-primary)">Knowledge Core</text>' +
      '<text x="649" y="84" text-anchor="middle" font-size="11.5" fill="var(--text-muted)">/internal/runtime/resolve</text>' +
      '<text x="649" y="102" text-anchor="middle" font-size="11.5" fill="var(--brand-ink)">主动推送 /_internal/invalidate</text>' +
      // Node 4: 不可变制品库 & 索引
      '<rect x="546" y="144" width="206" height="82" rx="10" fill="var(--surface-bg)" stroke="var(--border-strong)" stroke-width="1.5"/>' +
      '<text x="649" y="174" text-anchor="middle" font-size="13" font-weight="600" fill="var(--text-primary)">不可变制品与隔离索引</text>' +
      '<text x="649" y="194" text-anchor="middle" font-size="11.5" fill="var(--text-muted)">Publication V3 (S3/RustFS)</text>' +
      '<text x="649" y="212" text-anchor="middle" font-size="11.5" fill="var(--text-muted)">读者端独立 Meilisearch 索引</text>' +
      "</svg>"
    );
  }

  /* =========================================================
   * Header & Footer 渲染
   * ========================================================= */
  function renderAnnouncement(tpl) {
    if (!state.announce || !tpl.announcement) return "";
    var a = tpl.announcement;
    var targetPage =
      a.targetPage === "api" && !state.hasApi ? "doc" : a.targetPage;
    var targetDoc =
      a.targetPage === "api" && !state.hasApi
        ? "multi-site-runtime"
        : a.targetDocId || "";
    var linkLabel =
      a.targetPage === "api" && !state.hasApi ? "阅读接入指南" : a.linkLabel;
    return (
      '<aside class="site-announcement" aria-label="站点公告">' +
      '<div class="site-announcement-inner">' +
      '<span class="site-announcement-text">' +
      '<span class="site-announcement-dot" aria-hidden="true"></span>' +
      "<span>" +
      esc(a.text) +
      "</span>" +
      "</span>" +
      '<a href="#announcement" class="site-announcement-link" data-nav-page="' +
      esc(targetPage) +
      '" data-nav-doc="' +
      esc(targetDoc) +
      '">' +
      esc(linkLabel) +
      icon("arrowRight", 14) +
      "</a>" +
      "</div>" +
      "</aside>"
    );
  }

  function renderHeader(tpl, curPage) {
    var mode = resolvedMode();
    var modeIcon =
      state.mode === "system"
        ? icon("monitor", 16)
        : mode === "dark"
          ? icon("moon", 16)
          : icon("sun", 16);
    var modeTitle =
      state.mode === "system"
        ? "跟随系统（点击切换）"
        : mode === "dark"
          ? "深色模式（点击切换）"
          : "浅色模式（点击切换）";

    var extHtml = (tpl.headerLinks || [])
      .filter(function (link) {
        if (link.page === "api" && !state.hasApi) return false;
        if (link.page === "faq" && !state.hasFaq) return false;
        return true;
      })
      .map(function (link) {
        if (link.page) {
          return (
            '<a href="#nav" class="header-ext-link" data-nav-page="' +
            esc(link.page) +
            '">' +
            esc(link.label) +
            "</a>"
          );
        }
        return (
          '<a href="' +
          esc(link.href) +
          '" class="header-ext-link" data-demo-link="' +
          esc(link.label) +
          '">' +
          esc(link.label) +
          icon("external", 13) +
          "</a>"
        );
      })
      .join("");

    return (
      '<header class="site-header">' +
      '<div class="header-inner">' +
      '<div class="header-left">' +
      '<button type="button" class="mobile-nav-btn" data-open-drawer aria-label="打开导航菜单">' +
      icon("menu", 18) +
      "</button>" +
      '<a href="#home" class="brand-link" data-nav-page="home">' +
      (state.logo
        ? '<span class="brand-logo-mark">' + icon("brandMark", 16) + "</span>"
        : "") +
      '<span class="brand-title">AirPLM 协同云</span>' +
      '<span class="brand-subtitle">' +
      esc(tpl.subtitle) +
      "</span>" +
      "</a>" +
      '<nav class="header-nav" aria-label="主导航">' +
      '<a href="#home" class="header-nav-item" data-nav-page="home" ' +
      (curPage === "home" ? 'aria-current="page"' : "") +
      ">概览</a>" +
      '<a href="#docs" class="header-nav-item" data-nav-page="doc" data-nav-doc="' +
      esc(state.docId) +
      '" ' +
      (curPage === "doc" ? 'aria-current="page"' : "") +
      ">产品文档</a>" +
      (state.hasApi
        ? '<a href="#api" class="header-nav-item" data-nav-page="api" data-nav-api="' +
          esc(state.apiId) +
          '" ' +
          (curPage === "api" ? 'aria-current="page"' : "") +
          ">API 参考</a>"
        : "") +
      (state.hasFaq
        ? '<a href="#faq" class="header-nav-item" data-nav-page="faq" ' +
          (curPage === "faq" ? 'aria-current="page"' : "") +
          ">FAQ</a>"
        : "") +
      "</nav>" +
      "</div>" +
      '<div class="header-right">' +
      '<div class="header-ext-links">' +
      extHtml +
      "</div>" +
      '<button type="button" class="search-trigger" data-open-cmdk>' +
      '<span class="search-trigger-left">' +
      icon("search", 15) +
      '<span class="search-trigger-text">快速搜索文档</span>' +
      "</span>" +
      '<span class="kbd" aria-hidden="true">⌘K</span>' +
      "</button>" +
      '<button type="button" class="icon-btn" data-cycle-mode title="' +
      esc(modeTitle) +
      '" aria-label="' +
      esc(modeTitle) +
      '">' +
      modeIcon +
      "</button>" +
      "</div>" +
      "</div>" +
      "</header>"
    );
  }

  function renderFooter(tpl) {
    var cols = (tpl.footerColumns || [])
      .map(function (col) {
        var links = col.links
          .filter(function (item) {
            if (item.page === "api" && !state.hasApi) return false;
            if (item.page === "faq" && !state.hasFaq) return false;
            return true;
          })
          .map(function (item) {
            if (item.page) {
              return (
                '<li><a href="#footer" class="footer-col-link" data-nav-page="' +
                esc(item.page) +
                '" data-nav-doc="' +
                esc(item.docId || "") +
                '">' +
                esc(item.label) +
                "</a></li>"
              );
            }
            return (
              '<li><a href="' +
              esc(item.href) +
              '" class="footer-col-link" data-demo-link="' +
              esc(item.label) +
              '">' +
              esc(item.label) +
              "</a></li>"
            );
          })
          .join("");
        if (!links) return "";
        return (
          "<div>" +
          '<h2 class="footer-col-title">' +
          esc(col.title) +
          "</h2>" +
          '<ul class="footer-col-list">' +
          links +
          "</ul>" +
          "</div>"
        );
      })
      .join("");

    return (
      '<footer class="site-footer">' +
      '<div class="footer-inner">' +
      '<div class="footer-brand-col">' +
      '<div class="footer-brand-name">AirPLM 协同云 · ' +
      esc(tpl.label) +
      "</div>" +
      '<p class="footer-copy">' +
      esc(tpl.footerCopyright) +
      "</p>" +
      "</div>" +
      '<div class="footer-cols">' +
      cols +
      "</div>" +
      "</div>" +
      "</footer>"
    );
  }

  /* =========================================================
   * 5 套差异化首页渲染
   * ========================================================= */
  function renderHelpCenterHome(tpl) {
    var chips = (tpl.quickTopics || [])
      .filter(function (chip) {
        if (chip.page === "api" && !state.hasApi) return false;
        if (chip.page === "faq" && !state.hasFaq) return false;
        return true;
      })
      .map(function (chip) {
        return (
          '<button type="button" class="hc-chip" data-nav-page="' +
          esc(chip.page) +
          '" data-nav-doc="' +
          esc(chip.docId || "") +
          '" data-nav-api="' +
          esc(chip.apiId || "") +
          '">' +
          esc(chip.label) +
          "</button>"
        );
      })
      .join("");

    var cards = HOME_CATEGORIES.map(function (cat) {
      var links = cat.links
        .map(function (l) {
          return (
            '<li><a href="#doc" class="hc-card-link" data-nav-page="doc" data-nav-doc="' +
            esc(l.docId) +
            '"><span>' +
            esc(l.label) +
            "</span>" +
            icon("arrowRight", 14) +
            "</a></li>"
          );
        })
        .join("");
      return (
        '<article class="hc-card">' +
        '<div class="hc-card-head">' +
        '<span class="hc-card-icon">' +
        icon(cat.icon, 18) +
        "</span>" +
        '<span class="hc-card-count tabular">' +
        cat.docCount +
        " 篇文档</span>" +
        "</div>" +
        '<h3 class="hc-card-title">' +
        esc(cat.title) +
        "</h3>" +
        '<p class="hc-card-desc">' +
        esc(cat.summary) +
        "</p>" +
        '<ul class="hc-card-links">' +
        links +
        "</ul>" +
        "</article>"
      );
    }).join("");

    var faqItems = FAQS.slice(0, 4)
      .map(function (faq) {
        var open = !!openFaqIds[faq.id];
        return (
          '<div class="faq-item">' +
          '<button type="button" class="faq-btn" data-toggle-faq="' +
          esc(faq.id) +
          '" aria-expanded="' +
          (open ? "true" : "false") +
          '">' +
          '<span class="faq-q-left">' +
          '<span class="faq-cat-pill">' +
          esc(faq.category) +
          "</span>" +
          "<span>" +
          esc(faq.question) +
          "</span>" +
          "</span>" +
          icon("chevronDown", 16) +
          "</button>" +
          (open ? '<div class="faq-panel">' + esc(faq.answer) + "</div>" : "") +
          "</div>"
        );
      })
      .join("");

    var faqSection = state.hasFaq
      ? '<section class="home-section" aria-labelledby="hc-faq-heading">' +
        '<div class="home-section-head">' +
        '<h2 id="hc-faq-heading" class="home-section-title">精选常见问题 FAQ</h2>' +
        '<a href="#faq" class="site-announcement-link tabular" data-nav-page="faq" style="font-size:13px">浏览全部常见问题（共 ' +
        FAQS.length +
        " 条）" +
        icon("arrowRight", 14) +
        "</a>" +
        "</div>" +
        '<div class="faq-list">' +
        faqItems +
        "</div>" +
        "</section>"
      : "";

    var secondarySupportBtn = state.hasApi
      ? '<a href="#api" class="btn btn-secondary btn-sm" data-nav-page="api">浏览 API 参考</a>'
      : state.hasFaq
        ? '<a href="#faq" class="btn btn-secondary btn-sm" data-nav-page="faq">浏览全部 FAQ</a>'
        : "";

    return (
      '<main id="reader-main" class="home-container">' +
      '<section class="hc-hero">' +
      '<div class="hc-hero-inner">' +
      '<h1 class="hc-hero-title">' +
      esc(tpl.heroTitle) +
      "</h1>" +
      '<p class="hc-hero-sub">' +
      esc(tpl.heroSubtitle) +
      "</p>" +
      '<button type="button" class="hc-search-bar" data-open-cmdk style="width:100%">' +
      icon("search", 18) +
      '<span class="hc-search-placeholder">输入关键词搜索文档、常见问题或 API 参数…</span>' +
      '<span class="kbd">⌘K</span>' +
      "</button>" +
      '<div class="hc-quick-chips">' +
      chips +
      "</div>" +
      "</div>" +
      "</section>" +
      '<section class="home-section" aria-labelledby="hc-cat-heading">' +
      '<div class="home-section-head">' +
      '<h2 id="hc-cat-heading" class="home-section-title">按主题浏览文档</h2>' +
      '<span class="home-section-meta tabular">共 3 个核心专题</span>' +
      "</div>" +
      '<div class="hc-card-grid">' +
      cards +
      "</div>" +
      "</section>" +
      faqSection +
      '<section class="hc-support-strip" aria-labelledby="hc-support-title">' +
      "<div>" +
      '<h2 id="hc-support-title" style="margin:0 0 4px;font-size:16px;font-weight:600">需要进一步技术协助</h2>' +
      "<p>您可以直接阅读完整多站点配置手册" +
      (state.hasApi
        ? "，或查看开放 API 参考文档"
        : state.hasFaq
          ? "，或查阅常见问题解答"
          : "") +
      "</p>" +
      "</div>" +
      '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
      '<a href="#doc" class="btn btn-primary btn-sm" data-nav-page="doc" data-nav-doc="multi-site-runtime">阅读多站点配置指南</a>' +
      secondarySupportBtn +
      "</div>" +
      "</section>" +
      "</main>"
    );
  }

  function renderDeveloperPortalHome(tpl) {
    var activeEp =
      API_ENDPOINTS.find(function (e) {
        return e.id === activeHeroApiId;
      }) || API_ENDPOINTS[0];

    var heroEpLabels = {
      "create-publication": "构建快照",
      "activate-publication": "激活回滚",
      "list-entrypoints": "查询入口",
    };
    var epTabs = API_ENDPOINTS.slice(0, 3)
      .map(function (ep) {
        var selected = ep.id === activeEp.id;
        return (
          '<button type="button" class="dev-inspect-tab" data-hero-api="' +
          esc(ep.id) +
          '" role="tab" aria-selected="' +
          (selected ? "true" : "false") +
          '">' +
          esc(ep.method + " " + (heroEpLabels[ep.id] || ep.tag)) +
          "</button>"
        );
      })
      .join("");

    var guides = [
      {
        idx: "01",
        title: "快速接入与首个发布流水线",
        desc: "创建项目空间、锁定已批准修订并触发首份 Publication V3 快照。",
        docId: "quickstart",
      },
      {
        idx: "02",
        title: "多站点运行时与失效推送",
        desc: "配置无状态 SiteRenderer，实现 30ms 内跨实例切换激活版本与回滚。",
        docId: "multi-site-runtime",
      },
      {
        idx: "03",
        title: "同源网关与受限身份校验",
        desc: "集成 OIDC SSO、同源检索代理与零缓存安全响应头。",
        docId: "access-control",
      },
    ];

    var guideCards = guides
      .map(function (g) {
        return (
          '<a href="#guide" class="dev-guide-card" data-nav-page="doc" data-nav-doc="' +
          esc(g.docId) +
          '">' +
          '<span class="dev-guide-index tabular">' +
          g.idx +
          "</span>" +
          '<h3 class="dev-guide-title">' +
          esc(g.title) +
          "</h3>" +
          '<p class="dev-guide-desc">' +
          esc(g.desc) +
          "</p>" +
          "</a>"
        );
      })
      .join("");

    var rows = API_ENDPOINTS.map(function (ep) {
      var mClass = ep.method === "GET" ? "method-get" : "method-post";
      return (
        "<tr>" +
        '<td><span class="method-badge ' +
        mClass +
        '">' +
        esc(ep.method) +
        "</span></td>" +
        '<td class="mono-path">' +
        esc(ep.path) +
        "</td>" +
        "<td>" +
        esc(ep.summary) +
        "</td>" +
        '<td style="text-align:right">' +
        '<a href="#api" class="btn btn-sm btn-secondary" data-nav-page="api" data-nav-api="' +
        esc(ep.id) +
        '">查看契约</a>' +
        "</td>" +
        "</tr>"
      );
    }).join("");

    var fallbackTabsBlock =
      DOCUMENTS["multi-site-runtime"].sections[2].blocks[1];
    var fallbackCurTabId =
      activeTabs[fallbackTabsBlock.id] || fallbackTabsBlock.tabs[0].id;
    var fallbackCurTab =
      fallbackTabsBlock.tabs.find(function (t) {
        return t.id === fallbackCurTabId;
      }) || fallbackTabsBlock.tabs[0];

    var rightInspectCard = state.hasApi
      ? '<div class="dev-inspect-card">' +
        '<div class="dev-inspect-head">' +
        '<div class="dev-inspect-tabs" role="tablist" aria-label="API 速查切换">' +
        epTabs +
        "</div>" +
        '<button type="button" class="copy-code-btn" data-copy-text="' +
        esc(activeEp.examples.curl) +
        '">' +
        icon("copy", 13) +
        "<span>复制</span></button>" +
        "</div>" +
        '<div class="dev-inspect-route">' +
        '<span class="method-badge ' +
        (activeEp.method === "GET" ? "method-get" : "method-post") +
        '">' +
        esc(activeEp.method) +
        "</span>" +
        "<span>" +
        esc(activeEp.path) +
        "</span>" +
        "</div>" +
        '<pre class="dev-inspect-pre" tabindex="0" role="region" aria-label="接口请求示例代码"><code>' +
        highlightCode(activeEp.examples.curl, "bash") +
        "</code></pre>" +
        "</div>"
      : '<div class="dev-inspect-card">' +
        '<div class="dev-inspect-head">' +
        '<div class="dev-inspect-tabs" role="tablist" aria-label="快速部署示例">' +
        fallbackTabsBlock.tabs
          .map(function (t) {
            return (
              '<button type="button" class="dev-inspect-tab" role="tab" aria-selected="' +
              (t.id === fallbackCurTab.id ? "true" : "false") +
              '" data-tab-group="' +
              esc(fallbackTabsBlock.id) +
              '" data-tab-id="' +
              esc(t.id) +
              '">' +
              esc(t.label) +
              "</button>"
            );
          })
          .join("") +
        "</div>" +
        '<button type="button" class="copy-code-btn" data-copy-text="' +
        esc(fallbackCurTab.code) +
        '">' +
        icon("copy", 13) +
        "<span>复制</span></button>" +
        "</div>" +
        '<div class="dev-inspect-route">' +
        '<span class="kdoc-code-lang">' +
        esc(fallbackCurTab.lang.toUpperCase()) +
        "</span>" +
        "<span>" +
        esc(fallbackCurTab.filename) +
        "</span>" +
        "</div>" +
        '<pre class="dev-inspect-pre" tabindex="0" role="region" aria-label="快速部署配置示例"><code>' +
        highlightCode(fallbackCurTab.code, fallbackCurTab.lang) +
        "</code></pre>" +
        "</div>";

    var secondaryHeroBtn = state.hasApi
      ? '<a href="#api" class="btn btn-secondary" data-nav-page="api">打开 API 参考</a>'
      : state.hasFaq
        ? '<a href="#faq" class="btn btn-secondary" data-nav-page="faq">浏览常见问题</a>'
        : "";

    var apiRegistrySection = state.hasApi
      ? '<section class="home-section" aria-labelledby="dev-api-h">' +
        '<div class="home-section-head">' +
        '<h2 id="dev-api-h" class="home-section-title">API 契约清单</h2>' +
        '<a href="#api" data-nav-page="api" style="font-size:13px">进入完整双栏 API 参考 →</a>' +
        "</div>" +
        '<div class="api-registry-table-wrap">' +
        '<table class="api-registry-table">' +
        "<thead><tr><th>方法</th><th>接口路径</th><th>功能说明</th><th></th></tr></thead>" +
        "<tbody>" +
        rows +
        "</tbody>" +
        "</table>" +
        "</div>" +
        "</section>"
      : "";

    return (
      '<main id="reader-main" class="home-container">' +
      '<section class="dev-hero">' +
      "<div>" +
      '<span class="dev-kicker tabular">' +
      (state.hasApi
        ? "OpenAPI 0.80.0 · Publication V3"
        : "SiteRenderer · Publication V3") +
      "</span>" +
      '<h1 class="dev-hero-title">' +
      esc(tpl.heroTitle) +
      "</h1>" +
      '<p class="dev-hero-sub">' +
      esc(tpl.heroSubtitle) +
      "</p>" +
      '<div class="dev-hero-actions">' +
      '<a href="#quickstart" class="btn btn-primary" data-nav-page="doc" data-nav-doc="multi-site-runtime">阅读开发指南' +
      icon("arrowRight", 16) +
      "</a>" +
      secondaryHeroBtn +
      "</div>" +
      '<div class="dev-cli-bar">' +
      "<code>" +
      esc(tpl.cliCommand) +
      "</code>" +
      '<button type="button" class="btn btn-sm btn-secondary" data-copy-text="' +
      esc(tpl.cliCommand) +
      '">' +
      icon("copy", 14) +
      "<span>复制</span></button>" +
      "</div>" +
      "</div>" +
      rightInspectCard +
      "</section>" +
      '<section class="home-section" aria-labelledby="dev-guides-h">' +
      '<div class="home-section-head">' +
      '<h2 id="dev-guides-h" class="home-section-title">核心工程指南</h2>' +
      '<span class="home-section-meta">从配置到上线的完整路径</span>' +
      "</div>" +
      '<div class="dev-guide-grid">' +
      guideCards +
      "</div>" +
      "</section>" +
      apiRegistrySection +
      "</main>"
    );
  }

  function renderInternalKnowledgeHome(tpl) {
    var pinned = [
      {
        title: "配置多站点运行时与受管入口",
        space: "基础设施与发布",
        rev: "r18",
        docId: "multi-site-runtime",
      },
      {
        title: "受限站点鉴权与访问策略",
        space: "安全与身份",
        rev: "r14",
        docId: "access-control",
      },
      {
        title: "快速入门指南",
        space: "产品基础",
        rev: "r9",
        docId: "quickstart",
      },
    ];
    if (state.hasApi) {
      pinned.push({
        title: "REST API 契约手册",
        space: "开放平台",
        rev: "v0.80",
        apiId: "create-publication",
      });
    } else if (state.hasFaq) {
      pinned.push({
        title: "常见问题汇总 FAQ",
        space: "项目级 FAQ",
        rev: FAQS.length + " 条",
        faqPage: true,
      });
    }

    var pinnedHtml = pinned
      .map(function (item) {
        var pageType = item.apiId ? "api" : item.faqPage ? "faq" : "doc";
        return (
          '<a href="#pinned" class="ik-pinned-card" data-nav-page="' +
          pageType +
          '" data-nav-doc="' +
          esc(item.docId || "") +
          '" data-nav-api="' +
          esc(item.apiId || "") +
          '">' +
          '<div class="ik-pinned-meta">' +
          "<span>" +
          esc(item.space) +
          "</span>" +
          '<span class="ik-rev-pill tabular">' +
          esc(item.rev) +
          "</span>" +
          "</div>" +
          '<div class="ik-pinned-title">' +
          esc(item.title) +
          "</div>" +
          "</a>"
        );
      })
      .join("");

    var treeGroups = NAV_TREE.map(function (sec) {
      var visibleItems = sec.items.filter(function (item) {
        return !(item.kind === "api" && !state.hasApi);
      });
      if (!visibleItems.length) return "";
      var rows = visibleItems
        .map(function (item) {
          var children = (item.children || [])
            .map(function (ch) {
              return (
                '<a href="#tree" class="ik-tree-row ik-tree-child" data-nav-page="doc" data-nav-doc="' +
                esc(ch.docId) +
                '">' +
                "<span>" +
                esc(ch.label) +
                "</span>" +
                '<span class="ik-rev-pill tabular">' +
                esc(ch.revision) +
                "</span>" +
                "</a>"
              );
            })
            .join("");
          return (
            '<a href="#tree" class="ik-tree-row" data-nav-page="' +
            (item.kind === "api" ? "api" : "doc") +
            '" data-nav-doc="' +
            esc(item.docId || "") +
            '" data-nav-api="' +
            esc(item.apiId || "") +
            '">' +
            "<span>" +
            esc(item.label) +
            "</span>" +
            '<span class="ik-rev-pill tabular">' +
            esc(item.revision) +
            "</span>" +
            "</a>" +
            children
          );
        })
        .join("");
      return (
        "<div>" +
        '<div class="ik-tree-group-title">' +
        esc(sec.label) +
        "</div>" +
        rows +
        "</div>"
      );
    }).join("");

    var updatesHtml = RECENT_UPDATES.map(function (u) {
      return (
        '<a href="#recent" class="ik-update-row" data-nav-page="doc" data-nav-doc="' +
        esc(u.docId) +
        '">' +
        "<div>" +
        '<div style="font-size:14px;font-weight:500;color:var(--text-primary)">' +
        esc(u.title) +
        "</div>" +
        '<div style="font-size:12px;color:var(--text-muted)">' +
        esc(u.space + " · 受众：" + u.audience) +
        "</div>" +
        "</div>" +
        '<div style="text-align:right">' +
        '<span class="ik-rev-pill tabular">' +
        esc(u.revision) +
        "</span>" +
        '<div class="tabular" style="font-size:11.5px;color:var(--text-muted);margin-top:4px">' +
        esc(u.updatedAt) +
        "</div>" +
        "</div>" +
        "</a>"
      );
    }).join("");

    return (
      '<main id="reader-main" class="home-container">' +
      '<section class="ik-workspace-bar">' +
      '<div class="ik-workspace-top">' +
      "<div>" +
      '<h1 class="ik-title">' +
      esc(tpl.heroTitle) +
      "</h1>" +
      '<p class="ik-sub">' +
      esc(tpl.heroSubtitle) +
      "</p>" +
      "</div>" +
      '<span class="ik-rev-pill">组织内部 Wiki · 受限访问示例</span>' +
      "</div>" +
      '<button type="button" class="ik-search-wide" data-open-cmdk>' +
      '<span style="display:inline-flex;align-items:center;gap:8px">' +
      icon("search", 16) +
      "<span>按文档标题、空间、修订版本或 API 检索内部知识…</span>" +
      "</span>" +
      '<span class="kbd">⌘K</span>' +
      "</button>" +
      "</section>" +
      '<section aria-labelledby="ik-pinned-h">' +
      '<h2 id="ik-pinned-h" class="sr-only">常用知识入口</h2>' +
      '<div class="ik-pinned-row">' +
      pinnedHtml +
      "</div>" +
      "</section>" +
      '<section class="ik-split" aria-labelledby="ik-tree-h">' +
      '<div class="ik-panel">' +
      '<div class="ik-panel-head">' +
      '<h2 id="ik-tree-h" style="margin:0;font-size:14px;font-weight:600">空间目录树总览</h2>' +
      '<span class="tabular" style="font-size:12px;color:var(--text-muted)">' +
      (state.hasApi ? "3 个分组" : "2 个分组") +
      "</span>" +
      "</div>" +
      '<div class="ik-tree-list">' +
      treeGroups +
      "</div>" +
      "</div>" +
      '<div class="ik-panel">' +
      '<div class="ik-panel-head">' +
      '<h2 style="margin:0;font-size:14px;font-weight:600">近期批准修订</h2>' +
      '<span style="font-size:12px;color:var(--text-muted)">已发布快照</span>' +
      "</div>" +
      '<div class="ik-updates-list">' +
      updatesHtml +
      "</div>" +
      "</div>" +
      "</section>" +
      "</main>"
    );
  }

  function renderPartnerPortalHome(tpl) {
    var scenariosHtml = PARTNER_SCENARIOS.map(function (sc) {
      var links = sc.links
        .filter(function (l) {
          if (l.page === "api" && !state.hasApi) return false;
          if (l.page === "faq" && !state.hasFaq) return false;
          return true;
        })
        .map(function (l) {
          return (
            '<a href="#sc" class="hc-card-link" data-nav-page="' +
            esc(l.page) +
            '" data-nav-doc="' +
            esc(l.docId || "") +
            '" data-nav-api="' +
            esc(l.apiId || "") +
            '"><span>' +
            esc(l.label) +
            "</span>" +
            icon("arrowRight", 14) +
            "</a>"
          );
        })
        .join("");
      return (
        '<article class="pp-scenario-card">' +
        '<span class="pp-scenario-tag">' +
        esc(sc.tag) +
        "</span>" +
        '<h3 class="pp-scenario-title">' +
        esc(sc.title) +
        "</h3>" +
        '<p class="pp-scenario-desc">' +
        esc(sc.description) +
        "</p>" +
        '<div class="pp-scenario-links">' +
        links +
        "</div>" +
        "</article>"
      );
    }).join("");

    var partnerSecondaryBtn = state.hasApi
      ? '<a href="#api" class="btn btn-secondary" data-nav-page="api">查阅开放接口</a>'
      : state.hasFaq
        ? '<a href="#faq" class="btn btn-secondary" data-nav-page="faq">查看常见问题</a>'
        : "";

    return (
      '<main id="reader-main" class="home-container">' +
      '<section class="pp-hero">' +
      "<div>" +
      '<h1 class="pp-hero-title">' +
      esc(tpl.heroTitle) +
      "</h1>" +
      '<p class="pp-hero-sub">' +
      esc(tpl.heroSubtitle) +
      "</p>" +
      '<div style="display:flex;gap:12px;flex-wrap:wrap">' +
      '<a href="#doc" class="btn btn-primary" data-nav-page="doc" data-nav-doc="multi-site-runtime">开始联合交付指南' +
      icon("arrowRight", 16) +
      "</a>" +
      partnerSecondaryBtn +
      "</div>" +
      "</div>" +
      '<div class="pp-summary-card">' +
      '<div style="font-size:13px;font-weight:600;color:var(--text-primary)">当前快照交付资源概览</div>' +
      '<div class="pp-summary-row"><span>实施与架构指南</span><strong class="tabular">3 篇核心文档</strong></div>' +
      (state.hasApi
        ? '<div class="pp-summary-row"><span>开放集成接口</span><strong class="tabular">' +
          API_ENDPOINTS.length +
          " 个 REST 端点</strong></div>"
        : "") +
      (state.hasFaq
        ? '<div class="pp-summary-row"><span>常见问题解答</span><strong class="tabular">' +
          FAQS.length +
          " 条问答</strong></div>"
        : "") +
      '<div class="pp-summary-row"><span>认证支持方案</span><span>OIDC / 本地双入口</span></div>' +
      '<div class="pp-summary-row"><span>快照协议版本</span><span class="ik-rev-pill tabular">Publication V3</span></div>' +
      "</div>" +
      "</section>" +
      '<section class="home-section" aria-labelledby="pp-sc-h">' +
      '<div class="home-section-head">' +
      '<h2 id="pp-sc-h" class="home-section-title">按合作场景浏览</h2>' +
      '<span class="home-section-meta">面向系统集成与私有化交付</span>' +
      "</div>" +
      '<div class="pp-scenario-grid">' +
      scenariosHtml +
      "</div>" +
      "</section>" +
      "</main>"
    );
  }

  function renderBlankHome(tpl) {
    var sectionsHtml = NAV_TREE.map(function (sec) {
      var visibleItems = sec.items.filter(function (item) {
        return !(item.kind === "api" && !state.hasApi);
      });
      if (!visibleItems.length) return "";
      var links = visibleItems
        .map(function (item) {
          var sub = (item.children || [])
            .map(function (c) {
              return (
                '<li><a href="#doc" class="blank-link-item" style="padding-left:16px" data-nav-page="doc" data-nav-doc="' +
                esc(c.docId) +
                '"><span>' +
                esc(c.label) +
                '</span><span class="tabular" style="font-size:12.5px;color:var(--text-muted)">' +
                esc(c.updatedAt) +
                "</span></a></li>"
              );
            })
            .join("");
          return (
            '<li><a href="#doc" class="blank-link-item" data-nav-page="' +
            (item.kind === "api" ? "api" : "doc") +
            '" data-nav-doc="' +
            esc(item.docId || "") +
            '" data-nav-api="' +
            esc(item.apiId || "") +
            '"><span>' +
            esc(item.label) +
            '</span><span class="tabular" style="font-size:12.5px;color:var(--text-muted)">' +
            esc(item.updatedAt) +
            "</span></a></li>" +
            sub
          );
        })
        .join("");

      return (
        '<section class="blank-section">' +
        '<h2 class="blank-section-title">' +
        esc(sec.label) +
        "</h2>" +
        '<ul class="blank-link-list">' +
        links +
        "</ul>" +
        "</section>"
      );
    }).join("");

    var faqBlankSection = state.hasFaq
      ? '<section class="blank-section">' +
        '<h2 class="blank-section-title">常见问题</h2>' +
        '<ul class="blank-link-list">' +
        '<li><a href="#faq" class="blank-link-item" data-nav-page="faq"><span>浏览全部常见问题 FAQ</span><span class="tabular" style="font-size:12.5px;color:var(--text-muted)">' +
        FAQS.length +
        " 条</span></a></li>" +
        "</ul>" +
        "</section>"
      : "";

    return (
      '<main id="reader-main" class="home-container">' +
      '<div class="blank-home">' +
      '<h1 class="blank-home-title">' +
      esc(tpl.heroTitle) +
      "</h1>" +
      '<p class="blank-home-sub">' +
      esc(tpl.heroSubtitle) +
      "</p>" +
      sectionsHtml +
      faqBlankSection +
      "</div>" +
      "</main>"
    );
  }

  /* =========================================================
   * 三栏文档页渲染（支持 Folder 仅折叠 / 父文档可打开+可折叠）
   * ========================================================= */
  function ensureActiveNavAncestorsExpanded() {
    var curPage = effectivePage();
    var targetDoc = curPage === "doc" ? state.docId : null;
    var targetApi = curPage === "api";
    function containsActive(node) {
      if (targetDoc && node.kind === "doc" && node.docId === targetDoc)
        return true;
      if (targetApi && node.kind === "api") return true;
      if (node.children && node.children.length) {
        return node.children.some(containsActive);
      }
      return false;
    }
    NAV_TREE.forEach(function (sec) {
      var inSec = false;
      sec.items.forEach(function (item) {
        if (containsActive(item)) {
          inSec = true;
          if (item.children && item.children.length) {
            delete collapsedNavIds[item.id];
          }
        }
      });
      if (inSec) delete collapsedNavIds[sec.id];
    });
  }

  function renderNavItemsHtml(items, curPage, idPrefix) {
    return items
      .map(function (item) {
        if (item.kind === "folder") {
          var folderCollapsed = !!collapsedNavIds[item.id];
          var folderPanelId = idPrefix + "nav-panel-" + item.id;
          var folderChildren = (item.children || []).filter(function (ch) {
            return !(ch.kind === "api" && !state.hasApi);
          });
          if (!folderChildren.length) return "";
          return (
            "<li>" +
            '<button type="button" class="nav-group-toggle" data-toggle-nav="' +
            esc(item.id) +
            '" aria-expanded="' +
            (folderCollapsed ? "false" : "true") +
            '" aria-controls="' +
            esc(folderPanelId) +
            '">' +
            "<span>" +
            esc(item.label) +
            "</span>" +
            '<span class="nav-chevron">' +
            icon("chevronDown", 14) +
            "</span>" +
            "</button>" +
            '<ul id="' +
            esc(folderPanelId) +
            '" class="nav-children"' +
            (folderCollapsed ? " hidden" : "") +
            ">" +
            renderNavItemsHtml(folderChildren, curPage, idPrefix) +
            "</ul>" +
            "</li>"
          );
        }

        var isCurrent =
          (curPage === "doc" && item.docId === state.docId) ||
          (curPage === "api" && item.kind === "api");
        var visibleChildren = (item.children || []).filter(function (ch) {
          return !(ch.kind === "api" && !state.hasApi);
        });
        var hasChildren = visibleChildren.length > 0;
        var branchCollapsed = !!collapsedNavIds[item.id];
        var branchPanelId = idPrefix + "nav-branch-" + item.id;

        var linkHtml =
          '<a href="#nav" class="nav-link" data-nav-page="' +
          (item.kind === "api" ? "api" : "doc") +
          '" data-nav-doc="' +
          esc(item.docId || "") +
          '" data-nav-api="' +
          esc(item.apiId || "") +
          '" ' +
          (isCurrent ? 'aria-current="page"' : "") +
          ">" +
          "<span>" +
          esc(item.label) +
          "</span>" +
          "</a>";

        if (!hasChildren) {
          return "<li>" + linkHtml + "</li>";
        }

        return (
          "<li>" +
          '<div class="nav-parent-row">' +
          linkHtml +
          '<button type="button" class="nav-branch-toggle" data-toggle-nav="' +
          esc(item.id) +
          '" aria-expanded="' +
          (branchCollapsed ? "false" : "true") +
          '" aria-controls="' +
          esc(branchPanelId) +
          '" aria-label="展开或折叠 ' +
          esc(item.label) +
          ' 的子文档">' +
          '<span class="nav-chevron">' +
          icon("chevronDown", 14) +
          "</span>" +
          "</button>" +
          "</div>" +
          '<ul id="' +
          esc(branchPanelId) +
          '" class="nav-children"' +
          (branchCollapsed ? " hidden" : "") +
          ">" +
          renderNavItemsHtml(visibleChildren, curPage, idPrefix) +
          "</ul>" +
          "</li>"
        );
      })
      .join("");
  }

  function renderSidebarNav(curPage, idPrefix) {
    var prefix = idPrefix || "desk-";
    return NAV_TREE.map(function (sec) {
      var visibleItems = sec.items.filter(function (item) {
        return !(item.kind === "api" && !state.hasApi);
      });
      if (!visibleItems.length) return "";
      var secCollapsed = !!collapsedNavIds[sec.id];
      var secPanelId = prefix + "nav-panel-" + sec.id;

      return (
        '<div class="nav-section">' +
        '<button type="button" class="nav-group-toggle" data-toggle-nav="' +
        esc(sec.id) +
        '" aria-expanded="' +
        (secCollapsed ? "false" : "true") +
        '" aria-controls="' +
        esc(secPanelId) +
        '">' +
        "<span>" +
        esc(sec.label) +
        "</span>" +
        '<span class="nav-chevron">' +
        icon("chevronDown", 14) +
        "</span>" +
        "</button>" +
        '<ul id="' +
        esc(secPanelId) +
        '" class="nav-list"' +
        (secCollapsed ? " hidden" : "") +
        ">" +
        renderNavItemsHtml(visibleItems, curPage, prefix) +
        "</ul>" +
        "</div>"
      );
    }).join("");
  }

  function renderBlock(block) {
    if (block.type === "paragraph") {
      return '<p class="prose-p">' + esc(block.text) + "</p>";
    }
    if (block.type === "callout") {
      var isWarn = block.tone === "warning";
      return (
        '<div class="kdoc-callout" data-tone="' +
        esc(block.tone || "info") +
        '">' +
        '<span class="kdoc-callout-icon">' +
        icon(isWarn ? "warn" : "info", 18) +
        "</span>" +
        "<div>" +
        '<div class="kdoc-callout-title">' +
        esc(block.title) +
        "</div>" +
        '<div class="kdoc-callout-body">' +
        esc(block.text) +
        "</div>" +
        "</div>" +
        "</div>"
      );
    }
    if (block.type === "steps") {
      var stepItems = block.items
        .map(function (st, idx) {
          return (
            '<li class="kdoc-step">' +
            '<span class="kdoc-step-num tabular">' +
            (idx + 1) +
            "</span>" +
            '<div class="kdoc-step-title">' +
            esc(st.title) +
            "</div>" +
            '<p class="kdoc-step-body">' +
            esc(st.body) +
            "</p>" +
            "</li>"
          );
        })
        .join("");
      return '<ol class="kdoc-steps">' + stepItems + "</ol>";
    }
    if (block.type === "tabs") {
      var curTabId = activeTabs[block.id] || block.tabs[0].id;
      var curTab =
        block.tabs.find(function (t) {
          return t.id === curTabId;
        }) || block.tabs[0];
      var tabBtns = block.tabs
        .map(function (t) {
          var sel = t.id === curTab.id;
          return (
            '<button type="button" class="kdoc-tab-btn" role="tab" aria-selected="' +
            (sel ? "true" : "false") +
            '" data-tab-group="' +
            esc(block.id) +
            '" data-tab-id="' +
            esc(t.id) +
            '">' +
            esc(t.label) +
            "</button>"
          );
        })
        .join("");
      return (
        '<div class="kdoc-tabs">' +
        '<div class="kdoc-tabs-bar">' +
        '<div class="kdoc-tab-list" role="tablist">' +
        tabBtns +
        "</div>" +
        '<button type="button" class="copy-code-btn" data-copy-text="' +
        esc(curTab.code) +
        '">' +
        icon("copy", 13) +
        "<span>复制</span>" +
        "</button>" +
        "</div>" +
        '<pre class="kdoc-pre" tabindex="0" role="region" aria-label="代码块"><code>' +
        highlightCode(curTab.code, curTab.lang) +
        "</code></pre>" +
        "</div>"
      );
    }
    if (block.type === "code") {
      return (
        '<figure class="kdoc-code-figure">' +
        '<div class="kdoc-code-header">' +
        '<span class="kdoc-code-meta">' +
        '<span class="kdoc-code-lang">' +
        esc((block.lang || "text").toUpperCase()) +
        "</span>" +
        "<span>" +
        esc(block.filename || "") +
        "</span>" +
        "</span>" +
        '<button type="button" class="copy-code-btn" data-copy-text="' +
        esc(block.code) +
        '">' +
        icon("copy", 13) +
        "<span>复制</span>" +
        "</button>" +
        "</div>" +
        '<pre class="kdoc-pre" tabindex="0" role="region" aria-label="代码块"><code>' +
        highlightCode(block.code, block.lang) +
        "</code></pre>" +
        "</figure>"
      );
    }
    if (block.type === "table") {
      var ths = block.headers
        .map(function (h) {
          return "<th>" + esc(h) + "</th>";
        })
        .join("");
      var trs = block.rows
        .map(function (row) {
          return (
            "<tr>" +
            row
              .map(function (cell, i) {
                return (
                  '<td class="' +
                  (i === 0 ? "mono-path" : "tabular") +
                  '">' +
                  esc(cell) +
                  "</td>"
                );
              })
              .join("") +
            "</tr>"
          );
        })
        .join("");
      return (
        '<div class="kdoc-table-wrap">' +
        '<table class="kdoc-table"><thead><tr>' +
        ths +
        "</tr></thead><tbody>" +
        trs +
        "</tbody></table>" +
        "</div>"
      );
    }
    if (block.type === "figure") {
      return (
        '<figure class="kdoc-figure">' +
        '<button type="button" class="kdoc-figure-btn" data-open-lightbox="' +
        esc(block.id) +
        '" data-lightbox-title="' +
        esc(block.title) +
        '">' +
        '<span class="kdoc-figure-zoom-hint">' +
        icon("zoom", 13) +
        "<span>点击放大</span>" +
        "</span>" +
        topologySvg() +
        "</button>" +
        '<figcaption class="kdoc-figure-caption">' +
        esc(block.title + " — " + block.caption) +
        "</figcaption>" +
        "</figure>"
      );
    }
    if (block.type === "excerpt") {
      return (
        '<div class="kdoc-excerpt">' +
        '<span class="kdoc-excerpt-label">' +
        icon("quote", 15) +
        "<span>" +
        esc(block.label) +
        "</span>" +
        "</span>" +
        '<button type="button" class="kdoc-excerpt-btn" data-open-excerpt="' +
        esc(block.id) +
        '">查看冻结摘录</button>' +
        "</div>"
      );
    }
    return "";
  }

  function renderDocPage(tpl) {
    var doc = DOCUMENTS[state.docId] || DOCUMENTS["multi-site-runtime"];
    var sectionsHtml = doc.sections
      .map(function (sec) {
        var tag = sec.level === 3 ? "h3" : "h2";
        var blocksHtml = sec.blocks.map(renderBlock).join("");
        return (
          '<section class="prose-section" aria-labelledby="' +
          esc(sec.id) +
          '">' +
          "<" +
          tag +
          ' id="' +
          esc(sec.id) +
          '" class="prose-heading">' +
          "<span>" +
          esc(sec.title) +
          "</span>" +
          '<button type="button" class="anchor-copy-btn" data-copy-anchor="' +
          esc(sec.id) +
          '" aria-label="复制章节链接：' +
          esc(sec.title) +
          '"><span aria-hidden="true">#</span></button>' +
          "</" +
          tag +
          ">" +
          blocksHtml +
          "</section>"
        );
      })
      .join("");

    var tocItems = doc.headings
      .map(function (h, i) {
        return (
          '<li><a href="#' +
          esc(h.id) +
          '" class="toc-link' +
          (i === 0 ? " is-active" : "") +
          '" data-toc-id="' +
          esc(h.id) +
          '" data-level="' +
          h.level +
          '">' +
          esc(h.text) +
          "</a></li>"
        );
      })
      .join("");

    var prevCard = doc.prev
      ? '<a href="#prev" class="doc-pager-card" data-nav-page="doc" data-nav-doc="' +
        esc(doc.prev.docId) +
        '"><span class="doc-pager-dir">← 上一篇</span><span class="doc-pager-label">' +
        esc(doc.prev.label) +
        "</span></a>"
      : "<div></div>";

    var nextCard = doc.next
      ? '<a href="#next" class="doc-pager-card doc-pager-next" data-nav-page="doc" data-nav-doc="' +
        esc(doc.next.docId) +
        '"><span class="doc-pager-dir">下一篇 →</span><span class="doc-pager-label">' +
        esc(doc.next.label) +
        "</span></a>"
      : "<div></div>";

    var showDenseMeta = state.template === "internal-knowledge";

    return (
      '<div class="doc-shell">' +
      '<aside class="doc-sidebar" aria-label="文档目录导航">' +
      renderSidebarNav("doc", "desk-") +
      "</aside>" +
      '<main id="reader-main" class="doc-main">' +
      '<article class="doc-prose-wrap">' +
      '<div class="doc-breadcrumbs">' +
      '<a href="#home" data-nav-page="home">' +
      esc(tpl.label) +
      "</a>" +
      '<span aria-hidden="true">/</span>' +
      "<span>" +
      esc(doc.space) +
      "</span>" +
      '<span aria-hidden="true">/</span>' +
      '<span style="color:var(--text-primary)">' +
      esc(doc.title) +
      "</span>" +
      "</div>" +
      '<h1 class="doc-title">' +
      esc(doc.title) +
      "</h1>" +
      '<p class="doc-lead">' +
      esc(doc.summary) +
      "</p>" +
      (state.template !== "blank"
        ? '<div class="doc-meta-strip tabular">' +
          '<span class="doc-meta-item">空间：' +
          esc(doc.space) +
          "</span>" +
          '<span class="doc-meta-item">修订：<span class="ik-rev-pill">' +
          esc(doc.revision) +
          "</span></span>" +
          (showDenseMeta
            ? '<span class="doc-meta-item">受众：' +
              esc(doc.audience) +
              "</span>"
            : "") +
          '<span class="doc-meta-item">预计阅读 ' +
          doc.readMinutes +
          " 分钟</span>" +
          '<span class="doc-meta-item">更新于 ' +
          esc(doc.updatedAt) +
          "</span>" +
          "</div>"
        : "") +
      '<hr class="doc-divider" />' +
      sectionsHtml +
      '<div class="doc-pager">' +
      prevCard +
      nextCard +
      "</div>" +
      '<div class="doc-feedback">' +
      '<span style="font-size:13.5px;color:var(--text-secondary)">这篇文档对您有帮助吗</span>' +
      '<div style="display:flex;gap:8px">' +
      '<button type="button" class="btn btn-sm btn-secondary" data-feedback="yes">有帮助</button>' +
      '<button type="button" class="btn btn-sm btn-secondary" data-feedback="no">需改进</button>' +
      "</div>" +
      "</div>" +
      "</article>" +
      "</main>" +
      '<aside class="doc-toc" aria-label="本页目录">' +
      '<h2 class="toc-title">本页目录</h2>' +
      '<ul class="toc-list">' +
      tocItems +
      "</ul>" +
      "</aside>" +
      "</div>"
    );
  }

  /* =========================================================
   * API 参考双栏页渲染
   * ========================================================= */
  function renderApiPage() {
    var ep =
      API_ENDPOINTS.find(function (e) {
        return e.id === state.apiId;
      }) || API_ENDPOINTS[0];

    var sidebarItems = API_ENDPOINTS.map(function (item) {
      var active = item.id === ep.id;
      var mClass = item.method === "GET" ? "method-get" : "method-post";
      return (
        '<li><a href="#api" class="nav-link" data-nav-page="api" data-nav-api="' +
        esc(item.id) +
        '" ' +
        (active ? 'aria-current="page"' : "") +
        ">" +
        '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
        esc(item.summary) +
        "</span>" +
        '<span class="method-badge ' +
        mClass +
        '" style="min-width:40px;height:18px;font-size:10px">' +
        esc(item.method) +
        "</span>" +
        "</a></li>"
      );
    }).join("");

    var paramRows = ep.params
      .map(function (p) {
        return (
          '<div class="api-param-row">' +
          '<div class="api-param-head">' +
          '<span class="api-param-name">' +
          esc(p.name) +
          "</span>" +
          '<span class="api-param-type">' +
          esc(p.in + " · " + p.type) +
          "</span>" +
          (p.required ? '<span class="api-param-req">必填</span>' : "") +
          "</div>" +
          '<p class="api-param-desc">' +
          esc(p.desc) +
          "</p>" +
          "</div>"
        );
      })
      .join("");

    var schemaRows = ep.responseSchema
      .map(function (f) {
        return (
          '<div class="api-param-row">' +
          '<div class="api-param-head">' +
          '<span class="api-param-name">' +
          esc(f.field) +
          "</span>" +
          '<span class="api-param-type">' +
          esc(f.type) +
          "</span>" +
          "</div>" +
          '<p class="api-param-desc">' +
          esc(f.desc) +
          "</p>" +
          "</div>"
        );
      })
      .join("");

    var langs = [
      { id: "curl", label: "cURL", highlight: "bash" },
      { id: "ts", label: "TypeScript", highlight: "ts" },
      { id: "go", label: "Go", highlight: "go" },
    ];
    var langObj =
      langs.find(function (l) {
        return l.id === activeApiLang;
      }) || langs[0];

    var langTabs = langs
      .map(function (l) {
        return (
          '<button type="button" class="kdoc-tab-btn" role="tab" aria-selected="' +
          (l.id === langObj.id ? "true" : "false") +
          '" data-api-lang="' +
          esc(l.id) +
          '">' +
          esc(l.label) +
          "</button>"
        );
      })
      .join("");

    return (
      '<div class="api-shell">' +
      '<aside class="doc-sidebar" aria-label="API 接口列表">' +
      '<div class="nav-section">' +
      '<div class="nav-section-label">REST API 0.80.0</div>' +
      '<ul class="nav-list">' +
      sidebarItems +
      "</ul>" +
      "</div>" +
      "</aside>" +
      '<main id="reader-main">' +
      '<div class="api-content-grid">' +
      "<div>" +
      '<div class="doc-breadcrumbs">' +
      '<a href="#home" data-nav-page="home">API 参考</a>' +
      '<span aria-hidden="true">/</span>' +
      "<span>" +
      esc(ep.tag) +
      "</span>" +
      "</div>" +
      '<h1 class="api-endpoint-title">' +
      esc(ep.summary) +
      "</h1>" +
      '<div class="api-endpoint-pathbar">' +
      '<span class="method-badge ' +
      (ep.method === "GET" ? "method-get" : "method-post") +
      '">' +
      esc(ep.method) +
      "</span>" +
      '<code class="mono-path">' +
      esc(ep.path) +
      "</code>" +
      "</div>" +
      '<p class="prose-p" style="margin-top:14px">' +
      esc(ep.description) +
      "</p>" +
      '<div class="doc-meta-strip">' +
      '<span class="doc-meta-item">鉴权：' +
      esc(ep.auth) +
      "</span>" +
      "</div>" +
      '<h2 class="api-subhead">请求参数</h2>' +
      "<div>" +
      paramRows +
      "</div>" +
      '<h2 class="api-subhead">响应字段（200 OK）</h2>' +
      "<div>" +
      schemaRows +
      "</div>" +
      "</div>" +
      '<div class="api-sticky-code">' +
      '<div class="kdoc-tabs" style="margin:0">' +
      '<div class="kdoc-tabs-bar">' +
      '<div class="kdoc-tab-list" role="tablist">' +
      langTabs +
      "</div>" +
      '<button type="button" class="copy-code-btn" data-copy-text="' +
      esc(ep.examples[langObj.id]) +
      '">' +
      icon("copy", 13) +
      "<span>复制</span>" +
      "</button>" +
      "</div>" +
      '<pre class="kdoc-pre" tabindex="0" role="region" aria-label="API 请求示例"><code>' +
      highlightCode(ep.examples[langObj.id], langObj.highlight) +
      "</code></pre>" +
      "</div>" +
      '<figure class="kdoc-code-figure" style="margin:0">' +
      '<div class="kdoc-code-header">' +
      '<span class="kdoc-code-meta"><span class="kdoc-code-lang">200 OK</span><span>application/json</span></span>' +
      '<button type="button" class="copy-code-btn" data-copy-text="' +
      esc(ep.responseJson) +
      '">' +
      icon("copy", 13) +
      "<span>复制</span>" +
      "</button>" +
      "</div>" +
      '<pre class="kdoc-pre" tabindex="0" role="region" aria-label="API 响应示例"><code>' +
      highlightCode(ep.responseJson, "json") +
      "</code></pre>" +
      "</figure>" +
      "</div>" +
      "</div>" +
      "</main>" +
      "</div>"
    );
  }

  /* =========================================================
   * 独立 FAQ 页面（{locale}/faq）
   * ========================================================= */
  function faqCategoriesWithCounts() {
    var counts = {};
    var order = [];
    FAQS.forEach(function (f) {
      if (!(f.category in counts)) {
        counts[f.category] = 0;
        order.push(f.category);
      }
      counts[f.category] += 1;
    });
    return order.map(function (name) {
      return { name: name, count: counts[name] };
    });
  }

  function filteredFaqs() {
    var q = (faqSearchQuery || "").trim().toLowerCase();
    return FAQS.filter(function (f) {
      if (faqCategory !== "all" && f.category !== faqCategory) return false;
      if (!q) return true;
      return (
        f.question.toLowerCase().indexOf(q) !== -1 ||
        f.answer.toLowerCase().indexOf(q) !== -1 ||
        f.category.toLowerCase().indexOf(q) !== -1
      );
    });
  }

  function renderFaqCardsHtml() {
    var list = filteredFaqs();
    if (!list.length) {
      return (
        '<div class="faq-empty">' +
        '<h2 class="faq-empty-title">未找到匹配的常见问题</h2>' +
        '<p class="faq-empty-sub">请尝试切换分类或更换检索关键词</p>' +
        '<button type="button" class="btn btn-sm btn-secondary" data-reset-faq-filter>重置筛选条件</button>' +
        "</div>"
      );
    }

    return (
      '<div class="faq-cards">' +
      list
        .map(function (faq) {
          var open = !!openFaqIds[faq.id];
          var relDoc = faq.relatedDocId ? DOCUMENTS[faq.relatedDocId] : null;
          return (
            '<article id="faq-card-' +
            esc(faq.id) +
            '" class="faq-card" data-open="' +
            (open ? "true" : "false") +
            '">' +
            '<button type="button" class="faq-card-trigger" data-toggle-faq="' +
            esc(faq.id) +
            '" aria-expanded="' +
            (open ? "true" : "false") +
            '">' +
            '<span class="faq-q-left">' +
            '<span class="faq-cat-pill">' +
            esc(faq.category) +
            "</span>" +
            "<span>" +
            esc(faq.question) +
            "</span>" +
            "</span>" +
            icon("chevronDown", 16) +
            "</button>" +
            (open
              ? '<div class="faq-card-body">' +
                '<p class="faq-card-answer">' +
                esc(faq.answer) +
                "</p>" +
                '<div class="faq-card-footer">' +
                '<div class="faq-card-meta tabular">' +
                '<span>修订 <span class="ik-rev-pill">' +
                esc(faq.revision || "r1") +
                "</span></span>" +
                "<span>更新于 " +
                esc(faq.updatedAt || "2026-11-23") +
                "</span>" +
                "</div>" +
                (relDoc
                  ? '<a href="#doc" class="faq-related-link" data-nav-page="doc" data-nav-doc="' +
                    esc(relDoc.id) +
                    '">查看关联文档：' +
                    esc(relDoc.title) +
                    icon("arrowRight", 14) +
                    "</a>"
                  : "") +
                "</div>" +
                "</div>"
              : "") +
            "</article>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function renderFaqPage(tpl) {
    var cats = faqCategoriesWithCounts();
    var catBtns =
      '<button type="button" class="faq-cat-btn" data-faq-cat="all" aria-pressed="' +
      (faqCategory === "all" ? "true" : "false") +
      '">' +
      '<span>全部分类</span><span class="faq-cat-count tabular">' +
      FAQS.length +
      "</span></button>" +
      cats
        .map(function (c) {
          var sel = faqCategory === c.name;
          return (
            '<button type="button" class="faq-cat-btn" data-faq-cat="' +
            esc(c.name) +
            '" aria-pressed="' +
            (sel ? "true" : "false") +
            '">' +
            "<span>" +
            esc(c.name) +
            '</span><span class="faq-cat-count tabular">' +
            c.count +
            "</span></button>"
          );
        })
        .join("");

    return (
      '<main id="reader-main" class="faq-shell">' +
      '<div class="faq-header">' +
      '<div class="doc-breadcrumbs">' +
      '<a href="#home" data-nav-page="home">' +
      esc(tpl.label) +
      "</a>" +
      '<span aria-hidden="true">/</span>' +
      '<span style="color:var(--text-primary)">常见问题 FAQ</span>' +
      "</div>" +
      '<h1 class="faq-page-title">常见问题 FAQ</h1>' +
      '<p class="faq-page-sub">解答来自当前激活发布固定的已批准项目级 FAQ 修订；支持按分类浏览与页内过滤</p>' +
      "</div>" +
      '<div class="faq-toolbar">' +
      '<div class="faq-cat-tabs" role="group" aria-label="按分类筛选 FAQ">' +
      catBtns +
      "</div>" +
      '<div class="faq-filter-wrap">' +
      icon("search", 15) +
      '<input id="faq-filter-input" class="faq-filter-input" type="search" value="' +
      esc(faqSearchQuery) +
      '" placeholder="筛选 FAQ 问题或关键词…" aria-label="筛选常见问题" autocomplete="off" />' +
      "</div>" +
      "</div>" +
      '<div id="faq-list-region">' +
      renderFaqCardsHtml() +
      "</div>" +
      "</main>"
    );
  }

  /* =========================================================
   * 主渲染与交互绑定
   * ========================================================= */
  function render() {
    applyThemeToDocument();
    var tpl = TEMPLATES[state.template] || TEMPLATES["help-center"];
    var curPage = effectivePage();

    var bodyHtml = "";
    if (curPage === "doc") {
      bodyHtml = renderDocPage(tpl);
    } else if (curPage === "api") {
      bodyHtml = renderApiPage();
    } else if (curPage === "faq") {
      bodyHtml = renderFaqPage(tpl);
    } else if (state.template === "developer-portal") {
      bodyHtml = renderDeveloperPortalHome(tpl);
    } else if (state.template === "internal-knowledge") {
      bodyHtml = renderInternalKnowledgeHome(tpl);
    } else if (state.template === "partner-portal") {
      bodyHtml = renderPartnerPortalHome(tpl);
    } else if (state.template === "blank") {
      bodyHtml = renderBlankHome(tpl);
    } else {
      bodyHtml = renderHelpCenterHome(tpl);
    }

    var root = document.getElementById("site-app");
    if (root) {
      root.innerHTML =
        renderAnnouncement(tpl) +
        renderHeader(tpl, curPage) +
        bodyHtml +
        renderFooter(tpl);
    }

    setupScrollSpy();
  }

  function showToast(msg) {
    var el = document.getElementById("proto-toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.hidden = true;
    }, 1800);
  }

  function copyToClipboard(text, btn) {
    var done = function () {
      if (btn) {
        var orig = btn.innerHTML;
        btn.innerHTML = icon("check", 13) + "<span>已复制</span>";
        setTimeout(function () {
          btn.innerHTML = orig;
        }, 1200);
      }
      showToast("已复制到剪贴板");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(done)
        .catch(function () {
          done();
        });
    } else {
      done();
    }
  }

  /* =========================================================
   * Scrollspy（右侧 TOC 滚动联动）
   * ========================================================= */
  function setupScrollSpy() {
    if (scrollSpyObserver) {
      scrollSpyObserver.disconnect();
      scrollSpyObserver = null;
    }
    var links = document.querySelectorAll(".toc-link[data-toc-id]");
    if (!links.length) return;

    function setActive(id) {
      links.forEach(function (link) {
        if (link.getAttribute("data-toc-id") === id) {
          link.classList.add("is-active");
        } else {
          link.classList.remove("is-active");
        }
      });
    }

    if ("IntersectionObserver" in global) {
      scrollSpyObserver = new IntersectionObserver(
        function (entries) {
          var visible = entries.filter(function (e) {
            return e.isIntersecting;
          });
          if (visible.length) {
            setActive(visible[0].target.id);
          }
        },
        { rootMargin: "-80px 0px -65% 0px", threshold: 0.1 },
      );
      links.forEach(function (link) {
        var target = document.getElementById(link.getAttribute("data-toc-id"));
        if (target) scrollSpyObserver.observe(target);
      });
    }
  }

  /* =========================================================
   * Cmd+K 检索索引与键盘导航
   * ========================================================= */
  function buildSearchItems(query) {
    var q = (query || "").trim().toLowerCase();
    var items = [];
    Object.keys(DOCUMENTS).forEach(function (docId) {
      var doc = DOCUMENTS[docId];
      items.push({
        group: "文档",
        title: doc.title,
        sub: doc.space + " · " + doc.revision,
        page: "doc",
        docId: doc.id,
      });
      doc.headings.forEach(function (h) {
        items.push({
          group: "章节",
          title: h.text,
          sub: doc.title,
          page: "doc",
          docId: doc.id,
          anchor: h.id,
        });
      });
    });
    if (state.hasApi) {
      API_ENDPOINTS.forEach(function (ep) {
        items.push({
          group: "API 接口",
          title: ep.summary + " (" + ep.method + " " + ep.path + ")",
          sub: ep.tag,
          page: "api",
          apiId: ep.id,
        });
      });
    }
    if (state.hasFaq) {
      FAQS.forEach(function (f) {
        items.push({
          group: "常见问题",
          title: f.question,
          sub: f.category,
          page: "faq",
          faqId: f.id,
        });
      });
    }

    if (!q) return items.slice(0, 8);
    return items
      .filter(function (it) {
        return (
          it.title.toLowerCase().indexOf(q) !== -1 ||
          it.sub.toLowerCase().indexOf(q) !== -1 ||
          it.group.toLowerCase().indexOf(q) !== -1
        );
      })
      .slice(0, 10);
  }

  function renderCmdkResults() {
    var input = document.getElementById("cmdk-input");
    var container = document.getElementById("cmdk-results");
    if (!container) return;
    cmdkCurrentList = buildSearchItems(input ? input.value : "");
    if (cmdkSelectedIdx >= cmdkCurrentList.length) cmdkSelectedIdx = 0;

    if (!cmdkCurrentList.length) {
      container.innerHTML =
        '<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13.5px">未找到匹配结果，请尝试其他关键词</div>';
      return;
    }

    var groups = [];
    var groupMap = {};
    cmdkCurrentList.forEach(function (it, idx) {
      if (!groupMap[it.group]) {
        groupMap[it.group] = { label: it.group, items: [] };
        groups.push(groupMap[it.group]);
      }
      groupMap[it.group].items.push({ item: it, idx: idx });
    });

    container.innerHTML = groups
      .map(function (grp, gIdx) {
        var labelId = "cmdk-grp-" + gIdx;
        var opts = grp.items
          .map(function (entry) {
            var it = entry.item;
            var idx = entry.idx;
            return (
              '<button type="button" class="cmdk-option" role="option" aria-selected="' +
              (idx === cmdkSelectedIdx ? "true" : "false") +
              '" data-cmdk-idx="' +
              idx +
              '">' +
              "<span>" +
              esc(it.title) +
              "</span>" +
              '<span class="cmdk-option-sub">' +
              esc(it.sub) +
              "</span>" +
              "</button>"
            );
          })
          .join("");
        return (
          '<div role="group" aria-labelledby="' +
          labelId +
          '">' +
          '<div id="' +
          labelId +
          '" class="cmdk-group-label">' +
          esc(grp.label) +
          "</div>" +
          opts +
          "</div>"
        );
      })
      .join("");
  }

  function openCmdk() {
    var backdrop = document.getElementById("cmdk-backdrop");
    var input = document.getElementById("cmdk-input");
    var searchIcon = document.getElementById("cmdk-search-icon");
    if (!backdrop) return;
    lastFocusedBeforeModal = document.activeElement;
    if (searchIcon) searchIcon.innerHTML = icon("search", 16);
    backdrop.hidden = false;
    cmdkSelectedIdx = 0;
    if (input) input.value = "";
    renderCmdkResults();
    setTimeout(function () {
      if (input) input.focus();
    }, 10);
  }

  function closeCmdk(restoreFocus) {
    var backdrop = document.getElementById("cmdk-backdrop");
    if (!backdrop || backdrop.hidden) return;
    backdrop.hidden = true;
    if (
      restoreFocus !== false &&
      lastFocusedBeforeModal &&
      lastFocusedBeforeModal.focus
    ) {
      lastFocusedBeforeModal.focus();
    }
  }

  function selectCmdkItem(item) {
    if (!item) return;
    closeCmdk(false);
    state.page = item.page;
    if (item.docId) state.docId = item.docId;
    if (item.apiId) state.apiId = item.apiId;
    if (item.faqId) {
      state.faqId = item.faqId;
      openFaqIds[item.faqId] = true;
      faqCategory = "all";
      faqSearchQuery = "";
    }
    ensureActiveNavAncestorsExpanded();
    render();
    notifyParentState();
    if (item.anchor) {
      setTimeout(function () {
        var el = document.getElementById(item.anchor);
        if (el) el.scrollIntoView({ behavior: "smooth" });
      }, 30);
    } else if (item.faqId) {
      setTimeout(function () {
        var card = document.getElementById("faq-card-" + item.faqId);
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 30);
    } else {
      window.scrollTo(0, 0);
    }
  }

  /* =========================================================
   * Lightbox / Excerpt Popover / Mobile Drawer
   * ========================================================= */
  function openLightbox(title) {
    var backdrop = document.getElementById("lightbox-backdrop");
    var stage = document.getElementById("lightbox-stage");
    var titleEl = document.getElementById("lightbox-title");
    var closeBtn = document.getElementById("lightbox-close-btn");
    if (!backdrop || !stage) return;
    lastFocusedBeforeModal = document.activeElement;
    if (titleEl) titleEl.textContent = title || "架构图放大预览";
    stage.innerHTML = topologySvg();
    backdrop.hidden = false;
    if (closeBtn) closeBtn.focus();
  }

  function closeLightbox() {
    var backdrop = document.getElementById("lightbox-backdrop");
    if (!backdrop || backdrop.hidden) return;
    backdrop.hidden = true;
    if (lastFocusedBeforeModal && lastFocusedBeforeModal.focus) {
      lastFocusedBeforeModal.focus();
    }
  }

  function findExcerptBlock(excerptId) {
    var found = null;
    Object.keys(DOCUMENTS).forEach(function (docId) {
      DOCUMENTS[docId].sections.forEach(function (sec) {
        sec.blocks.forEach(function (b) {
          if (b.type === "excerpt" && b.id === excerptId) found = b;
        });
      });
    });
    return found;
  }

  function openExcerptPopover(triggerEl, excerptId) {
    var pop = document.getElementById("excerpt-popover");
    var block = findExcerptBlock(excerptId);
    if (!pop || !block) return;
    lastFocusedBeforeModal = triggerEl;
    document.getElementById("excerpt-popover-title").textContent =
      block.targetTitle;
    document.getElementById("excerpt-popover-meta").textContent =
      "冻结修订 " + block.targetRevision + " · 语言 " + block.targetLocale;
    document.getElementById("excerpt-popover-quote").textContent = block.quote;
    var openBtn = document.getElementById("excerpt-open-btn");
    openBtn.setAttribute("data-nav-doc", block.targetDocId);
    pop.hidden = false;

    var rect = triggerEl.getBoundingClientRect();
    var top = rect.bottom + 8;
    if (top + 220 > window.innerHeight) {
      top = Math.max(12, rect.top - 220);
    }
    var left = Math.min(
      Math.max(12, rect.left),
      Math.max(12, window.innerWidth - 452),
    );
    pop.style.top = top + "px";
    pop.style.left = left + "px";
    document.getElementById("excerpt-close-btn").focus();
  }

  function closeExcerptPopover() {
    var pop = document.getElementById("excerpt-popover");
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    if (lastFocusedBeforeModal && lastFocusedBeforeModal.focus) {
      lastFocusedBeforeModal.focus();
    }
  }

  function openDrawer() {
    var backdrop = document.getElementById("drawer-backdrop");
    var drawer = document.getElementById("mobile-drawer");
    var body = document.getElementById("mobile-drawer-body");
    if (!backdrop || !drawer || !body) return;
    lastFocusedBeforeModal = document.activeElement;
    body.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:16px">' +
      '<a href="#home" class="nav-link" data-nav-page="home">站点首页</a>' +
      '<a href="#doc" class="nav-link" data-nav-page="doc" data-nav-doc="' +
      esc(state.docId) +
      '">产品文档</a>' +
      (state.hasApi
        ? '<a href="#api" class="nav-link" data-nav-page="api">API 参考</a>'
        : "") +
      (state.hasFaq
        ? '<a href="#faq" class="nav-link" data-nav-page="faq">常见问题 FAQ</a>'
        : "") +
      "</div>" +
      renderSidebarNav(effectivePage(), "mob-");
    backdrop.hidden = false;
    drawer.hidden = false;
    document.getElementById("drawer-close-btn").focus();
  }

  function closeDrawer() {
    var backdrop = document.getElementById("drawer-backdrop");
    var drawer = document.getElementById("mobile-drawer");
    if (backdrop) backdrop.hidden = true;
    if (drawer) drawer.hidden = true;
    if (lastFocusedBeforeModal && lastFocusedBeforeModal.focus) {
      lastFocusedBeforeModal.focus();
    }
  }

  /* =========================================================
   * URL 状态初始化与 Workbench postMessage 双向同步
   * ========================================================= */
  function readStateFromQuery() {
    var params = new URLSearchParams(window.location.search);
    if (params.get("template") && TEMPLATES[params.get("template")]) {
      state.template = params.get("template");
    }
    if (
      params.get("page") === "home" ||
      params.get("page") === "doc" ||
      params.get("page") === "api" ||
      params.get("page") === "faq"
    ) {
      state.page = params.get("page");
    }
    if (params.get("docId") && DOCUMENTS[params.get("docId")]) {
      state.docId = params.get("docId");
    }
    if (params.get("apiId")) {
      state.apiId = params.get("apiId");
    }
    if (params.get("faqId")) {
      state.faqId = params.get("faqId");
      openFaqIds[state.faqId] = true;
    }
    if (
      params.get("mode") === "light" ||
      params.get("mode") === "dark" ||
      params.get("mode") === "system"
    ) {
      state.mode = params.get("mode");
    }
    if (
      params.get("homeMode") === "portal" ||
      params.get("homeMode") === "first-doc"
    ) {
      state.homeMode = params.get("homeMode");
    }
    if (params.get("width") === "standard" || params.get("width") === "wide") {
      state.width = params.get("width");
    }
    if (params.get("announce") === "0") state.announce = false;
    if (params.get("logo") === "0") state.logo = false;
    if (params.get("hasApi") === "0") state.hasApi = false;
    if (params.get("hasFaq") === "0") state.hasFaq = false;
    if (params.get("brand")) state.brand = params.get("brand");
    state.page = effectivePage();
    ensureActiveNavAncestorsExpanded();
  }

  function notifyParentState() {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        { type: "docfabric-proto-state", state: state },
        "*",
      );
    }
  }

  function bindGlobalEvents() {
    document.addEventListener("click", function (e) {
      var target = e.target;
      if (!target || !target.closest) return;

      var openCmdkBtn = target.closest("[data-open-cmdk]");
      if (openCmdkBtn) {
        e.preventDefault();
        openCmdk();
        return;
      }

      var cycleModeBtn = target.closest("[data-cycle-mode]");
      if (cycleModeBtn) {
        var order = ["light", "dark", "system"];
        var nextIdx = (order.indexOf(state.mode) + 1) % order.length;
        state.mode = order[nextIdx];
        render();
        notifyParentState();
        showToast(
          "已切换为" +
            (state.mode === "light"
              ? "浅色模式"
              : state.mode === "dark"
                ? "深色模式"
                : "跟随系统"),
        );
        return;
      }

      var navEl = target.closest("[data-nav-page]");
      if (navEl) {
        e.preventDefault();
        closeDrawer();
        state.page = navEl.getAttribute("data-nav-page") || "home";
        var docId = navEl.getAttribute("data-nav-doc");
        var apiId = navEl.getAttribute("data-nav-api");
        if (docId && DOCUMENTS[docId]) state.docId = docId;
        if (apiId) state.apiId = apiId;
        ensureActiveNavAncestorsExpanded();
        render();
        notifyParentState();
        window.scrollTo(0, 0);
        return;
      }

      var navToggleBtn = target.closest("[data-toggle-nav]");
      if (navToggleBtn) {
        var navNodeId = navToggleBtn.getAttribute("data-toggle-nav");
        var inMobileDrawer = !!navToggleBtn.closest("#mobile-drawer-body");
        var wasFocusedNav = document.activeElement === navToggleBtn;
        collapsedNavIds[navNodeId] = !collapsedNavIds[navNodeId];
        if (inMobileDrawer) {
          var drBody = document.getElementById("mobile-drawer-body");
          if (drBody) {
            drBody.innerHTML =
              '<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:16px">' +
              '<a href="#home" class="nav-link" data-nav-page="home">站点首页</a>' +
              '<a href="#doc" class="nav-link" data-nav-page="doc" data-nav-doc="' +
              esc(state.docId) +
              '">产品文档</a>' +
              (state.hasApi
                ? '<a href="#api" class="nav-link" data-nav-page="api">API 参考</a>'
                : "") +
              (state.hasFaq
                ? '<a href="#faq" class="nav-link" data-nav-page="faq">常见问题 FAQ</a>'
                : "") +
              "</div>" +
              renderSidebarNav(effectivePage(), "mob-");
            if (wasFocusedNav) {
              var nextDrBtn = drBody.querySelector(
                '[data-toggle-nav="' + navNodeId + '"]',
              );
              if (nextDrBtn) nextDrBtn.focus();
            }
          }
        } else {
          render();
          if (wasFocusedNav) {
            var nextDeskBtn = document.querySelector(
              '.doc-sidebar [data-toggle-nav="' + navNodeId + '"]',
            );
            if (nextDeskBtn) nextDeskBtn.focus();
          }
        }
        return;
      }

      var faqBtn = target.closest("[data-toggle-faq]");
      if (faqBtn) {
        var fId = faqBtn.getAttribute("data-toggle-faq");
        var wasFocused = document.activeElement === faqBtn;
        openFaqIds[fId] = !openFaqIds[fId];
        var faqRegion = document.getElementById("faq-list-region");
        if (faqRegion) {
          faqRegion.innerHTML = renderFaqCardsHtml();
          if (wasFocused) {
            var nextBtn = faqRegion.querySelector(
              '[data-toggle-faq="' + fId + '"]',
            );
            if (nextBtn) nextBtn.focus();
          }
        } else {
          render();
        }
        return;
      }

      var faqCatBtn = target.closest("[data-faq-cat]");
      if (faqCatBtn) {
        faqCategory = faqCatBtn.getAttribute("data-faq-cat") || "all";
        render();
        return;
      }

      var faqResetBtn = target.closest("[data-reset-faq-filter]");
      if (faqResetBtn) {
        faqCategory = "all";
        faqSearchQuery = "";
        render();
        return;
      }

      var heroApiBtn = target.closest("[data-hero-api]");
      if (heroApiBtn) {
        activeHeroApiId = heroApiBtn.getAttribute("data-hero-api");
        render();
        return;
      }

      var tabBtn = target.closest("[data-tab-group]");
      if (tabBtn) {
        activeTabs[tabBtn.getAttribute("data-tab-group")] =
          tabBtn.getAttribute("data-tab-id");
        render();
        return;
      }

      var apiLangBtn = target.closest("[data-api-lang]");
      if (apiLangBtn) {
        activeApiLang = apiLangBtn.getAttribute("data-api-lang");
        render();
        return;
      }

      var copyBtn = target.closest("[data-copy-text]");
      if (copyBtn) {
        copyToClipboard(copyBtn.getAttribute("data-copy-text") || "", copyBtn);
        return;
      }

      var anchorBtn = target.closest("[data-copy-anchor]");
      if (anchorBtn) {
        var anchorId = anchorBtn.getAttribute("data-copy-anchor");
        var url = window.location.href.split("#")[0] + "#" + anchorId;
        copyToClipboard(url, null);
        showToast("已复制章节锚点链接 #" + anchorId);
        return;
      }

      var figBtn = target.closest("[data-open-lightbox]");
      if (figBtn) {
        openLightbox(figBtn.getAttribute("data-lightbox-title"));
        return;
      }

      var excerptBtn = target.closest("[data-open-excerpt]");
      if (excerptBtn) {
        openExcerptPopover(
          excerptBtn,
          excerptBtn.getAttribute("data-open-excerpt"),
        );
        return;
      }

      var drawerBtn = target.closest("[data-open-drawer]");
      if (drawerBtn) {
        openDrawer();
        return;
      }

      var fbBtn = target.closest("[data-feedback]");
      if (fbBtn) {
        showToast("感谢反馈（样板演示不写入分析事件）");
        return;
      }

      var demoLink = target.closest("[data-demo-link]");
      if (demoLink) {
        e.preventDefault();
        showToast("外链演示：" + demoLink.getAttribute("data-demo-link"));
        return;
      }

      var cmdkOpt = target.closest("[data-cmdk-idx]");
      if (cmdkOpt) {
        var idx = parseInt(cmdkOpt.getAttribute("data-cmdk-idx"), 10);
        selectCmdkItem(cmdkCurrentList[idx]);
        return;
      }

      var pop = document.getElementById("excerpt-popover");
      if (
        pop &&
        !pop.hidden &&
        !target.closest("#excerpt-popover") &&
        !target.closest("[data-open-excerpt]")
      ) {
        closeExcerptPopover();
      }
    });

    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        var bd = document.getElementById("cmdk-backdrop");
        if (bd && !bd.hidden) closeCmdk();
        else openCmdk();
        return;
      }

      if (e.key === "Escape") {
        closeCmdk();
        closeLightbox();
        closeExcerptPopover();
        closeDrawer();
        return;
      }

      var cmdkBackdrop = document.getElementById("cmdk-backdrop");
      if (cmdkBackdrop && !cmdkBackdrop.hidden) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (cmdkCurrentList.length) {
            cmdkSelectedIdx = (cmdkSelectedIdx + 1) % cmdkCurrentList.length;
            renderCmdkResults();
          }
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (cmdkCurrentList.length) {
            cmdkSelectedIdx =
              (cmdkSelectedIdx - 1 + cmdkCurrentList.length) %
              cmdkCurrentList.length;
            renderCmdkResults();
          }
        } else if (e.key === "Enter") {
          e.preventDefault();
          selectCmdkItem(cmdkCurrentList[cmdkSelectedIdx]);
        }
      }
    });

    var cmdkInput = document.getElementById("cmdk-input");
    if (cmdkInput) {
      cmdkInput.addEventListener("input", function () {
        cmdkSelectedIdx = 0;
        renderCmdkResults();
      });
    }

    document.addEventListener("input", function (e) {
      if (e.target && e.target.id === "faq-filter-input") {
        faqSearchQuery = e.target.value || "";
        var faqRegion = document.getElementById("faq-list-region");
        if (faqRegion) {
          faqRegion.innerHTML = renderFaqCardsHtml();
        }
      }
    });

    var cmdkBackdrop = document.getElementById("cmdk-backdrop");
    if (cmdkBackdrop) {
      cmdkBackdrop.addEventListener("click", function (e) {
        if (e.target === cmdkBackdrop) closeCmdk();
      });
    }
    var cmdkEsc = document.getElementById("cmdk-esc-btn");
    if (cmdkEsc)
      cmdkEsc.addEventListener("click", function () {
        closeCmdk();
      });

    var lbBackdrop = document.getElementById("lightbox-backdrop");
    if (lbBackdrop) {
      lbBackdrop.addEventListener("click", function (e) {
        if (e.target === lbBackdrop) closeLightbox();
      });
    }
    var lbClose = document.getElementById("lightbox-close-btn");
    if (lbClose) lbClose.addEventListener("click", closeLightbox);

    var exClose = document.getElementById("excerpt-close-btn");
    if (exClose) exClose.addEventListener("click", closeExcerptPopover);

    var exOpen = document.getElementById("excerpt-open-btn");
    if (exOpen) {
      exOpen.addEventListener("click", function () {
        var targetDoc = exOpen.getAttribute("data-nav-doc");
        closeExcerptPopover();
        if (targetDoc && DOCUMENTS[targetDoc]) {
          state.page = "doc";
          state.docId = targetDoc;
          ensureActiveNavAncestorsExpanded();
          render();
          notifyParentState();
          window.scrollTo(0, 0);
        }
      });
    }

    var drBackdrop = document.getElementById("drawer-backdrop");
    if (drBackdrop) drBackdrop.addEventListener("click", closeDrawer);
    var drClose = document.getElementById("drawer-close-btn");
    if (drClose) drClose.addEventListener("click", closeDrawer);

    if (global.matchMedia) {
      var mq = global.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) {
        mq.addEventListener("change", function () {
          if (state.mode === "system") render();
        });
      }
    }

    window.addEventListener("message", function (e) {
      if (!e.data || e.data.type !== "docfabric-proto-set") return;
      var next = e.data.state || {};
      Object.keys(next).forEach(function (k) {
        if (k in state) state[k] = next[k];
      });
      var normalized = effectivePage();
      if (normalized !== state.page && state.homeMode !== "first-doc") {
        state.page = normalized;
        notifyParentState();
      }
      render();
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    readStateFromQuery();
    bindGlobalEvents();
    render();
  });
})(window);
