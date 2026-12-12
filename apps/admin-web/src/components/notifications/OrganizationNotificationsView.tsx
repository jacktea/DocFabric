import { useMemo } from "react";
import type { Organization, Project } from "../../types.ts";
import {
  HttpWebhookService,
  type WebhookScope,
  type WebhookService,
} from "../../services/webhookService.ts";
import { NotificationsView } from "./notification-parts/NotificationsView.tsx";

// The live console always talks to the real Core; the fixture service is only
// selected by the explicit `?demo=fixture` journey. This is the P3-T068
// wiring fix exposed by the P3-T069 browser pass.
const liveWebhookService = new HttpWebhookService();

export interface OrganizationNotificationsViewProps {
  currentOrg: Organization;
  /** Offline fixture mode (`?demo=fixture`); never substitutes real Core validation. */
  demo?: boolean;
  /** Organization administrators may manage; other members get the 403 view. */
  canManage?: boolean;
  service?: WebhookService;
}

/**
 * Organization settings → 「通知与 Webhooks」 (`#/org/notifications`).
 * SMTP configuration, organization-scoped subscriptions and delivery records.
 * Only an Organization administrator can manage; members see a safe 403 view
 * that never requests or renders target URLs or secrets.
 */
export const OrganizationNotificationsView: React.FC<
  OrganizationNotificationsViewProps
> = ({ currentOrg, demo = false, canManage, service }) => {
  const manage = canManage ?? demo;
  const organizationId = demo && !service ? "org-1" : currentOrg.id;
  const scope = useMemo<WebhookScope>(
    () => ({ kind: "organization", organizationId }),
    [organizationId],
  );
  return (
    <NotificationsView
      scopeKind="organization"
      scope={scope}
      title="通知与 Webhooks"
      description="配置组织级 SMTP 邮件发送、订阅外部 Webhook/IM 通知并查看投递记录；签名密钥只显示一次。"
      canManage={manage}
      service={service ?? (demo ? undefined : liveWebhookService)}
      organizationId={organizationId}
    />
  );
};

export interface ProjectNotificationsViewProps {
  currentProject: Project;
  demo?: boolean;
  /** Project administrator or Organization administrator. */
  canManage?: boolean;
  service?: WebhookService;
}

/**
 * Project settings → 「通知」 (`#/projects/{id}/notifications`).
 * Project-scoped subscriptions and delivery records; the Organization SMTP
 * settings are only referenced as a read-only note and never requested here.
 */
export const ProjectNotificationsView: React.FC<
  ProjectNotificationsViewProps
> = ({ currentProject, demo = false, canManage, service }) => {
  const manage = canManage ?? demo;
  const projectId = currentProject.id || "project-airplm";
  const scope = useMemo<WebhookScope>(
    () => ({
      kind: "project",
      organizationId: currentProject.orgId || "org-1",
      projectId,
    }),
    [currentProject.orgId, projectId],
  );
  return (
    <NotificationsView
      scopeKind="project"
      scope={scope}
      title="通知"
      description="维护项目级 Webhook/IM 订阅并查看本项目投递记录；邮件渠道共享组织级 SMTP 配置。"
      canManage={manage}
      archived={currentProject.status === "archived"}
      service={service ?? (demo ? undefined : liveWebhookService)}
      organizationId={currentProject.orgId || "org-1"}
    />
  );
};
