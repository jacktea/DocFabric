// P2-T013 共享状态纯逻辑与焦点判定单测（node:test，组件行为由 Playwright 实测）。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  errorStatus,
  errorMessage,
  isFocusableElement,
  viewErrorCopy,
  viewErrorKind,
  viewErrorFrom,
  viewStateKind,
  type FocusableProbe,
} from "../components/common/listStates.ts";

test("viewStateKind: 加载优先于错误与空态（互斥呈现的第一优先级）", () => {
  assert.equal(
    viewStateKind({
      loading: true,
      error: new Error("x"),
      hasData: false,
      filtered: false,
    }),
    "loading",
  );
});

test("viewStateKind: 错误优先于空态与数据", () => {
  assert.equal(
    viewStateKind({
      loading: false,
      error: new Error("x"),
      hasData: false,
      filtered: false,
    }),
    "error",
  );
  assert.equal(
    viewStateKind({
      loading: false,
      error: new Error("x"),
      hasData: true,
      filtered: false,
    }),
    "error",
  );
});

test("viewStateKind: 无数据时区分筛选无结果与首次空数据", () => {
  assert.equal(
    viewStateKind({
      loading: false,
      error: null,
      hasData: false,
      filtered: true,
    }),
    "no_results",
  );
  assert.equal(
    viewStateKind({
      loading: false,
      error: null,
      hasData: false,
      filtered: false,
    }),
    "initial_empty",
  );
  assert.equal(
    viewStateKind({
      loading: false,
      error: null,
      hasData: true,
      filtered: true,
    }),
    "data",
  );
});

test("viewErrorKind: 401 → auth_required（原型 E1）", () => {
  const err = Object.assign(new Error("未授权"), { status: 401 });
  assert.equal(viewErrorKind(err), "auth_required");
});

test("viewErrorKind: 403 → forbidden 且文案不泄露资源路径/名称/计数（原型 E2）", () => {
  const err = Object.assign(new Error("FORBIDDEN"), { status: 403 });
  assert.equal(viewErrorKind(err), "forbidden");
  const copy = viewErrorCopy(err);
  assert.equal(copy.title, "当前账号无访问权限");
  assert.match(copy.note ?? "", /不显示无权限资源的名称或数量/);
});

test("viewErrorKind: 无 status / 其他 status → generic", () => {
  assert.equal(viewErrorKind(new Error("网络错误")), "generic");
  assert.equal(
    viewErrorKind(Object.assign(new Error("x"), { status: 500 })),
    "generic",
  );
  assert.equal(viewErrorKind(undefined), "generic");
});

test("viewErrorCopy: auth_required 使用登录引导标题", () => {
  const copy = viewErrorCopy(Object.assign(new Error("x"), { status: 401 }));
  assert.equal(copy.title, "需要登录以继续访问");
});

test("errorStatus/errorMessage: 结构化字段与 Error 消息提取", () => {
  assert.equal(errorStatus({ status: 412 }), 412);
  assert.equal(errorStatus({ status: "412" }), undefined);
  assert.equal(errorStatus(null), undefined);
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage("raw"), "raw");
});

test("viewErrorFrom: 保留原始 err 供拒绝态分流，message 用于行内 banner", () => {
  const err = Object.assign(new Error("服务器拒绝"), { status: 403 });
  const view = viewErrorFrom(err);
  assert.equal(view.message, "服务器拒绝");
  assert.equal(viewErrorKind(view.err), "forbidden");
});

test("isFocusableElement: 按钮/链接/输入可聚焦，disabled/hidden/tabindex=-1 排除", () => {
  const probe = (over: Partial<FocusableProbe>): FocusableProbe => ({
    tag: "button",
    ...over,
  });
  assert.equal(isFocusableElement(probe({})), true);
  assert.equal(isFocusableElement(probe({ tag: "a" })), true);
  assert.equal(isFocusableElement(probe({ tag: "input", type: "text" })), true);
  assert.equal(isFocusableElement(probe({ disabled: true })), false);
  assert.equal(isFocusableElement(probe({ hidden: true })), false);
  assert.equal(
    isFocusableElement(probe({ tag: "input", type: "hidden" })),
    false,
  );
  assert.equal(isFocusableElement(probe({ tag: "div" })), false);
  assert.equal(isFocusableElement(probe({ tag: "div", tabIndex: 0 })), true);
  assert.equal(isFocusableElement(probe({ tag: "div", tabIndex: -1 })), false);
  // 大小写不敏感（真实 DOM tagName 为大写）
  assert.equal(isFocusableElement(probe({ tag: "BUTTON" })), true);
});
