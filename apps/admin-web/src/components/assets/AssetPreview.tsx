import React, { useEffect, useRef, useState } from "react";
import type { CoreAssetVersionContent } from "../../services/assetService.ts";
import { Icon } from "../common/Icon.tsx";
import { viewErrorKind } from "../common/listStates.ts";
import { assetPreviews, isImageMediaType } from "./assetPreview.ts";

export type AssetPreviewStateKind =
  | "loading"
  | "image"
  | "placeholder"
  | "rejected"
  | "error";

interface AssetPreviewState {
  kind: AssetPreviewStateKind;
  url?: string;
  mediaType?: string;
}

const initialPreviewState: AssetPreviewState = { kind: "loading" };

function useAssetPreview(input: {
  assetId: string;
  version: number;
  /** 列表行已知 mediaType（契约仅 fixture 提供）；非图片可免一次内容读取。 */
  mediaTypeHint?: string;
  load: () => Promise<CoreAssetVersionContent>;
}): AssetPreviewState {
  const { assetId, version, mediaTypeHint } = input;
  const key = `${assetId}:${version}`;
  const loadRef = useRef(input.load);
  loadRef.current = input.load;
  const [state, setState] = useState<AssetPreviewState>(initialPreviewState);

  useEffect(() => {
    let active = true;
    let acquired = false;
    // 已知非图片 mediaType：直接图标占位，不发起内容读取。
    if (mediaTypeHint !== undefined && !isImageMediaType(mediaTypeHint)) {
      setState({ kind: "placeholder", mediaType: mediaTypeHint });
      return;
    }
    const existing = assetPreviews.peek(key);
    if (existing && isImageMediaType(existing.mediaType)) {
      const entry = assetPreviews.acquire(key);
      if (entry) {
        acquired = true;
        setState({ kind: "image", url: entry.url, mediaType: entry.mediaType });
        return () => {
          if (acquired) assetPreviews.release(key);
        };
      }
    }
    setState(initialPreviewState);
    assetPreviews
      .load(key, () => loadRef.current())
      .then(
        ({ mediaType }) => {
          if (!active) return;
          // 非图片（如 application/pdf）保持图标占位，不渲染 <img>。
          if (!isImageMediaType(mediaType)) {
            setState({ kind: "placeholder", mediaType });
            return;
          }
          const entry = assetPreviews.acquire(key);
          if (!active || !entry) {
            if (active) setState({ kind: "error" });
            return;
          }
          acquired = true;
          setState({
            kind: "image",
            url: entry.url,
            mediaType: entry.mediaType,
          });
        },
        (err: unknown) => {
          if (!active) return;
          // 401/403 按共享拒绝态语义呈现；其余读取失败回退图标占位，
          // 均不渲染破图、不泄露资源名称/路径/计数。
          setState({
            kind: viewErrorKind(err) === "generic" ? "error" : "rejected",
          });
        },
      );
    return () => {
      active = false;
      if (acquired) assetPreviews.release(key);
    };
  }, [key, mediaTypeHint]);

  return state;
}

export interface AssetPreviewProps {
  assetId: string;
  version: number;
  mediaTypeHint?: string;
  /** 图片的替代文本（默认 AltText 或素材名；仅用于已授权渲染的 <img>）。 */
  alt: string;
  load: () => Promise<CoreAssetVersionContent>;
  /** <img> 的样式（适配容器）。 */
  imageClassName?: string;
  /** 占位/拒绝/错误图标的颜色类。 */
  iconClassName?: string;
  iconSize?: number;
}

/**
 * 素材内容真实预览（P2-T016）：经 service fetch 取版本字节 → Blob URL 渲染
 * <img>；加载中显示骨架、401/403 显示共享拒绝语义的锁占位、其余失败与非图片
 * mediaType 回退图标占位，绝不渲染破图，也不把 Core 端点 URL 直接交给
 * <img src>（该请求无法携带 Authorization 头）。
 */
export const AssetPreview: React.FC<AssetPreviewProps> = ({
  assetId,
  version,
  mediaTypeHint,
  alt,
  load,
  imageClassName = "max-h-full max-w-full object-contain",
  iconClassName = "text-slate-400",
  iconSize = 24,
}) => {
  const state = useAssetPreview({ assetId, version, mediaTypeHint, load });
  // <img> 解码失败（如损坏字节）时回退图标占位，不渲染破图。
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

  // placeholder：非图片 mediaType（或解码失败回退）保持图标占位。
  return (
    <span
      data-asset-preview-state="placeholder"
      role="img"
      aria-label="该素材类型暂不支持内联预览"
      title={
        state.mediaType
          ? `该素材类型（${state.mediaType}）以内联图标占位；可用“下载精确版本源文件”获取原始字节`
          : "该素材类型以内联图标占位"
      }
      className={`inline-flex items-center justify-center ${iconClassName}`}
    >
      <span
        className="material-symbols-outlined"
        style={{ fontSize: iconSize }}
      >
        image
      </span>
    </span>
  );
};
