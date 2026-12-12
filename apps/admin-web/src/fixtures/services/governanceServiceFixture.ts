// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { GovernanceService } from "../../services/governanceModel.ts";
import type { GovernanceQuery } from "../../services/governanceModel.ts";
import type { CoreProjectGovernance } from "../../services/governanceModel.ts";
import { fixtureGovernance } from "../governanceFixture.ts";
import type { DocumentHealth } from "../../services/editorService.ts";
import { fixtureGovernanceHealth } from "../governanceFixture.ts";
import { governanceHttpError } from "../../services/governanceService.ts";

export class FixtureGovernanceService implements GovernanceService {
  readonly demo = true;
  private readonly scenario: string;
  constructor(scenario = "") {
    this.scenario = scenario;
  }

  async list(
    projectId: string,
    query: GovernanceQuery = {},
    _signal?: AbortSignal,
  ): Promise<CoreProjectGovernance> {
    if (this.scenario === "loading") return new Promise(() => {});
    if (this.scenario === "error") {
      throw governanceHttpError(
        503,
        { code: "SERVICE_UNAVAILABLE" },
        "fixture",
      );
    }
    return fixtureGovernance(projectId, query, this.scenario);
  }

  async getHealth(
    documentId: string,
    _signal?: AbortSignal,
  ): Promise<DocumentHealth> {
    if (this.scenario === "health-loading") return new Promise(() => {});
    return fixtureGovernanceHealth(documentId, this.scenario);
  }
}
