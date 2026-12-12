import type { StatusTone } from "../../patterns/index.ts";
import {
  CHANNELS,
  CHANNEL_LABELS,
  DELIVERY_STATE_LABELS,
  channelCapabilities,
  deliveryChannel,
  type NotificationSmtpSecurity,
  type WebhookDelivery,
  type WebhookDeliveryState,
  type WebhookSubscription,
  type WebhookSubscriptionChannel,
} from "../../../services/webhookService.ts";

export const CHANNEL_OPTIONS = CHANNELS.map((channel) => ({
  value: channel,
  label: CHANNEL_LABELS[channel],
}));

export const STATE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "pending", label: DELIVERY_STATE_LABELS.pending },
  { value: "succeeded", label: DELIVERY_STATE_LABELS.succeeded },
  { value: "dead", label: DELIVERY_STATE_LABELS.dead },
];

export const STATE_TONE: Record<WebhookDeliveryState, StatusTone> = {
  pending: "info",
  succeeded: "success",
  dead: "danger",
};

export const SECURITY_OPTIONS: readonly {
  value: NotificationSmtpSecurity;
  label: string;
}[] = [
  { value: "starttls", label: "STARTTLS（推荐）" },
  { value: "tls", label: "TLS 直连" },
  { value: "none", label: "明文（仅测试环境）" },
];

export function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString("zh-CN") : "—";
}

export function subscriptionName(
  subscriptions: readonly WebhookSubscription[],
  subscriptionId: string,
): string {
  return (
    subscriptions.find((item) => item.subscriptionId === subscriptionId)
      ?.name ?? subscriptionId
  );
}

export function scopedSubscriptionLabel(
  subscription: WebhookSubscription,
): string {
  return subscription.projectId ? "项目" : "组织";
}

export function deliveryMatchesFilter(
  delivery: WebhookDelivery,
  filter: {
    state: string;
    channel: string;
    subscriptionId: string;
  },
  subscriptions: readonly WebhookSubscription[],
): boolean {
  if (
    filter.subscriptionId &&
    delivery.subscriptionId !== filter.subscriptionId
  )
    return false;
  if (filter.state && delivery.state !== filter.state) return false;
  if (filter.channel) {
    const channel = deliveryChannel(delivery, subscriptions);
    if (channel !== filter.channel) return false;
  }
  return true;
}

export function secretChannelAllowed(
  channel: WebhookSubscriptionChannel,
): boolean {
  return channelCapabilities(channel).secretRequirement !== "forbidden";
}

export const SUBSCRIPTIONS_PAGE_SIZE = 20;
