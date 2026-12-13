import React, { useEffect, useMemo, useRef, useState } from "react";
import { ConsoleIcon } from "@docfabric/ui";
import {
  HttpAssetService,
  type AssetPreviewVariant,
  type AssetService,
  type CoreAssetImageInfo,
  type CoreAssetPreviewResponse,
  type CoreAssetVersionDetails,
} from "../../services/assetService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { viewErrorKind } from "../common/listStates.ts";
import {
  assetDerivedPreviews,
  assetPreviews,
  describeImagePreview,
  isDirectVectorPreview,
  previewBytes,
  previewKey,
  vectorPreviewKey,
} from "./assetPreview.ts";
import { demoServices } from "../../services/demoServices.ts";

export type AssetPreviewStateKind =
  "loading" | "image" | "placeholder" | "rejected" | "error";

interface AssetPreviewState {
  kind: AssetPreviewStateKind;
  url?: string;
  label?: string;
  title?: string;
  icon?: string;
}

const initialPreviewState: AssetPreviewState = { kind: "loading" };

/**
 * 衍生预览读取（P2-T038）与 SVG 原图直览：
 * - SVG 直接通过共享 `assetPreviews` store 读取精确版本原件并转为 Blob URL；
 * - 其余图片类型仅在服务端 `previewState=ready` 时请求 thumbnail/large；
 * - 同一缓存键并发合并为一次，失败不缓存，重试会真实重发。
 */
function useDerivedPreview(input: {
  assetId: string;
  version: number;
  variant: AssetPreviewVariant;
  mediaType?: string;
  image?: CoreAssetImageInfo | null;
  loadPreview?: (signal: AbortSignal) => Promise<CoreAssetPreviewResponse>;
  loadVector?: (
    signal: AbortSignal,
  ) => Promise<{ content: string; mediaType: string }>;
}): AssetPreviewState {
  const { assetId, version, variant, mediaType, image } = input;
  const loadRef = useRef(input.loadPreview);
  loadRef.current = input.loadPreview;
  const loadVectorRef = useRef(input.loadVector);
  loadVectorRef.current = input.loadVector;
  const { mode, label, title, icon } = describeImagePreview(image);
  // 服务端已产出栅格衍生图（previewState=ready）时，网格与预览统一消费
  // thumbnail/large，避免隐式请求精确版本原件（SVG 仅在无可用栅格衍生时直览）。
  const directVector =
    mode !== "preview" &&
    Boolean(input.loadVector) &&
    isDirectVectorPreview(image, mediaType);
  const key = directVector
    ? vectorPreviewKey(assetId, version)
    : previewKey(assetId, version, variant);
  const [state, setState] = useState<AssetPreviewState>(initialPreviewState);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let acquired = false;
    const store = directVector ? assetPreviews : assetDerivedPreviews;
    const canFetch = directVector
      ? Boolean(loadVectorRef.current)
      : mode === "preview" && Boolean(loadRef.current);

    // 非 ready 且非直览 SVG：直接可辨识占位，绝不回退原件。
    if (!canFetch) {
      setState({
        kind: "placeholder",
        label,
        title,
        icon,
      });
      return;
    }
    const existing = store.peek(key);
    if (existing) {
      const entry = store.acquire(key);
      if (entry) {
        setState({ kind: "image", url: entry.url });
        return () => store.release(key);
      }
    }
    setState(initialPreviewState);
    const fetchBytes = (sharedSignal: AbortSignal) =>
      directVector
        ? loadVectorRef.current!(sharedSignal).then((content) => ({
            content: content.content,
            mediaType: content.mediaType
              .toLowerCase()
              .startsWith("image/svg+xml")
              ? "image/svg+xml"
              : content.mediaType,
          }))
        : loadRef.current!(sharedSignal).then((response) =>
            previewBytes(response)!,
          );
    store.load(key, fetchBytes, signal).then(
      () => {
        if (signal.aborted) return;
        const entry = store.acquire(key);
        if (!entry) {
          setState({ kind: "error" });
          return;
        }
        acquired = true;
        setState({ kind: "image", url: entry.url });
      },
      (err: unknown) => {
        if (signal.aborted) return;
        // 401/403 按共享拒绝态呈现；其余读取失败回退图标占位。
        setState({
          kind: viewErrorKind(err) === "generic" ? "error" : "rejected",
        });
      },
    );
    return () => {
      controller.abort();
      if (acquired) store.release(key);
    };
  }, [key, directVector, mode, label, title, icon]);

  return state;
}

export interface AssetPreviewProps {
  assetId: string;
  version: number;
  /** 精确版本的声明媒体类型（用于识别可直接渲染的 SVG）。 */
  mediaType?: string;
  /** 服务端精确版本识别与预览状态（列表摘要或版本详情）。 */
  image?: CoreAssetImageInfo | null;
  /** 图片的替代文本（默认 AltText 或素材名；仅用于已授权渲染的 <img>）。 */
  alt: string;
  variant?: AssetPreviewVariant;
  /** 只在该版本 previewState=ready 时被调用。 */
  loadPreview?: (signal: AbortSignal) => Promise<CoreAssetPreviewResponse>;
  /** 仅用于无需转换的 SVG：直接读取精确版本原件 bytes。 */
  loadVector?: (
    signal: AbortSignal,
  ) => Promise<{ content: string; mediaType: string }>;
  /** <img> 的样式（适配容器）。 */
  imageClassName?: string;
  /** 占位/拒绝/错误图标的颜色类。 */
  iconClassName?: string;
  iconSize?: number;
}

/**
 * 素材衍生预览（P2-T038）与 SVG 直览：
 * - SVG 直接通过精确版本原件 → Blob URL 渲染完整矢量 <img>；
 * - 其余图片在服务端已确认 ready 时读取精确版本的 thumbnail/large PNG；
 * - 非可用状态呈现可辨识占位（生成中/失败/PDF/无法预览），绝不渲染破图。
 */
export const AssetPreview: React.FC<AssetPreviewProps> = ({
  assetId,
  version,
  mediaType,
  image,
  alt,
  variant = "thumbnail",
  loadPreview,
  loadVector,
  imageClassName = "max-h-full max-w-full object-contain",
  iconClassName = "text-slate-400",
  iconSize = 24,
}) => {
  const state = useDerivedPreview({
    assetId,
    version,
    variant,
    mediaType,
    image,
    loadPreview,
    loadVector,
  });
  // <img> 解码失败（如预览字节损坏）时回退占位，不渲染破图。
  const [decodeFailed, setDecodeFailed] = useState(false);

  useEffect(() => {
    setDecodeFailed(false);
  }, [state.url]);

  if (state.kind === "image" && state.url && !decodeFailed) {
    return (
      <img
        src={state.url}
        alt={alt}
        data-asset-preview="true"
        data-asset-preview-state="image"
        data-asset-preview-key={`${assetId}:${version}`}
        data-asset-preview-variant={variant}
        className={imageClassName}
        draggable={false}
        onError={() => setDecodeFailed(true)}
      />
    );
  }

  if (state.kind === "rejected") {
    return (
      <span
        data-asset-preview-state="rejected"
        role="img"
        aria-label="素材预览需要登录或访问权限"
        title="预览需要登录或访问权限；此处不显示素材内容"
        className={`inline-flex items-center justify-center ${iconClassName}`}
      >
        <ConsoleIcon name="lock" size={iconSize} />
      </span>
    );
  }

  if (state.kind === "error") {
    return (
      <span
        data-asset-preview-state="error"
        role="img"
        aria-label="素材预览加载失败"
        title="预览加载失败；已回退为图标占位"
        className={`inline-flex items-center justify-center ${iconClassName}`}
      >
        <ConsoleIcon name="error" size={iconSize} />
      </span>
    );
  }

  if (state.kind === "loading") {
    return (
      <span
        data-asset-preview-state="loading"
        role="status"
        aria-label="正在加载素材预览"
        className="inline-flex items-center justify-center"
      >
        <span
          className={`h-5 w-5 rounded-full border-2 border-slate-600 border-t-slate-300 animate-spin ${iconClassName}`}
        />
      </span>
    );
  }

  // placeholder：非图片类型、预览生成中/失败、解码失败等可辨识占位。
  const label = decodeFailed ? "预览不可解码" : (state.label ?? "无可用预览");
  const title = decodeFailed
    ? "预览字节无法解码；源文件仍可按权限下载"
    : (state.title ?? "该版本没有可用的衍生预览");
  return (
    <span
      data-asset-preview-state="placeholder"
      data-asset-preview-label={label}
      role="img"
      aria-label={label}
      title={title}
      className={`inline-flex flex-col items-center justify-center gap-1 ${iconClassName}`}
    >
      <ConsoleIcon name={state.icon ?? "image"} size={iconSize} />
      <span className="text-[10px] leading-none">{label}</span>
    </span>
  );
};

/**
 * 可见性门控：只有进入（并留有余量的）可视区才挂载真正的预览组件。
 * 网格与选择器因此只为用户实际看到的卡片请求缩略图。
 */
export const LazyAssetPreview: React.FC<
  AssetPreviewProps & { rootMargin?: string; placeholderClassName?: string }
> = ({ rootMargin = "240px", placeholderClassName, ...preview }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(() => {
    if (typeof IntersectionObserver === "undefined") return true;
    return false;
  });

  useEffect(() => {
    if (visible) return;
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    let cancelled = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (cancelled) return;
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(element);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [visible, rootMargin]);

  if (visible) return <AssetPreview {...preview} />;
  return (
    <span
      ref={ref}
      data-asset-preview-state="deferred"
      aria-hidden="true"
      className={
        placeholderClassName ??
        "inline-flex items-center justify-center text-slate-300"
      }
    >
      <ConsoleIcon name="image" size={preview.iconSize ?? 24} />
    </span>
  );
};

export interface BoundAssetMeta {
  assetId: string;
  name: string;
  version: number;
  mediaType: string;
  details: CoreAssetVersionDetails;
}

interface BoundAssetPreviewProps {
  assetId: string | null | undefined;
  assetService?: AssetService;
  demo?: boolean;
  variant?: AssetPreviewVariant;
  alt?: string;
  imageClassName?: string;
  iconClassName?: string;
  iconSize?: number;
  fallback?: React.ReactNode;
  placeholderClassName?: string;
  onResolved?: (meta: BoundAssetMeta | null, missing: boolean) => void;
}

/**
 * Given an assetId only (e.g. Space.coverImageAssetId or export cover picker),
 * resolves current asset/version metadata and delegates rendering to
 * LazyAssetPreview with graceful fallback if unavailable or unauthorized.
 */
export const BoundAssetPreview: React.FC<BoundAssetPreviewProps> = ({
  assetId,
  assetService: injectedService,
  demo = false,
  variant = "thumbnail",
  alt,
  imageClassName = "h-full w-full object-cover",
  iconClassName = "text-muted-foreground",
  iconSize = 24,
  fallback = null,
  placeholderClassName,
  onResolved,
}) => {
  const service = useMemo(
    () =>
      injectedService ??
      (demo
        ? demoServices().asset()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedService, demo],
  );
  const [state, setState] = useState<{
    meta: BoundAssetMeta | null;
    missing: boolean;
    loading: boolean;
  }>({ meta: null, missing: false, loading: Boolean(assetId) });

  useEffect(() => {
    if (!assetId) {
      setState({ meta: null, missing: false, loading: false });
      onResolved?.(null, false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setState({ meta: null, missing: false, loading: true });

    void (async () => {
      try {
        const asset = (await service.getAsset(assetId, signal)).value;
        const details = await service.getAssetVersion(
          assetId,
          asset.currentVersion,
          signal,
        );
        if (signal.aborted) return;
        const meta: BoundAssetMeta = {
          assetId,
          name: asset.name,
          version: asset.currentVersion,
          mediaType: details.mediaType,
          details,
        };
        setState({ meta, missing: false, loading: false });
        onResolved?.(meta, false);
      } catch {
        if (signal.aborted) return;
        setState({ meta: null, missing: true, loading: false });
        onResolved?.(null, true);
      }
    })();

    return () => controller.abort();
  }, [assetId, service]);

  if (!assetId || state.missing || state.loading || !state.meta) {
    return <>{fallback}</>;
  }

  const { meta } = state;
  return (
    <LazyAssetPreview
      assetId={meta.assetId}
      version={meta.version}
      variant={variant}
      mediaType={meta.mediaType}
      image={meta.details.image}
      alt={alt || meta.name}
      loadPreview={(signal) =>
        service.getAssetVersionPreview(
          meta.assetId,
          meta.version,
          variant,
          signal,
        )
      }
      loadVector={(signal) =>
        service.getAssetVersionContent(meta.assetId, meta.version, signal)
      }
      imageClassName={imageClassName}
      iconClassName={iconClassName}
      iconSize={iconSize}
      placeholderClassName={placeholderClassName}
    />
  );
};
