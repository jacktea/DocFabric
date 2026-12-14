import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import type {
  ApiContractOperation,
  ApiDefinitionContract,
  ApiTryItHeader,
  ApiTryItMethod,
  ApiTryItResult,
} from "../../services/apiContractTypes.ts";
import {
  buildCurlCommand,
  buildSampleJsonText,
  buildTryItUrl,
  effectiveSecurity,
} from "./apiContract.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
  Input,
  Textarea,
  toast,
} from "@docfabric/ui";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { StatusBadge, type StatusTone } from "../patterns/index.ts";
import { viewErrorFrom } from "../common/listStates.ts";

interface ApiTryItPanelProps {
  apiDefinitionId: string;
  revision: number;
  contract: ApiDefinitionContract;
  operation: ApiContractOperation;
  service: ApiDefinitionService;
  onClose?: () => void;
}

const HTTP_METHODS: ApiTryItMethod[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
];

function normalizeTryItMethod(method: string): ApiTryItMethod {
  const upper = method.toUpperCase() as ApiTryItMethod;
  return HTTP_METHODS.includes(upper) ? upper : "GET";
}

function statusToneFor(status: number | null, ok: boolean): StatusTone {
  if (!ok || status === null) return "danger";
  if (status >= 200 && status < 300) return "accent";
  if (status >= 400) return "warning";
  return "neutral";
}

function formatResponseBody(raw: string | null): string {
  if (!raw) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/**
 * 管理端在线调试执行面板（ADR-075）：
 * 通过服务端受控代理发送目标请求；所有调试凭证仅保留于当前内存会话，绝不落库。
 */
export function ApiTryItPanel({
  apiDefinitionId,
  revision,
  contract,
  operation,
  service,
  onClose,
}: ApiTryItPanelProps) {
  const defaultServer = contract.servers[0]?.url ?? "https://api.example.com";
  const [baseUrl, setBaseUrl] = useState(defaultServer);
  const [pathParams, setPathParams] = useState<Record<string, string>>({});
  const [queryParams, setQueryParams] = useState<Record<string, string>>({});
  const [headerParams, setHeaderParams] = useState<Record<string, string>>({});
  const [customHeaders, setCustomHeaders] = useState<ApiTryItHeader[]>(() => {
    const contentType = operation.requestBody?.contentTypes[0];
    return contentType ? [{ name: "Content-Type", value: contentType }] : [];
  });
  const [bearerToken, setBearerToken] = useState("");
  const [apiKeyValues, setApiKeyValues] = useState<Record<string, string>>({});

  const initialSampleBody = useMemo(() => {
    if (!operation.requestBody) return "";
    return buildSampleJsonText(contract, operation.requestBody.schema) ?? "";
  }, [contract, operation.requestBody]);

  const [bodyText, setBodyText] = useState(initialSampleBody);
  const [sending, setSending] = useState(false);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiTryItResult | null>(null);
  const [responseTab, setResponseTab] = useState<"body" | "headers">("body");
  const abortRef = useRef<AbortController | null>(null);

  // Reset per-operation inputs when switching operation or revision.
  useEffect(() => {
    abortRef.current?.abort();
    setBaseUrl(contract.servers[0]?.url ?? "https://api.example.com");
    setPathParams({});
    setQueryParams({});
    setHeaderParams({});
    const contentType = operation.requestBody?.contentTypes[0];
    setCustomHeaders(
      contentType ? [{ name: "Content-Type", value: contentType }] : [],
    );
    setBodyText(
      operation.requestBody
        ? (buildSampleJsonText(contract, operation.requestBody.schema) ?? "")
        : "",
    );
    setResult(null);
    setProxyError(null);
    setSending(false);
  }, [contract, operation, revision]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const method = normalizeTryItMethod(operation.method);
  const supportsBody = method !== "GET" && method !== "HEAD";

  const pathDefs = useMemo(
    () => operation.parameters.filter((p) => p.in === "path"),
    [operation.parameters],
  );
  const queryDefs = useMemo(
    () => operation.parameters.filter((p) => p.in === "query"),
    [operation.parameters],
  );
  const headerDefs = useMemo(
    () => operation.parameters.filter((p) => p.in === "header"),
    [operation.parameters],
  );

  const effectiveSec = useMemo(
    () => effectiveSecurity(operation, contract.security),
    [operation, contract.security],
  );
  const activeSchemeNames = useMemo(() => {
    const names = new Set<string>();
    for (const req of effectiveSec.requirements) {
      for (const name of Object.keys(req)) {
        names.add(name);
      }
    }
    return names;
  }, [effectiveSec]);

  const applicableSchemes = useMemo(
    () => contract.securitySchemes.filter((s) => activeSchemeNames.has(s.name)),
    [contract.securitySchemes, activeSchemeNames],
  );

  const mergedQuery = useMemo(() => {
    const merged: Record<string, string> = { ...queryParams };
    for (const scheme of applicableSchemes) {
      if (
        scheme.type === "apiKey" &&
        scheme.in === "query" &&
        scheme.paramName
      ) {
        const val = (apiKeyValues[scheme.name] ?? "").trim();
        if (val) merged[scheme.paramName] = val;
      }
    }
    return merged;
  }, [queryParams, applicableSchemes, apiKeyValues]);

  const targetUrl = useMemo(
    () => buildTryItUrl(baseUrl, operation.path, pathParams, mergedQuery),
    [baseUrl, operation.path, pathParams, mergedQuery],
  );

  const mergedHeaders = useMemo<ApiTryItHeader[]>(() => {
    const list: ApiTryItHeader[] = [];
    for (const param of headerDefs) {
      const val = (headerParams[param.name] ?? "").trim();
      if (val) list.push({ name: param.name, value: val });
    }
    const token = bearerToken.trim();
    if (token) {
      list.push({
        name: "Authorization",
        value: token.toLowerCase().startsWith("bearer ")
          ? token
          : `Bearer ${token}`,
      });
    }
    for (const scheme of applicableSchemes) {
      if (
        scheme.type === "apiKey" &&
        scheme.in === "header" &&
        scheme.paramName
      ) {
        const val = (apiKeyValues[scheme.name] ?? "").trim();
        if (val) list.push({ name: scheme.paramName, value: val });
      }
    }
    for (const h of customHeaders) {
      if (h.name.trim()) {
        list.push({ name: h.name.trim(), value: h.value });
      }
    }
    return list;
  }, [
    headerDefs,
    headerParams,
    bearerToken,
    applicableSchemes,
    apiKeyValues,
    customHeaders,
  ]);

  const sendRequest = async () => {
    const missingPath = pathDefs.filter(
      (p) => p.required && !(pathParams[p.name] ?? "").trim(),
    );
    if (missingPath.length > 0) {
      setProxyError(
        `请填写必填路径参数：${missingPath.map((p) => p.name).join("、")}`,
      );
      return;
    }
    if (!baseUrl.trim()) {
      setProxyError("请填写目标 Server Base URL。");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSending(true);
    setProxyError(null);
    try {
      const res = await service.executeApiDefinitionTryIt(
        apiDefinitionId,
        revision,
        {
          method,
          url: targetUrl,
          headers: mergedHeaders,
          body: supportsBody && bodyText.trim() ? bodyText : null,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setResult(res);
      }
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        const viewErr = viewErrorFrom(err);
        setProxyError(viewErr.message);
      }
    } finally {
      if (!controller.signal.aborted) {
        setSending(false);
      }
    }
  };

  const copyCurl = async () => {
    try {
      await navigator.clipboard.writeText(
        buildCurlCommand(
          method,
          targetUrl,
          mergedHeaders,
          supportsBody ? bodyText : "",
        ),
      );
      toast.success("已复制 cURL 命令");
    } catch {
      toast.error("复制失败");
    }
  };

  const hasBearerOrHttp = applicableSchemes.some((s) => s.type === "http");
  const apiKeySchemes = applicableSchemes.filter((s) => s.type === "apiKey");

  return (
    <section
      aria-label="在线调试执行"
      data-testid="api-try-it-panel"
      className="space-y-4 rounded-xl border border-primary/30 bg-muted/20 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <ConsoleIcon name="terminal" size={16} className="text-primary" />
          <h3 className="text-xs font-semibold text-foreground">
            在线调试执行（服务端受控代理）
          </h3>
          <StatusBadge tone="accent" className="text-[10px]">
            仅当前会话内存 · 不落库
          </StatusBadge>
        </div>
        {onClose && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClose}
            className="h-6 px-2 text-[11px]"
          >
            收起调试
          </Button>
        )}
      </div>

      {/* Target server & URL preview */}
      <div className="space-y-2">
        <div className="grid gap-2 md:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
          {contract.servers.length > 0 ? (
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-muted-foreground">
                预设环境 Server
              </label>
              <SelectControl
                aria-label="选择目标 Server"
                size="sm"
                value={
                  contract.servers.some((s) => s.url === baseUrl)
                    ? baseUrl
                    : "__custom__"
                }
                onChange={(val) => {
                  if (val !== "__custom__") setBaseUrl(val);
                }}
                options={[
                  ...contract.servers.map((s) => ({
                    value: s.url,
                    label: s.description
                      ? `${s.url} (${s.description})`
                      : s.url,
                  })),
                  { value: "__custom__", label: "自定义地址" },
                ]}
              />
            </div>
          ) : (
            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-muted-foreground">
                目标环境
              </span>
              <p className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground">
                契约未声明 servers，请手动填写 Base URL
              </p>
            </div>
          )}
          <div className="space-y-1">
            <label
              htmlFor="try-it-base-url"
              className="block text-[11px] font-medium text-muted-foreground"
            >
              Base URL
            </label>
            <Input
              id="try-it-base-url"
              size="sm"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
          <StatusBadge
            tone="accent"
            className="font-mono text-[10px] font-bold"
          >
            {method}
          </StatusBadge>
          <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground">
            {targetUrl}
          </code>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void copyCurl()}
              className="gap-1"
            >
              <ConsoleIcon name="copy" size={12} />
              复制 cURL
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={sending}
              data-testid="api-try-it-send"
              onClick={() => void sendRequest()}
              className="gap-1"
            >
              <ConsoleIcon name="send" size={12} />
              {sending ? "发送中…" : "发送请求"}
            </Button>
          </div>
        </div>
      </div>

      {/* Auth inputs (session memory only) */}
      {(hasBearerOrHttp || apiKeySchemes.length > 0) && (
        <div className="space-y-2 rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
            <ConsoleIcon name="key" size={13} />
            <span>鉴权凭据（可选 · 仅本次会话使用）</span>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {hasBearerOrHttp && (
              <div className="space-y-1">
                <label
                  htmlFor="try-it-bearer"
                  className="block text-[11px] text-muted-foreground"
                >
                  Bearer Token / Authorization
                </label>
                <Input
                  id="try-it-bearer"
                  type="password"
                  size="sm"
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  placeholder="输入 Bearer Token（自动加前缀）"
                />
              </div>
            )}
            {apiKeySchemes.map((scheme) => (
              <div key={scheme.name} className="space-y-1">
                <label
                  htmlFor={`try-it-apikey-${scheme.name}`}
                  className="block text-[11px] text-muted-foreground"
                >
                  {scheme.name}（{scheme.in ?? "header"}:{" "}
                  {scheme.paramName ?? "X-API-Key"}）
                </label>
                <Input
                  id={`try-it-apikey-${scheme.name}`}
                  type="password"
                  size="sm"
                  value={apiKeyValues[scheme.name] ?? ""}
                  onChange={(e) =>
                    setApiKeyValues((prev) => ({
                      ...prev,
                      [scheme.name]: e.target.value,
                    }))
                  }
                  placeholder={`输入 ${scheme.paramName ?? scheme.name}`}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Parameters */}
      {(pathDefs.length > 0 ||
        queryDefs.length > 0 ||
        headerDefs.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {pathDefs.map((p) => (
            <div key={`path-${p.name}`} className="space-y-1">
              <label
                htmlFor={`try-it-path-${p.name}`}
                className="block text-[11px] font-medium text-secondary-foreground"
              >
                {p.name}{" "}
                <span className="font-mono text-[10px] text-muted-foreground">
                  (path)
                </span>
                {p.required && (
                  <span className="ml-0.5 text-destructive">*</span>
                )}
              </label>
              <Input
                id={`try-it-path-${p.name}`}
                size="sm"
                value={pathParams[p.name] ?? ""}
                onChange={(e) =>
                  setPathParams((prev) => ({
                    ...prev,
                    [p.name]: e.target.value,
                  }))
                }
                placeholder={p.description ?? `输入 ${p.name}`}
              />
            </div>
          ))}
          {queryDefs.map((p) => (
            <div key={`query-${p.name}`} className="space-y-1">
              <label
                htmlFor={`try-it-query-${p.name}`}
                className="block text-[11px] font-medium text-secondary-foreground"
              >
                {p.name}{" "}
                <span className="font-mono text-[10px] text-muted-foreground">
                  (query)
                </span>
                {p.required && (
                  <span className="ml-0.5 text-destructive">*</span>
                )}
              </label>
              <Input
                id={`try-it-query-${p.name}`}
                size="sm"
                value={queryParams[p.name] ?? ""}
                onChange={(e) =>
                  setQueryParams((prev) => ({
                    ...prev,
                    [p.name]: e.target.value,
                  }))
                }
                placeholder={p.description ?? `输入 ${p.name}`}
              />
            </div>
          ))}
          {headerDefs.map((p) => (
            <div key={`header-${p.name}`} className="space-y-1">
              <label
                htmlFor={`try-it-header-${p.name}`}
                className="block text-[11px] font-medium text-secondary-foreground"
              >
                {p.name}{" "}
                <span className="font-mono text-[10px] text-muted-foreground">
                  (header)
                </span>
                {p.required && (
                  <span className="ml-0.5 text-destructive">*</span>
                )}
              </label>
              <Input
                id={`try-it-header-${p.name}`}
                size="sm"
                value={headerParams[p.name] ?? ""}
                onChange={(e) =>
                  setHeaderParams((prev) => ({
                    ...prev,
                    [p.name]: e.target.value,
                  }))
                }
                placeholder={p.description ?? `输入 ${p.name}`}
              />
            </div>
          ))}
        </div>
      )}

      {/* Custom Headers */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-muted-foreground">
            附加请求头
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() =>
              setCustomHeaders((prev) => [...prev, { name: "", value: "" }])
            }
            className="h-6 gap-1 px-2 text-[11px]"
          >
            <ConsoleIcon name="add" size={12} />
            添加请求头
          </Button>
        </div>
        {customHeaders.length > 0 && (
          <div className="space-y-1.5">
            {customHeaders.map((h, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <Input
                  aria-label={`请求头名称 ${idx + 1}`}
                  size="sm"
                  value={h.name}
                  onChange={(e) =>
                    setCustomHeaders((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, name: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Header Name"
                  className="w-44"
                />
                <Input
                  aria-label={`请求头值 ${idx + 1}`}
                  size="sm"
                  value={h.value}
                  onChange={(e) =>
                    setCustomHeaders((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, value: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Header Value"
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={`删除请求头 ${idx + 1}`}
                  onClick={() =>
                    setCustomHeaders((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="size-7 p-0 text-muted-foreground hover:text-destructive"
                >
                  <ConsoleIcon name="delete" size={14} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Request Body */}
      {supportsBody && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="try-it-body"
              className="text-[11px] font-medium text-muted-foreground"
            >
              请求体（Body）
            </label>
            {initialSampleBody && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setBodyText(initialSampleBody)}
                className="h-6 px-2 text-[11px]"
              >
                重置为 Schema 示例
              </Button>
            )}
          </div>
          <Textarea
            id="try-it-body"
            rows={6}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            placeholder='{"key": "value"}'
            className="font-mono text-xs"
          />
        </div>
      )}

      {/* Validation / Transport Error */}
      {proxyError && (
        <Alert variant="destructive" role="alert">
          <ConsoleIcon name="error" size={16} />
          <AlertTitle>请求未执行</AlertTitle>
          <AlertDescription>{proxyError}</AlertDescription>
        </Alert>
      )}

      {/* Result */}
      {result && (
        <div
          data-testid="api-try-it-result"
          className="space-y-2.5 rounded-xl border border-border bg-background p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                tone={statusToneFor(result.status, result.ok)}
                className="font-mono text-[11px]"
              >
                {result.ok
                  ? (result.statusText ?? String(result.status ?? ""))
                  : (result.diagnosticCode ?? "FAILED")}
              </StatusBadge>
              <span className="text-[11px] text-muted-foreground">
                耗时 {result.latencyMs} ms
              </span>
              {result.bodyTruncated && (
                <StatusBadge tone="warning" className="text-[10px]">
                  响应体已截断（上限 512 KiB）
                </StatusBadge>
              )}
            </div>
            {result.ok && (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant={responseTab === "body" ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setResponseTab("body")}
                  className="h-6 px-2 text-[11px]"
                >
                  响应体
                </Button>
                <Button
                  type="button"
                  variant={responseTab === "headers" ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setResponseTab("headers")}
                  className="h-6 px-2 text-[11px]"
                >
                  响应头（{result.headers.length}）
                </Button>
              </div>
            )}
          </div>

          {!result.ok ? (
            <Alert variant="warning">
              <ConsoleIcon name="warning" size={16} />
              <AlertTitle>{result.diagnosticCode ?? "代理执行失败"}</AlertTitle>
              <AlertDescription>
                {result.errorMessage ?? "无法连接目标服务。"}
              </AlertDescription>
            </Alert>
          ) : responseTab === "body" ? (
            <pre
              tabIndex={0}
              className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/20 p-3 font-mono text-[11px] leading-relaxed text-foreground"
            >
              <code>
                {result.body ? formatResponseBody(result.body) : "（空响应体）"}
              </code>
            </pre>
          ) : (
            <div className="max-h-60 overflow-auto rounded-lg border border-border">
              {result.headers.length === 0 ? (
                <p className="p-3 text-[11px] text-muted-foreground">
                  无响应头。
                </p>
              ) : (
                <ul className="divide-y divide-border text-[11px]">
                  {result.headers.map((h, i) => (
                    <li
                      key={`${h.name}-${i}`}
                      className="flex gap-3 px-3 py-1.5 font-mono"
                    >
                      <span className="w-44 shrink-0 font-medium text-secondary-foreground">
                        {h.name}
                      </span>
                      <span className="min-w-0 flex-1 break-all text-muted-foreground">
                        {h.value}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
