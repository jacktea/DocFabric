// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type {
  OnboardingService,
  OnboardingComputeOptions,
  OnboardingAggregate,
  CoreProject,
  CoreSpace,
  CoreDocument,
  OnboardingBase,
  DraftScanResult,
} from "../../services/onboardingService.ts";
import {
  deriveOnboardingSteps,
  onboardingProgress,
} from "../../services/onboardingService.ts";

export class FixtureOnboardingService implements OnboardingService {
  readonly demo = true;
  async compute(
    _projectId: string,
    _options?: OnboardingComputeOptions,
  ): Promise<OnboardingAggregate> {
    const authorization: CoreProject["authorization"] = {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    };
    const project: CoreProject = {
      projectId: "project-airplm",
      organizationId: "org-1",
      name: "AirPLM",
      lifecycle: "active",
      defaultLocale: "zh-CN",
      authorization,
    };
    const spaces: CoreSpace[] = [
      {
        spaceId: "space-user-guide",
        projectId: "project-airplm",
        name: "用户指南",
        slug: "space-user-guide",
        description: "",
        defaultAudience: "Customer",
        defaultLocale: null,
        ownerTeamId: null,
        ownerUserId: null,
        lifecycle: "active",
        authorization,
      },
    ];
    const documents: CoreDocument[] = [
      {
        documentId: "doc-1",
        projectId: "project-airplm",
        spaceId: "space-user-guide",
        parentNodeId: null,
        position: 1,
        ancestorPath: [],
        variants: [
          {
            locale: "zh-CN",
            title: "快速开始",
            editorialState: "approved",
            approvedRevision: 1,
            reviewRevision: null,
          },
        ],
        authorization,
      },
    ];
    const base: OnboardingBase = {
      project,
      spaces,
      documents,
      assets: [],
      sites: [],
    };
    const content: DraftScanResult = {
      found: false,
      scanned: 0,
      unverifiable: 0,
      window: 0,
    };
    const steps = deriveOnboardingSteps(base, content, null);
    return {
      base,
      content,
      signals: null,
      steps,
      progress: onboardingProgress(steps),
    };
  }
}
