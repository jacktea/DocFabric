import React, { useEffect, useRef, useState } from "react";
import type {
  AssetPreviewVariant,
  CoreAssetImageInfo,
  CoreAssetPreviewResponse,
} from "../../services/assetService.ts";
import { Icon } from "../common/Icon.tsx";
import { viewErrorKind } from "../common/listStates.ts";
import {
  assetDerivedPreviews,
  describeImagePreview,
  previewBytes,
  previewKey,
} from "./assetPreview.ts";

export type AssetPreviewStateKind =
  | "loading"
  | "image"
  | "placeholder"
  | "rejected"
  | "error";

interface AssetPreviewState {
  kind: AssetPreviewStateKind;
  url?: string;
  label?: string;
  title?: string;
  icon?: string;
}

const initialPreviewState: AssetPreviewState = { kind: "loading" };

/**
 * 衍生预览读取（P2-T038）。只有服务端 `previewState=ready` 才请求
 * thumbnail/large；同一 (asset, version, variant) 并发合并为一次，url 引用计数
 * 共享。失败不缓存，重试会真实重发。
 */
function useDerivedPreview(input: {
  assetId: string;
  version: number;
  variant: AssetPreviewVariant;
  image?: CoreAssetImageInfo | null;
  loadPreview?: (signal: AbortSignal) => Promise<CoreAssetPreviewResponse>;
}): AssetPreviewState {
  const { assetId, version, variant, image } = input;
  const loadRef = useRef(input.loadPreview);
  loadRef.current = input.loadPreview;
  const { mode, label, title, icon } = describeImagePreview(image);
  const key = previewKey(assetId, version, variant);
  const [state, setState] = useState<AssetPreviewState>(initialPreviewState);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let acquired = false;
    // 非 ready、非可预览类型：直接可辨识占位，绝不回退原件。
    if (mode !== "preview" || !loadRef.current) {
      setState({
        kind: "placeholder",
        label,
        title,
        icon,
      });
      return;
    }
    const existing = assetDerivedPreviews.peek(key);
    if (existing) {
      const entry = assetDerivedPreviews.acquire(key);
      if (entry) {
        setState({ kind: "image", url: entry.url });
        return () => assetDerivedPreviews.release(key);
      }
    }
    setState(initialPreviewState);
    const load = loadRef.current;
    assetDerivedPreviews
      .load(
        key,
        (sharedSignal) =>
          load(sharedSignal).then((response) => previewBytes(response)!),
        signal,
      )
      .then(
        () => {
          if (signal.aborted) return;
          const entry = assetDerivedPreviews.acquire(key);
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
      if (acquired) assetDerivedPreviews.release(key);
    };
  }, [key, mode, label, title, icon]);

  return state;
}

export interface AssetPreviewProps {
  assetId: string;
  version: number;
  /** 服务端精确版本识别与预览状态（列表摘要或版本详情）。 */
  image?: CoreAssetImageInfo | null;
  /** 图片的替代文本（默认 AltText 或素材名；仅用于已授权渲染的 <img>）。 */
  alt: string;
  variant?: AssetPreviewVariant;
  /** 只在该版本 previewState=ready 时被调用。 */
  loadPreview?: (signal: AbortSignal) => Promise<CoreAssetPreviewResponse>;
  /** <img> 的样式（适配容器）。 */
  imageClassName?: string;
  /** 占位/拒绝/错误图标的颜色类。 */
  iconClassName?: string;
  iconSize?: number;
}

/**
 * 素材衍生预览（P2-T038）：服务端已确认 ready 时读取精确版本的
 * thumbnail/large PNG → Blob URL 渲染 <img>；其余状态呈现可辨识占位
 * （生成中/失败/PDF/矢量图/无法预览），绝不渲染破图、绝不读取原件。
 */
export const AssetPreview: React.FC<AssetPreviewProps> = ({
  assetId,
  version,
  image,
  alt,
  variant = "thumbnail",
  loadPreview,
  imageClassName = "max-h-full max-w-full object-contain",
  iconClassName = "text-slate-400",
  iconSize = 24,
}) => {
  const state = useDerivedPreview({
    assetId,
    version,
    variant,
    image,
    loadPreview,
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
        <Icon name="lock" size={iconSize} />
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
        <Icon name="error" size={iconSize} />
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
      <Icon name={state.icon ?? "image"} size={iconSize} />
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
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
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
      <Icon name="image" size={preview.iconSize ?? 24} />
    </span>
  );
};
