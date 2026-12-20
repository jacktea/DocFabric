export interface paths {
  "/sites/{siteId}/history": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** Exact build history and live artifact availability (P3-T009) */
    get: operations["listSitePublicationHistory"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/deactivate": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Explicitly pause public serving of a Site (P3-T012)
     * @description One-way explicit serving deactivation. Requires the current project administrator or Site owner; Project archive does not block it because archive keeps live Sites serving. Drafts, builds, activation and rollback keep their exact semantics; only the two anonymous public reads pause (same-shaped 404). No restore operation exists in this contract.
     */
    post: operations["deactivateSite"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/builds/{buildId}/rollback": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** Compare a retained successful artifact with current head (P3-T009) */
    get: operations["getSiteRollbackComparison"];
    put?: never;
    /** Reuse an exact retained successful artifact (P3-T009) */
    post: operations["rollbackSitePublication"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/publications/{publicationId}/builds-with-activation": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** createSiteActivationBuild (P3-T008) */
    post: operations["createSiteActivationBuild"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/builds/{buildId}/activation": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSiteActivationComparison (P3-T008) */
    get: operations["getSiteActivationComparison"];
    put?: never;
    /** activateSitePublication (P3-T008) */
    post: operations["activateSitePublication"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/theme/resolution-v2": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** resolveSiteThemeV2 (P3-T008) */
    get: operations["resolveSiteThemeV2"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/sites": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** listSites (P3-T001) */
    get: operations["listSites"];
    put?: never;
    /** createSite (P3-T001) */
    post: operations["createSite"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSite (P3-T001) */
    get: operations["getSite"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** updateSite (P3-T001) */
    patch: operations["updateSite"];
    trace?: never;
  };
  "/sites/{siteId}/draft": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    /** saveSiteDraft (P3-T001) */
    put: operations["saveSiteDraft"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/sources": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSiteSources (P3-T002) */
    get: operations["getSiteSources"];
    /** replaceSiteSources (P3-T002) */
    put: operations["replaceSiteSources"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/sources/resolution": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** resolveSiteSources (P3-T002) */
    get: operations["resolveSiteSources"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/audience-risk": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSiteAudienceRisk (P3-T011) */
    get: operations["getSiteAudienceRisk"];
    put?: never;
    /** confirmSiteAudienceRisk (P3-T011) */
    post: operations["confirmSiteAudienceRisk"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/navigation": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSiteNavigation (P3-T003) */
    get: operations["getSiteNavigation"];
    /** replaceSiteNavigation (P3-T003) */
    put: operations["replaceSiteNavigation"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/navigation/resolution": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** resolveSiteNavigation (P3-T003) */
    get: operations["resolveSiteNavigation"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/theme": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSiteTheme (P3-T004) */
    get: operations["getSiteTheme"];
    /** replaceSiteTheme (P3-T004) */
    put: operations["replaceSiteTheme"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/theme/resolution": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** resolveSiteTheme (P3-T004) */
    get: operations["resolveSiteTheme"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/publications": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** listSitePublications (P3-T005) */
    get: operations["listSitePublications"];
    put?: never;
    /** createSitePublication (P3-T005) */
    post: operations["createSitePublication"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/publications/{publicationId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSitePublication (P3-T005) */
    get: operations["getSitePublication"];
    put?: never;
    post?: never;
    /** Delete an inactive Publication snapshot */
    delete: operations["deleteSitePublication"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/publications/{publicationId}/health": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Evaluate dependency closure inside one frozen Publication snapshot
     * @description Read-only audit of the stored immutable manifest and its immutable FAQ payloads. Authorization matches getSitePublication (Project administrator or Site owner); a cross-Site identity is the same 404. The check never reads current Document, Snippet, Asset or API Definition content, so a later archive, replacement or permission change cannot turn a frozen snapshot into a broken link and cannot rewrite it. It reports missing manifest entries, anchors, exact snippet revisions, pinned asset versions, pinned API revisions or FAQ payloads; it never repairs, rebuilds or activates anything.
     */
    get: operations["getPublicationHealth"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/site-pins": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getSitePins (P3-T001) */
    get: operations["getSitePins"];
    /** replaceSitePins (P3-T001) */
    put: operations["replaceSitePins"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List visible Projects in an Organization
     * @description Organization scope is mandatory here, not a Project switcher. Only authorized Projects and counts may be returned. All lists use permission-filtered Keyset cursor pagination: every page reads committed data at query time.
     */
    get: operations["listProjects"];
    put?: never;
    /**
     * Create a Project in an Organization
     * @description Requires effective Organization-level Project creation permission; a caller-supplied role is never authorization. No permanent Project type.
     */
    post: operations["createProject"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read a visible Project
     * @description Returns the Project metadata, lifecycle state, default locale, and the caller's effective authorization context. Returns `404` when the Project does not exist or is outside the caller's Organization/Project scope.
     */
    get: operations["getProject"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update Project settings
     * @description Requires effective Project administration permission. Archived Projects reject settings/content writes; the explicit archive command is POST /projects/{projectId}/archive and restore stays out of scope.
     */
    patch: operations["updateProject"];
    trace?: never;
  };
  "/projects/{projectId}/counts": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read permission-filtered aggregate counts for a Project
     * @description Returns aggregate counts of authorized entities visible to the caller in this Project. Restricted Spaces and Documents without read access are excluded from counts and never leaked.
     */
    get: operations["getProjectCounts"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/spaces": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List authorized Spaces in a Project
     * @description Returns cursor-paginated Spaces inside the Project filtered to those the caller is permitted to read, with optional `q`, `lifecycle`, `ownerUserId`, `includeCounts`, `sort`, and `order` parameters.
     */
    get: operations["listSpaces"];
    put?: never;
    /**
     * Create a Space owned by the path Project
     * @description Requires effective Space creation permission (Project administration); archived Project rejects creation. The path Project is the single owner; later requests cannot reparent the Space.
     */
    post: operations["createSpace"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/spaces/import/preview": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Preflight a native .dfpkg package for creating a new Space
     * @description Step 1 of Project-level new-Space import from a DocFabric native package (`.dfpkg`). Requires effective Project Administrator permission and an active Project (`403` for Editor/Reviewer/Viewer, `409 ARCHIVED` when archived). Validates ZIP integrity (SHA-256), format/KDoc version bounds, and `kind=space`, stages ready packages for 1 hour as a `pending_confirm` `import_new_space_native` job, and returns structured statistics, resource reuse vs creation counts, missing snippets, and conflict-resolved Space slug preview without writing any Space, Document or Asset.
     */
    post: operations["previewProjectSpaceImport"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/spaces/import/commit": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue atomic creation of a new Space from a staged native .dfpkg preview
     * @description Step 2 of Project-level new-Space import from a staged `.dfpkg` preview. Requires effective Project Administrator permission and an active Project. Advances the staged `pending_confirm` `import_new_space_native` job to `queued` and answers `202` with the TransferJob. Optionally accepts custom target Space `name`/`slug` and `snippetFallbackMode`.
     */
    post: operations["commitProjectSpaceImport"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/space-owner-candidates": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List eligible Space maintainers
     * @description For Project administrators. Omit spaceId for a new Space; its permissions will inherit from the Project. With spaceId, users must currently have read access to that Space. Teams belong to the owning Organization. An exact candidateId lookup returns an empty page for an unavailable assignee. Cursors bind all filters and the current permission generation; names are resolved again on each page. No counts or permissions are granted.
     */
    get: operations["listSpaceOwnerCandidates"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/documents": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Aggregate Documents from authorized Spaces in the Project
     * @description Management view across editorial states, not a second repository or a reader search. Filter effective Space/Document permissions before titles and counts. Tree nodes grant no access. No Site Active data.
     */
    get: operations["listProjectDocuments"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/analytics": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read site access, reader search and feedback metrics
     * @description Requires a direct Project administrator grant. Returns the Project's site options and one selected site's report. Out-of-scope projects and site IDs are masked. Aggregates use completed UTC days and live detail for the current UTC day. Reader searches never include the admin search surface. Failed query text is private to this authorized operation.
     */
    get: operations["getProjectAnalytics"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/governance": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read the project governance dashboard and filtered Document list
     * @description Read-only derived view over the Documents visible to the caller. The summary always covers every visible Document and is not affected by filters; items contain only Documents with at least one governance marker. needsReview and expired are evaluated on the server's UTC calendar date using the P8-T001 metadata. brokenReferences and unverifiedReferences aggregate the P8-T002 current-content contexts (each Locale WorkingCopy plus the current review/approved Revisions); external links stay unverified and are never counted as broken. Hidden Documents and Spaces never enter items, summary or total; unreadable and cross-Project Spaces are masked. This operation never changes editorial state, a Revision, the Site Draft or a Publication and never writes a Core change event.
     */
    get: operations["listProjectGovernance"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/documents": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    /** List authorized Documents owned by one Space */
    get: operations["listSpaceDocuments"];
    put?: never;
    /**
     * Create a Document and initial Locale WorkingCopy in the path Space
     * @description Path spaceId is the unique owner; projectId is resolved from that Space. Requires effective creation permission in that Space and an unarchived Project/Space. No Revision is created. Places the new Document in the unified Space tree (defaulting to the end of the Space root when parentNodeId is omitted or null); never copies an existing Document.
     */
    post: operations["createDocument"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/tree": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    /**
     * Read the unified Space tree (folders and documents) with permission masking
     * @description Requires effective read permission on the Space; invisible restricted Spaces return a masked 404. Returns visible folder and document nodes ordered by parentNodeId and dense position, with per-node strong ETags for If-Match mutations and optional locale-projected display titles. Unreadable custom-permission Documents are omitted completely without leaking IDs, titles or counts; readable child Documents under an unreadable parent Document float upward to the nearest visible ancestor or Space root while preserving relative order.
     */
    get: operations["getSpaceTree"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/folders": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Create a folder node in the Space unified tree
     * @description Requires effective Space edit permission and an unarchived Project/Space. Folders are pure structural containers (f_ short ID) with no content, revisions or ACLs, and may only be placed at the Space root or under another folder in the same Space (placing under a document returns 422 /parentNodeId).
     */
    post: operations["createSpaceFolder"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/nodes/{nodeId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
        nodeId: components["parameters"]["NodeId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /**
     * Delete an empty, unreferenced folder node from the Space tree
     * @description Requires strong If-Match, Space effective edit permission, and an unarchived Project/Space. Only kind=folder nodes may be deleted (document nodes return 422). Non-empty folders fail with 409 FOLDER_NOT_EMPTY; folders still referenced by any same-Project Site source or navigation subtree fail with 409 NODE_IN_USE.
     */
    delete: operations["deleteSpaceFolder"];
    options?: never;
    head?: never;
    /**
     * Rename/re-slug a folder or move/reorder any Space tree node
     * @description Requires strong If-Match over the node representation, Space effective edit permission (plus Document effective edit permission when moving or reordering a document node), and an unarchived Project/Space. Folders may only be moved to the Space root or under another folder (never under a document). Self-parenting, cycles, and exceeding tree depth limits return 422. Sibling reorders renumber affected groups densely and rotate every changed sibling's ETag atomically.
     */
    patch: operations["updateSpaceNode"];
    trace?: never;
  };
  "/spaces/{spaceId}/trash": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    /**
     * List trashed Documents and deleted Document variants in a Space
     * @description Requires Space read access. Returns trashed Documents and deleted variants of active Documents visible to the caller in this Space.
     */
    get: operations["listSpaceTrash"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/trash/empty": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Permanently purge all editable items in a Space trash
     * @description Requires Space edit permission and an unarchived Project/Space. Purges trashed Documents and trashed variants on which the caller holds effective Document edit permission and skips restricted items without disclosing their existence.
     */
    post: operations["emptySpaceTrash"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/asset-cleanup": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read the latest project cleanup, if any
     * @description Requires the effective Project administrator role. Active work takes precedence over past results.
     */
    get: operations["getLatestAssetCleanup"];
    put?: never;
    /**
     * Scan an unarchived Project for unreferenced Assets
     * @description Requires the effective Project administrator role. The key replays the original job. Another key submitted during active work returns that job. A scan only stages candidates and requires separate confirmation.
     */
    post: operations["startAssetCleanup"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/asset-cleanup/{jobId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        jobId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read a cleanup job and a page of candidates
     * @description Requires the effective Project administrator role. The candidate list becomes available when the scan finishes and is ordered by Asset ID. Results expose library names and dispositions without reference sources.
     */
    get: operations["getAssetCleanup"];
    put?: never;
    /**
     * Confirm, cancel or retry an Asset cleanup job
     * @description Requires the effective Project administrator role. Start and confirmation require an unarchived Project. Retry may finish already committed object reclamation in an archived Project. Confirm permanently retires only the frozen candidate set after an execution-time reference and version check. Cancel is allowed before confirmation. Retry resumes failed object deletions. Repeated accepted commands return the same job while their result is current.
     */
    post: operations["actOnAssetCleanup"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/assets/query": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Query one page of current Asset summaries
     * @description Every Project member, including members of archived Projects, may read the library. Each page reads committed metadata at query time. With unchanged data, continuation visits each match once. Uploads, replacements, image inspection, metadata edits or cleanup can change page membership or order, causing missed or repeated items across pages. Restart at the first page to refresh. A retired Asset cannot appear on later pages, and retirement of the last item still permits continuation from its saved position. Cursors expire 15 minutes from the first page. Reapply the same normalized filters, sort, direction and limit on continuation. Every page rechecks Project access. An inaccessible Project is masked as 404; an invalid, expired or mismatched cursor is 400 INVALID_CURSOR.
     */
    get: operations["queryAssets"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/asset-folders": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List the flat Asset folders of one visible Project
     * @description Every Project member, including members of archived Projects, may read the folder navigation. Folders are flat and Project-scoped; each summary carries the number of Assets whose primary location is that folder, and the envelope carries the "未分组" (no folder) count, both counted in the same authorized scope as queryAssets so a client never infers counts from an unauthorized scope. Folders never form an ACL: they organize library metadata and are not Document, Collection, Site or publication navigation. Ordered by name (bytewise, case-folded) then assetFolderId.
     */
    get: operations["listAssetFolders"];
    put?: never;
    /**
     * Create one flat Asset folder
     * @description Requires the effective Project-scope edit action (administrator, editor or reviewer; a viewer is denied) and an unarchived Project. Core trims surrounding Unicode whitespace from the name and stores the trimmed value; the stored name must be non-empty and at most 120 characters. Names are unique per Project and case-insensitive in the database locale, so a second folder whose name differs only by case or surrounding whitespace is 409 ASSET_FOLDER_NAME_CONFLICT. Replay within 24 hours returns the original creation; the same key with a different body is 409 IDEMPOTENCY_KEY_REUSED.
     */
    post: operations["createAssetFolder"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/asset-folders/{folderId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        folderId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read one visible Asset folder and its concurrency basis
     * @description Every Project member may read a folder of a visible Project. The response ETag is the If-Match basis for renameAssetFolder; an absent or cross-Project folder is the same masked 404, and a malformed id is 422.
     */
    get: operations["getAssetFolder"];
    put?: never;
    post?: never;
    /**
     * Delete one empty Asset folder
     * @description Requires the Project-scope edit action and an unarchived Project. Only a folder with no Assets at commit time is deleted; a folder that still holds an Asset is 409 ASSET_FOLDER_NOT_EMPTY and its Assets are never moved, archived or deleted implicitly. There is no recursive delete. The database refuses to orphan Assets even under concurrent upload, move or delete. An absent or cross-Project folder is the same masked 404. Deleting an already deleted folder is 404, not success.
     */
    delete: operations["deleteAssetFolder"];
    options?: never;
    head?: never;
    /**
     * Rename one Asset folder
     * @description Requires the Project-scope edit action and an unarchived Project. Requires a strong If-Match from the same folder representation; a missing precondition is 428, a stale tag 412 RESOURCE_CONFLICT. Only the display name changes: the stable assetFolderId, every Asset location and every Document/FAQ/Publication reference are untouched. A name that collides per the normalization rule is 409 ASSET_FOLDER_NAME_CONFLICT. An absent or cross-Project folder is the same masked 404.
     */
    patch: operations["renameAssetFolder"];
    trace?: never;
  };
  "/projects/{projectId}/assets/move": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Move a batch of Assets to one folder or to "未分组"
     * @description Requires the Project-scope edit action and an unarchived Project. The body names the exact Assets and, for each, the library metadata basis read from queryAssets. The whole batch commits or nothing does: every Asset must belong to this Project and match its supplied basis, and the target folder must belong to this Project, otherwise the request is 412 RESOURCE_CONFLICT with per-item pointers when a basis changed, or a masked 404 when a folder or Asset is absent or from another Project. A duplicate assetId or more than 100 items is 422. Moving updates only the nullable folder reference and rotates each Asset's metadata basis; the Asset identity, every immutable version, object key, preview, AltText, Document/FAQ reference and pinned Publication version stay exactly as they were. Concurrent move/delete/upload cannot leave an Asset in a deleted folder: the composite foreign key and row locks decide one outcome. Replay within 24 hours returns the original result; the same key with a different body is 409 IDEMPOTENCY_KEY_REUSED.
     */
    post: operations["moveAssets"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/assets": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List Asset identities of one visible Project
     * @description Assets are Project-owned library resources without per-asset ACL: every Project member reads the library, labeled by Project role. Keyset-cursor pagination ordered by assetId ascending; archived Projects stay readable. Items carry library metadata and the current version number only, never bytes or usage counts; references in Document bodies are resolved by their owning operations.
     */
    get: operations["listAssets"];
    put?: never;
    /**
     * Create an Asset identity and its first immutable version
     * @description Requires the effective Project-scope edit action (administrator, editor or reviewer; a viewer is denied) and an unarchived Project. The request carries library metadata plus the complete content as standard base64; the server decodes it, computes byteSize/sha256, writes the bytes to S3-compatible storage under a version-specific object key and commits the identity, version 1 and the durable replay record in one transaction. A storage failure returns 503 without any metadata; a database failure after the object was written removes that object. Omitted defaultAltText means an empty library default. No pseudo-success metadata is ever visible for a failed upload.
     */
    post: operations["createAsset"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/assets/import-url": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Download an external image URL into the Project Asset library
     * @description Requires the effective Project-scope edit action (administrator, editor or reviewer; a viewer is denied) and an unarchived Project. Downloads an external http(s) image URL with SSRF protection (blocking loopback, private, link-local and metadata destinations on every redirect hop), validates magic bytes and image decodability (PNG, JPEG, WebP, SVG; GIF converted to PNG), stores bytes in S3-compatible storage and creates Asset version 1 atomically with Idempotency-Key replay.
     */
    post: operations["importAssetFromUrl"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/assets/{assetId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
      };
      cookie?: never;
    };
    /**
     * Read one visible Asset identity and library default AltText
     * @description Owner Project is resolved server-side from the Asset. Invisible, cross-Project and absent targets share one masked 404. The representation (including currentVersion) is the If-Match basis for updateAsset; appending a version rotates it.
     */
    get: operations["getAsset"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Rename and/or change the library default AltText
     * @description Requires the effective Project-scope edit action and an unarchived Project, under one strong If-Match. Library metadata only: no version is created, no bytes change, and no existing Document reference, Revision or Publication is rewritten. A Document image node overrides the default at its own reference (an empty string is an explicit override); the default applies only where no override exists and is snapshotted by future publication resolution. identity and owner Project are immutable.
     */
    patch: operations["updateAsset"];
    trace?: never;
  };
  "/assets/{assetId}/versions": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
      };
      cookie?: never;
    };
    /**
     * List the immutable version history of one Asset
     * @description Keyset-cursor pagination ordered by version ascending. Every version row is immutable metadata (media type, byte size, digest, creation time); bytes are read per exact version. Older versions remain listed and readable after replacement.
     */
    get: operations["listAssetVersions"];
    put?: never;
    /**
     * Replace the Asset content by appending a new immutable version
     * @description Requires the effective Project-scope edit action and an unarchived Project. Allocates exactly currentVersion + 1, writes the bytes under a new object key and commits the version plus its replay record in one transaction; the previous versions keep their bytes, digests and metadata and stay readable by exact reference. Replacement changes no library name/AltText, no Document reference and no existing Revision or Publication. Storage failure is 503 without metadata; a database failure after the write removes the new object.
     */
    post: operations["replaceAsset"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/assets/{assetId}/versions/{version}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
        /** @description Exact immutable Asset version number; not a product version or content Revision */
        version: components["parameters"]["AssetVersionPath"];
      };
      cookie?: never;
    };
    /**
     * Read metadata and image capability of one exact Asset version
     * @description The (assetId, version) pair is the exact reference identity that Publication resolution pins. A missing exact version is masked 404.
     */
    get: operations["getAssetVersion"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/assets/{assetId}/versions/{version}/previews/{variant}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
        /** @description Exact immutable Asset version number; not a product version or content Revision */
        version: components["parameters"]["AssetVersionPath"];
        variant: components["schemas"]["AssetPreviewVariant"];
      };
      cookie?: never;
    };
    /**
     * Read a bounded PNG preview of an exact Asset version
     * @description Every request checks live Project membership, including for archived Projects. Missing, retired and inaccessible versions are masked as 404. The response includes preview bytes only when ready. It never includes source bytes or an object storage URL. All responses are no-store; a matching If-None-Match is answered without the bytes.
     */
    get: operations["getAssetVersionPreview"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/assets/{assetId}/versions/{version}/content": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
        /** @description Exact immutable Asset version number; not a product version or content Revision */
        version: components["parameters"]["AssetVersionPath"];
      };
      cookie?: never;
    };
    /**
     * Read the exact bytes of one Asset version
     * @description Returns the immutable metadata together with the complete content as standard base64, fetched from object storage by the stored version-specific key. The server verifies byteSize and sha256 against the committed metadata before responding and never serves bytes that differ from the referenced version. Storage failure is 503.
     */
    get: operations["getAssetVersionContent"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * Read Document identity, Space tree location and Locale summaries
     * @description Returns the Document's Space tree location, effective authorization context, and per-Locale summaries (latest WorkingCopy and approved Revision pointers without substituting drafts for approved Revisions).
     */
    get: operations["getDocument"];
    put?: never;
    post?: never;
    /**
     * Move a Document (and optionally its descendants) into Space trash
     * @description Requires strong If-Match, Space edit and Document edit permissions, and an unarchived Project/Space. Removes the Document from space_nodes, releases its slug, and cancels active translation jobs. Rejects with 409 NODE_IN_USE when active Sites explicitly bind the target unless force=true with Site management permission.
     */
    delete: operations["deleteDocument"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/delete-preflight": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /** Inspect child documents, soft references, and active Site bindings before deletion */
    get: operations["getDocumentDeletePreflight"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/restore": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Restore a trashed Document back into its Space tree */
    post: operations["restoreDocument"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/purge": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Permanently purge a trashed Document and its immutable revisions */
    delete: operations["purgeDocument"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/variants/{locale}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Soft-delete one Locale variant of a Document (preserving at least one active variant) */
    delete: operations["deleteDocumentVariant"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/variants/{locale}/restore": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Restore a trashed Document Locale variant back to clean draft */
    post: operations["restoreDocumentVariant"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/variants/{locale}/purge": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Permanently purge a trashed Document Locale variant and its revisions */
    delete: operations["purgeDocumentVariant"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/duplicate": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Duplicate a Document into a clean draft in the same or another same-Project Space
     * @description Requires effective read permission on the source Document and effective edit permission on the unarchived target Space (defaults to source Space; explicit targetSpaceId must belong to the same Project). Allocates a new d_ ID, Space-unique slug, Space tree node, and fresh draft WorkingCopies with remapped KDoc block IDs and intra-document #blockId anchors. Never copies historical Revisions, editorial decisions, document grants, or governance review/expiration dates.
     */
    post: operations["duplicateDocument"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/variants": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Add a new Locale variant to an existing Document
     * @description Requires effective edit permission on the Document and an unarchived Project/Space. Rejects duplicate locales with 409 VARIANT_ALREADY_EXISTS. Supports copying an initial draft from an existing locale's working copy or approved revision, or creating a blank draft with formal KDoc input. Rotates documents.metadata_version without affecting existing variants, Revisions or active Publications.
     */
    post: operations["createDocumentVariant"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/draft": {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * Read the exact Locale WorkingCopy and approved comparison basis
     * @description No implicit Locale fallback. Missing variant returns not found. This is a mutable WorkingCopy, not a Revision or Publication. ETag quotes workingCopyVersion exactly; approval basis is not a write lock.
     */
    get: operations["getWorkingCopy"];
    /**
     * Replace the exact Locale WorkingCopy without creating a Revision
     * @description Requires effective edit permission and unarchived Project/Space/Document. Only the expected current WorkingCopy version may be atomically written; reject stale input even when the approved basis has not changed. Failures preserve local input. Compare only same documentId/locale/approved basis; approval mismatch forbids automatic merge. No new Branch or Revision. If-Match is the sole WorkingCopy version precondition; see PROTOCOL.md.
     */
    put: operations["saveWorkingCopy"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/revisions": {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * List immutable Revisions for exactly one Document Locale
     * @description Optional revision selects an exact immutable snapshot for review or comparison. Revision number is not product version, API version or DefinitionRevision. Approval is a separate record, never a mutable body.
     */
    get: operations["listRevisions"];
    put?: never;
    /**
     * Freeze an exact saved WorkingCopy as an immutable Locale Revision
     * @description Requires effective submission permission and unarchived Project/Space/Document. Snapshot only expectedWorkingCopyVersion, or reject stale input. No unsaved body in this request. Review/submission/approval records in Phase 1 must name the returned documentId/locale/revision exactly; never latest. Creation alone neither approves nor publishes; no Site build or activation.
     */
    post: operations["createRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/editorial": {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * Read exact editorial pointers and immutable decision history
     * @description Returns the exact pending, approved, and archived editorial pointers plus immutable review decision history for one `(documentId, locale)` variant along with a strong actor-bound `ETag`.
     */
    get: operations["getEditorial"];
    put?: never;
    /**
     * Submit, approve, return or archive one exact Locale context
     * @description Requires a current editorial If-Match, explicit approval basis and durable idempotency key. Submit (submit_review) selects an existing exact Revision from draft/approved. Approve/return (approve) consume the exact pending Revision; return requires a nonblank reason. Archive (edit) requires a null target and freezes this Locale. Other transitions return EDITORIAL_CONFLICT. Draft saves never move the pending target. Approval does not publish. Submit accepts optional reviewerUserId and rolls back with 422 if that user lacks approve permission. Approve with Project policy `block` and at least one unresolved open annotation returns 409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL with unresolvedCount; `warn` allows approval and reports unresolvedAnnotationCount. Replays recheck permission and Project/Space/Locale archive before returning the original success. See ADR-016, ADR-062 and PROTOCOL.md for binding and precedence.
     */
    post: operations["applyEditorialAction"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/editorial/reviewer-candidates": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * List active Organization members with live approve permission on the Document
     * @description Requires live submit_review or approve permission on the target Document. Computes active Organization members intersected with live Document approve permission (covering restricted Spaces and custom Document grants) without exposing non-approvers or members outside the permission boundary. Supports literal `q` (displayName/username), `limit` (1..50) and opaque Keyset `cursor`. Invisible Documents return the same masked 404.
     */
    get: operations["listEditorialReviewerCandidates"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/editorial/reviewer": {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    /**
     * Assign, reassign or clear the active reviewer for an in_review Locale
     * @description Requires Document submit_review permission, an in_review undeleted Locale variant, strong If-Match over the stable Editorial representation and an Idempotency-Key persisted as revision_action_requests operation `assign-reviewer`. `reviewerUserId: null` clears the assignment; assigning the same reviewer is a no-op without a redundant decision row. The target must be an active Project member with live approve permission on this Document or the request returns 422. Archived Project/Space/variant is 409 ARCHIVED. Approval/return/archive also clear the active pointer while retaining historical reviewer_user_id decisions.
     */
    put: operations["assignEditorialReviewer"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/governance": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * Read Document-level owner, review date, expiration and health markers
     * @description Governance metadata is shared by all Locale variants. Any principal with Document read access may read it; an invisible Document is the same masked 404. needsReview and expired are evaluated on the server's UTC calendar date and are informational only: they never change editorial state, Revision, Site Draft or the active Publication. The strong ETag covers the stable metadata (owner, the two dates and slug) and excludes the derived annotations, so a normal midnight does not invalidate If-Match.
     */
    get: operations["getDocumentGovernance"];
    /**
     * Replace Document-level owner, review date and expiration metadata
     * @description Requires Document edit permission and an unarchived Project/Space. If-Match carries the governance ETag from getDocumentGovernance; a stale value is rejected without writing. The body replaces all three stable fields and preserves slug when omitted. The same values are a no-op with no metadata_version rotation and no Core change event. A real change rotates the Document metadata_version, writes the existing transaction audit and emits document kind document-governance-update; it never creates a Revision, changes the Site Draft, builds, activates or unpublishes anything. Owner and dates are Document-level and are not copied into historical Revisions or Publication snapshots.
     */
    put: operations["updateDocumentGovernance"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/health": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * Evaluate current broken links and dependency health
     * @description Read-only derived report for the current WorkingCopy plus the current review and approved Revisions of this Document. Any principal with Document read access may read it; an invisible Document is the same masked 404. Targets that are absent, cross-Project or unreadable by the caller share one target_unavailable reason and never expose a hidden title or existence. documentRef anchors resolve against the target Locale approved Revision; archive and permission changes are recomputed on every call. External http(s) and mailto links are never fetched and stay unverified. The report never changes editorial state, a Revision, the Site Draft or a Publication and never writes a Core event.
     */
    get: operations["getDocumentHealth"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/permissions": {
    parameters: {
      query?: {
        spaceId?: components["schemas"]["Id"];
        documentId?: components["schemas"]["Id"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Explain the current principal's effective permissions
     * @description Optional Space/Document must belong to the path Project and each other. Invisible and absent scopes return the same 404. Optional action requires that effective action; a visible but insufficient scope returns 403. A successful check does not execute an edit, review or publication.
     */
    get: operations["getPermissions"];
    /**
     * Set or remove one direct role or update the explicit scope mode
     * @description Requires effective manage_permissions, an unarchived scope and the current permission-view If-Match. Supports either setting/removing one direct userId/teamId role (requiring admission membership for the target user or a Team of the same Organization, and optionally changing Space/Document mode), or updating Space/Document mode alone without changing any direct grant. Null role removes only that source and never deletes an inherited source. Document scope rejects teamId. Project mode cannot be changed. Last eligible Project administrator cannot be removed/demoted.
     */
    put: operations["updatePermissions"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/permissions/explain": {
    parameters: {
      query: {
        userId: components["schemas"]["Id"];
        spaceId?: components["schemas"]["Id"];
        documentId?: components["schemas"]["Id"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Explain one user's effective permissions and their sources
     * @description Requires the actor's effective manage_permissions at the requested scope; a visible scope without manage_permissions returns 403. The target must be a current Organization member, otherwise the response is the same masked 404. Optional Space/Document must belong to the path Project and each other. Sources distinguish Organization admission (never a Project role or action), direct grants and Team-derived grants; inherited marks a source whose role reaches the requested nested scope. blockedReason explains an empty result. lastAdministrator reports whether the target is the only effective Project administrator.
     */
    get: operations["explainEffectivePermissions"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    /**
     * Read one visible Space
     * @description Owner Project is resolved server-side from the Space; a client cannot move a Space across Projects. Invisible, cross-Project and absent targets share one masked 404. Archived Spaces stay readable; the lifecycle field feeds later source resolution without touching any Publication.
     */
    get: operations["getSpace"];
    put?: never;
    post?: never;
    /**
     * Permanently delete a Knowledge Space and all of its data
     * @description Requires effective Project administration permission, strong If-Match against the current Space representation, and explicit `confirm: true`. Allowed for both active and archived Spaces; rejects an archived parent Project with `409 ARCHIVED`. Permanently removes all documents (active and trashed), drafts, revision history, editorial decisions, annotations, folders, grants, idempotency requests, and Space transfer jobs (staging artifact cleanup tombstones for Worker reclamation), cancels active AI jobs for Space documents, and releases the Space slug. Active Sites referencing this Space or its documents block deletion with `409 NODE_IN_USE` unless `force: true` is supplied, which atomically unbinds them from draft Site configurations without modifying historical Publications or already-activated live Sites.
     */
    delete: operations["deleteSpace"];
    options?: never;
    head?: never;
    /**
     * Update Space-owned settings
     * @description Requires effective Project administration permission; Project administrators govern Space lifecycle and settings, Space direct grants never confer them. Owner Project/identity are immutable. Archived Project or Space rejects the write; existing Revisions, Publications and Site data are never rewritten. If-Match is required for this representation; no silent overwrite is allowed.
     */
    patch: operations["updateSpace"];
    trace?: never;
  };
  "/spaces/{spaceId}/delete-preflight": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    /**
     * Inspect Space contents, soft references, and active Site bindings before permanent deletion
     * @description Requires effective Project administration permission. Reports active and trashed Document counts, folder count, readable cross-Space referencing Documents, and active Site bindings that would block non-forced deletion.
     */
    get: operations["getSpaceDeletePreflight"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/archive": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Archive the Project explicitly
     * @description Requires effective Project administration permission and an Idempotency-Key. Freezes new creation, edits and future publication builds; existing Revisions, Publications and live Sites are preserved and site deactivation stays a separate explicit operation. Archiving an already archived Project is an authorized no-op returning the current representation; restore is out of scope. The command carries no body.
     */
    post: operations["archiveProject"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/archive": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Archive the Space explicitly
     * @description Requires effective Project administration permission and an Idempotency-Key. Freezes new creation and edits inside the Space and removes it from later build source resolution; Documents, Revisions and Publications are preserved and existing Sites stay untouched. An archived parent Project rejects the command; archiving an already archived Space is an authorized no-op returning the current representation. Restore is out of scope. The command carries no body.
     */
    post: operations["archiveSpace"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/search": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Search project content in admin workspace (P4-T003)
     * @description Project-scoped administrative search covering all editorial states with query-time Core permission trimming. kind=faq searches Project FAQs including unsubmitted WorkingCopy text; FAQs are visible to every current Project member and carry no Space or Audience authorization. categoryId narrows FAQs only. kind=api_contract searches Project API definitions of every lifecycle and latest revision; they are Project-owned and visible to every current Project member, so spaceId, categoryId, locale and editorialState are rejected with API definitions (P6-T007).
     */
    get: operations["searchProject"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/snippets": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listSnippets
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    get: operations["listSnippets"];
    put?: never;
    /**
     * createSnippet
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    post: operations["createSnippet"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/snippets/{snippetId}": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getSnippet
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    get: operations["getSnippet"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/snippets/{snippetId}/draft": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getSnippetDraft
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    get: operations["getSnippetDraft"];
    /**
     * saveSnippetDraft
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    put: operations["saveSnippetDraft"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/snippets/{snippetId}/revisions": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listSnippetRevisions
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    get: operations["listSnippetRevisions"];
    put?: never;
    /**
     * createSnippetRevision
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    post: operations["createSnippetRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/snippets/{snippetId}/revisions/{revision}/approve": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * approveSnippetRevision
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    post: operations["approveSnippetRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/snippets/{snippetId}/archive": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * archiveSnippet
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    post: operations["archiveSnippet"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/snippets/{snippetId}/references": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listSnippetReferences
     * @description Project-owned Snippet and exact Locale revision. ADR-018 defines permission, archive, concurrency, replay and consumer boundaries.
     */
    get: operations["listSnippetReferences"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/publications/{publicationId}/builds": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** listPublicationBuilds (P3-T006) */
    get: operations["listPublicationBuilds"];
    put?: never;
    /** createPublicationBuild (P3-T006) */
    post: operations["createPublicationBuild"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/builds/{buildId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getPublicationBuild (P3-T006) */
    get: operations["getPublicationBuild"];
    put?: never;
    post?: never;
    /** Delete an inactive terminal Publication build history entry */
    delete: operations["deletePublicationBuild"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/rollbacks/{rollbackId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        rollbackId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Delete a Publication rollback record */
    delete: operations["deletePublicationRollback"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/builds/{buildId}/content": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /** getPublicationBuildContent (P3-T006) */
    get: operations["getPublicationBuildContent"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/previews": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * getSitePreviews (P3-T013)
     * @description Current Project administrator or current Site owner only. Lists the Site's immutable preview records in ascending identity order with their per-read derived staleness; full snapshot bodies stay on the single-preview read and this summary list never activates a Site.
     */
    get: operations["getSitePreviews"];
    put?: never;
    /**
     * createSitePreview (P3-T007)
     * @description Current Project administrator or current Site owner only. Rechecks authorization; expiry is derived under the Core locks. No public link or activation.
     */
    post: operations["createSitePreview"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/previews/{previewId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        previewId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * getSitePreview (P3-T007)
     * @description Current Project administrator or current Site owner only. Rechecks authorization; expiry is derived under the Core locks. No public link or activation.
     */
    get: operations["getSitePreview"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/previews/{previewId}/builds": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        previewId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * createSitePreviewBuild (P3-T007)
     * @description Current Project administrator or current Site owner only. Rechecks authorization; expiry is derived under the Core locks. No public link or activation.
     */
    post: operations["createSitePreviewBuild"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/previews/{previewId}/assets/{assetId}/content": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        previewId: components["schemas"]["Id"];
        assetId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * getSitePreviewAssetContent (P3-T007)
     * @description Current Project administrator or current Site owner only. Rechecks authorization; expiry is derived under the Core locks. No public link or activation.
     */
    get: operations["getSitePreviewAssetContent"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/public/sites/{siteId}/publication": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Reader manifest of the current active publication (P3-T010, P7-T004 restricted runtime)
     * @description Anonymous public reader reads remain unchanged: a public-mode publication is served without credentials and invalid credentials on a public Site are ignored. A restricted-mode publication (manifest site.access.mode=restricted) requires a valid bearer credential or docfabric_session cookie and a live Organization membership plus effective Project role on the Site's Project; no valid credential is 401 and a credential without access is a generic 403 that never discloses title, route, counts, restricted groups or content. Authorization is re-evaluated on every request and never cached across identities. Serves the exact activation head only: sites.current_publication_id and site_activation_heads.build_id must name the same succeeded build, whose artifact is fully re-verified (immutable manifest/effective-theme JSON and every pinned resource digest) on every request. Unknown Site and no active publication share one 404 body without existence disclosure. Any artifact gap or corruption is 503, never a degraded success.
     */
    get: operations["getPublicSitePublication"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/public/sites/{siteId}/publication/resources": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Reader fixed resource of the current active publication (P3-T010, P7-T004 restricted runtime)
     * @description Public-mode resources are anonymous exactly as before. For a restricted-mode publication the same credential and live Project authorization rules as getPublicSitePublication apply before any path lookup: 401 without a valid credential and a generic 403 without access, neither of which discloses whether the path exists. path is the artifact-relative resource path pinned by the manifest (assets/{assetId}/v{version}.{ext}); unpinned paths stay 404. Bytes come from the activation head's verified artifact, never from a latest Asset version, and are never cached across identities.
     */
    get: operations["getPublicSitePublicationResource"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/public/sites/{siteId}/search": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Reader search of the current active publication (P4-T005, P7-T005 restricted runtime)
     * @description Anonymous public-mode search remains unchanged, and invalid credentials on a public Site are ignored. A restricted-mode publication (manifest site.access.mode=restricted) requires a valid bearer credential or docfabric_session cookie and a live Organization membership plus effective Project role on the Site's Project; no valid credential is 401 and a credential without access is a generic 403 that never discloses title, snippet, highlight, facet, count or suggestion. Authorization is re-evaluated on every request and never cached across identities. FAQ hits are document-type projection hits of the same exact Publication (P5-T005). API definition hits are frozen apis[] projection entries of the same exact Publication (P6-T007); their revision is the exact published DefinitionRevision. The exact serving gate is re-read from the database on every request (sites.serving_state='serving', non-null current_publication_id, an activation head whose succeeded build belongs to that Publication, and a Publication of the same Site) and the search-engine query is pinned to siteId AND that current publicationId in the physically isolated reader index, so a stale index family is never authorized and never served and no admin draft index can answer (ADR-030: permission and visibility are resolved at query time). Public access mode only; unknown Site, deactivated Site and absent head share the same 404 body as the public reader reads without existence disclosure. A search-engine failure or a half-set gate is an honest 503 SEARCH_UNAVAILABLE. kind selects documents, FAQs or API definitions of this exact Publication; an optional opaque category filter narrows FAQs only and is rejected together with api_contract; faqCategories counts come from the same frozen payloads. localeFallback marks content served from a fallback locale and must never be presented as translated.
     */
    get: operations["searchSite"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/public/sites/{siteId}/analytics/page-views": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Reader page-view event of the current active publication (P8-T004)
     * @description Records one successful reader page load against the exact serving head resolved from the database at request time; the client cannot choose the publication. Anonymous public-mode Sites ignore credentials. A restricted-mode Site applies the same live reader gate as the publication reads (401 without a valid credential, generic 403 without effective Project access, no title or count disclosure). Unknown Site, deactivated Site and absent head share the reader's 404 body. The route is a Publication V1 route shape; the event is best-effort telemetry and never changes editorial state, Revisions, Site Draft, an Active Publication, search results or governance markers. The anonymous session is only used to derive a Site+UTC-day scoped visitor key; no identity, IP, UA or raw session is stored or logged. A database or write failure is an honest 503 ANALYTICS_UNAVAILABLE, never a fabricated 204. ADR-047.
     */
    post: operations["recordSitePageView"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/public/sites/{siteId}/analytics/feedback": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Reader helpful-vote tally of the current active publication (P8-T004)
     * @description Returns the deduplicated helpful/not-helpful vote tally for one reader route. Completed UTC days come from the long-term daily aggregate; the current UTC day is read from raw detail so a vote is visible immediately. The helpful rate is null when the denominator is zero and is never 0%. Anonymous public-mode Sites ignore credentials; restricted-mode Sites apply the live reader gate with no content or count disclosure on 401/403. Unknown/deactivated/absent head is the reader 404. The tally is observational feedback, not editorial or publication state. ADR-047.
     */
    get: operations["getSiteFeedback"];
    put?: never;
    /**
     * Submit one reader helpful vote for the current active publication (P8-T004)
     * @description Upserts the caller's current vote for one reader route and returns the deduplicated tally. A vote is unique per Site + route + UTC day + anonymous session: repeating the same value is idempotent, the opposite value replaces the vote without increasing the total, and a new UTC day is a new vote. Anonymous public-mode Sites ignore credentials; restricted-mode Sites apply the live reader gate with no content or count disclosure on 401/403. The body's route, vote and session are validated; the serving publication is resolved server-side. A vote never changes editorial state, Revisions, Site Draft, an Active Publication, search results or governance markers. ADR-047.
     */
    post: operations["submitSiteFeedback"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/faqs": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listFaqs
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. Optional categoryId selects active-category members; uncategorized=true selects FAQs with zero memberships. The two filters are mutually exclusive and a continuation fixes the original filter. ADR-032/033.
     */
    get: operations["listFaqs"];
    put?: never;
    /**
     * createFaq
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    post: operations["createFaq"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getFaq
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    get: operations["getFaq"];
    put?: never;
    post?: never;
    /** Move an FAQ into Project FAQ trash */
    delete: operations["deleteFaq"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/faqs/trash": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /** List trashed FAQs and deleted FAQ variants in a Project */
    get: operations["listProjectFaqTrash"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/faqs/trash/empty": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Permanently purge all trashed FAQs and FAQ variants in a Project */
    post: operations["emptyProjectFaqTrash"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/restore": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Restore a trashed FAQ back to active Project FAQs */
    post: operations["restoreFaq"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/purge": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Permanently purge a trashed FAQ and its immutable revisions */
    delete: operations["purgeFaq"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/variants": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Add a new Locale variant to an existing FAQ or reopen a trashed variant as draft */
    post: operations["createFaqVariant"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/variants/{locale}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        faqId: components["parameters"]["FaqId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Soft-delete one Locale variant of an FAQ (preserving at least one active variant) */
    delete: operations["deleteFaqVariant"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/variants/{locale}/restore": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        faqId: components["parameters"]["FaqId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Restore a trashed FAQ Locale variant back to clean draft */
    post: operations["restoreFaqVariant"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/variants/{locale}/purge": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        faqId: components["parameters"]["FaqId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Permanently purge a trashed FAQ Locale variant and its revisions */
    delete: operations["purgeFaqVariant"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/locales": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * createFaqLocale
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    post: operations["createFaqLocale"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/draft": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getFaqWorkingCopy
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    get: operations["getFaqWorkingCopy"];
    /**
     * saveFaqWorkingCopy
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    put: operations["saveFaqWorkingCopy"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/revisions": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listFaqRevisions
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    get: operations["listFaqRevisions"];
    put?: never;
    /**
     * createFaqRevision
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    post: operations["createFaqRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/editorial": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getFaqEditorial
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    get: operations["getFaqEditorial"];
    put?: never;
    /**
     * applyFaqEditorialAction
     * @description Project-scoped FAQ; no Space, category ACL, Publication or search writes. Current Project authorization and archive checks precede replay. ADR-032.
     */
    post: operations["applyFaqEditorialAction"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/faq-categories": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List Project FAQ categories
     * @description Project-owned organization metadata with no Space, Primary or category ACL. Project membership reads. Active categories are returned unless includeArchived=true; items are ordered by categoryId ascending, the stable cursor identity, while sortOrder remains a persisted presentation hint maintained by updateFaqCategory. Cursors bind principal, Project, filter, limit and permission generation. ADR-033.
     */
    get: operations["listFaqCategories"];
    put?: never;
    /**
     * Create a Project FAQ category
     * @description Requires the effective Project edit action and an unarchived Project. Name is trimmed, 1..200 characters and unique per Project case-insensitively across active and archived categories. sortOrder defaults to 0 and must be non-negative. Idempotency-Key replays the exact 201 for 24 hours after current authorization and archive checks. ADR-033.
     */
    post: operations["createFaqCategory"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faq-categories/{categoryId}": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one Project FAQ category
     * @description Authenticated Project membership read; unknown and cross-Project identities share one masked 404. ETag is the If-Match basis for updateFaqCategory. ADR-033.
     */
    get: operations["getFaqCategory"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Rename or reorder a Project FAQ category
     * @description Partial update of name and/or sortOrder with the strong ETag of this exact category. Requires the effective Project edit action, an unarchived Project and an active category; an archived category is frozen. A duplicate Project name or a non-negative sortOrder violation is 422. ADR-033.
     */
    patch: operations["updateFaqCategory"];
    trace?: never;
  };
  "/faq-categories/{categoryId}/archive": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Archive a Project FAQ category
     * @description One-way terminal archive. Requires the effective Project edit action, an unarchived Project and an Idempotency-Key; the command carries no body. Archiving detaches every FAQ membership of this category in the same transaction and emits transactional events and audits; no FAQ content or Revision changes. Archiving an already archived category with a fresh key is the authorized no-op returning the current representation. No restore or permanent delete exists in V1. ADR-033.
     */
    post: operations["archiveFaqCategory"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/categories": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the ordinary category memberships of one FAQ
     * @description FAQ identity categories are ordinary 0..N organization metadata (never per-Locale, Primary, ACL or a duplicate FAQ). Requires current Project membership; unknown and cross-Project identities are masked 404. ETag is the If-Match basis for replaceFaqCategoryAssignments. ADR-033.
     */
    get: operations["getFaqCategoryAssignments"];
    put?: never;
    /**
     * Replace the ordinary category memberships of one FAQ
     * @description Full replacement of the 0..N member set; an empty array is the explicit uncategorized state. Requires the effective Project edit action, an unarchived Project, a FAQ with at least one non-archived Locale, and the strong ETag of the current membership view. Every categoryId must be an active category of the same Project; duplicates, unknown, cross-Project or archived categories are 422 without existence details. Idempotency-Key replays the exact successful response for 24 hours after current authorization and archive checks. Never copies FAQ content or creates a second identity. ADR-033.
     */
    post: operations["replaceFaqCategoryAssignments"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/faqs/{faqId}/related-documents": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Resolve typed related Documents in an FAQ answer
     * @description Read-only resolution of documentRef nodes already present in the answer KDoc; it never stores a second copy or changes the referenced Document's Space. Defaults to the current WorkingCopy of the required Locale; revision selects an exact immutable Revision answer. Each occurrence reports documentId, referenceId and targetBlockId with state available|archived|unavailable|missing. unavailable and missing share the masked Document 404 caliber and return no title, summary or spaceId. Document editorial state never gates the FAQ. ADR-033.
     */
    get: operations["getFaqRelatedDocuments"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/api-definitions": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listApiDefinitions
     * @description Project-level API definition identity list. Never a Space, Collection membership, ACL or Publication selector. A continuation fixes the original lifecycle filter, limit and permission generation. P6-T001.
     */
    get: operations["listApiDefinitions"];
    put?: never;
    /**
     * createApiDefinition
     * @description Creates Project-level API definition identity. The slug is immutable and unique inside the Project. No OpenAPI document is accepted here; revision import belongs to P6-T002. P6-T001.
     */
    post: operations["createApiDefinition"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getApiDefinition
     * @description Reads exact Project-level API definition identity and its derived latest revision summary. Contains no publication, editorial or indexed state. P6-T001.
     */
    get: operations["getApiDefinition"];
    put?: never;
    post?: never;
    /**
     * Move a Project-level API definition into Project API trash
     * @description Requires strong If-Match, Project edit permission, and an unarchived Project. Moves the API definition (including archived definitions or definitions with revisions) into trash and immediately releases its slug. Rejects with 409 NODE_IN_USE when active Sites explicitly reference the definition in site_sources unless force=true with Site management permission.
     */
    delete: operations["deleteApiDefinition"];
    options?: never;
    head?: never;
    /**
     * updateApiDefinition
     * @description Conditionally replaces display metadata. slug is absent from the request. Archived definitions reject every update. A new revision also rotates the ETag. P6-T001.
     */
    patch: operations["updateApiDefinition"];
    trace?: never;
  };
  "/projects/{projectId}/api-definitions/trash": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List trashed API definitions in a Project
     * @description Lists soft-deleted API definitions currently held in the Project's API trash, including deletion timestamps, actors, and strong `ETag` values needed for restore or permanent purge.
     */
    get: operations["listProjectApiDefinitionTrash"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/api-definitions/trash/empty": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Permanently purge all trashed API definitions in a Project
     * @description Requires Project administration/edit authorization, an unarchived Project, and explicit confirmation. Permanently purges all trashed API definitions and their source revisions without altering frozen published Site snapshots.
     */
    post: operations["emptyProjectApiDefinitionTrash"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/delete-preflight": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    /**
     * Inspect revisions, document apiRef soft references, and active Site bindings before deletion
     * @description Read-only preflight check returning the stored revision count, count of Documents referencing this definition via `apiRef`, and active Site bindings (`activeSiteBindings`) that would block deletion unless `force=true` is authorized.
     */
    get: operations["getApiDefinitionDeletePreflight"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/restore": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Restore a trashed API definition back to Project definitions (reallocating slug if taken)
     * @description Requires strong `If-Match`, Project `edit` permission, and an unarchived Project. Restores a soft-deleted API definition back to active Project definitions and sets `slugReallocated: true` if its previous slug was claimed while in trash.
     */
    post: operations["restoreApiDefinition"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/purge": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /**
     * Permanently purge a trashed API definition and its source revisions without disturbing published snapshots
     * @description Requires strong `If-Match`, Project `edit` permission, an unarchived Project, and explicit trash-purge confirmation. Permanently deletes the trashed API definition and its stored revisions; published Site snapshots retain their pinned immutable payloads.
     */
    delete: operations["purgeApiDefinition"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/archive": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * archiveApiDefinition
     * @description Archives a Project-level API definition. Archived is terminal; no restore operation exists and archived slugs are never reusable unless the definition is later deleted under the zero-revision rule. This operation never touches revisions, Publications, indexes or previews. P6-T001.
     */
    post: operations["archiveApiDefinition"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/revisions": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * listApiDefinitionRevisions
     * @description Lists immutable definition revisions newest first. Items never contain the raw document or validation diagnostics. Revision history is not an editorial or publication state. P6-T001.
     */
    get: operations["listApiDefinitionRevisions"];
    put?: never;
    /**
     * importApiDefinitionRevision
     * @description Parses and validates one OpenAPI 3.0.x/3.1.x document and appends exactly one immutable definition revision. Blocking findings return 422 without creating a revision; non-blocking semantic errors create a retained revision whose validation state is invalid and which is never usable for publication. The latest revision and every Publication stay untouched. Requires Idempotency-Key. P6-T002.
     */
    post: operations["importApiDefinitionRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/revisions/preflight": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * preflightApiDefinitionRevision
     * @description Read-only pre-parse and validation of one OpenAPI 3.0.x/3.1.x document. Returns the assessed format/version/stats, validation diagnostics with real document line/column locations, whether the document can be imported, the next revision number and the delta against the latest stored revision. Writes no revision, event or audit row, so cancelling after this call leaves history and Publications untouched. P6-T002.
     */
    post: operations["preflightApiDefinitionRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/revisions/{revision}": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getApiDefinitionRevision
     * @description Reads one exact immutable definition revision, including the original document text and the stored validation result. It is not a WorkingCopy, Document Revision, approval or Publication head. P6-T001.
     */
    get: operations["getApiDefinitionRevision"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue AI getting-started guide generation from an exact API revision
     * @description Pins the exact immutable `ApiDefinitionRevision` and requires a live Project membership with API definition read access, target Space `edit` permission, an unarchived Project and target Space, an active Organization AI toggle (`enabled=true`), Project `authoringEnabled=true` and a required `Idempotency-Key`. When `operationIds` is present every value must exist in this exact revision; any missing operation or invalid revision/scope returns one masked `422 AI_SOURCE_SCOPE_INVALID`. Generation reads only the stored normalized contract, applies a 48,000-character operation-boundary budget, and never reads annotations. The guide is staged in `resultPayload`; nothing is written to a Document until `commitAiApiGuideJob`.
     */
    post: operations["generateApiDefinitionGuide"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/revisions/{revision}/contract": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * getApiDefinitionContract
     * @description Reads the normalized, read-only view of one exact immutable definition revision. The model is derived from the stored document on every read; it is not persisted, cached as a resource, published or indexed, and it never guarantees runtime authentication behavior. OpenAPI 3.1 type arrays containing null are reported as type plus nullable, root security OR semantics are kept, a literal empty security array closes authentication at the operation, and an omitted operation security inherits the root value. P6-T004.
     */
    get: operations["getApiDefinitionContract"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/api-definitions/{apiDefinitionId}/revisions/{revision}/try-it": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Execute a live API Try-It request through the authenticated admin proxy
     * @description Authenticated project members only (excluding read_only API tokens). Validates the revision exists, releases the database transaction before network I/O, enforces SSRF protections (blocking metadata, loopback and private network addresses unless explicitly enabled by deployment config), strips hop-by-hop headers, disables automatic redirects, and returns the upstream response or structured proxy diagnostic without persisting credentials, requests, or responses. ADR-075.
     */
    post: operations["executeApiDefinitionTryIt"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read Organization basic profile
     * @description Active members may read the Organization in their credential scope. Unknown, out-of-scope and inaccessible Organizations all return 404.
     */
    get: operations["getOrganizationProfile"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update Organization basic profile
     * @description Requires the Organization administrator role and one current strong ETag. Omitted fields retain their values. A normalized no-op keeps its ETag and emits no change event. The Organization identity, permissions, credential scope and Publication references retain their existing values.
     */
    patch: operations["updateOrganizationProfile"];
    trace?: never;
  };
  "/organizations/{organizationId}/counts": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * Read permission-filtered aggregate counts for an Organization
     * @description Active members may read aggregate counts for their Organization; projects counts only Projects where the caller holds a Project role.
     */
    get: operations["getOrganizationCounts"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/members": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List Organization members and their Organization roles
     * @description Any Organization member may read the roster. Cursor pagination by userId. Organization roles administer the enterprise back office and never become Project roles. lastAdministrator marks the only remaining Organization administrator; P7-T002 adds the guard that keeps at least one Organization administrator.
     */
    get: operations["listOrganizationMembers"];
    put?: never;
    /**
     * Admit an existing identity or create a local account in the Organization
     * @description Requires Organization administrator. Exactly one of userId or the email form creates the membership: userId admits an existing identity; email + displayName + initialPassword creates a local account and admits it atomically. This repository's identity contract has no email invitation, pending-invite or JIT provisioning state (ADR-040). A duplicate membership returns 409 MEMBERSHIP_EXISTS, a taken email returns EMAIL_EXISTS and a taken explicit username returns USERNAME_EXISTS. The Organization role never grants a Project role.
     */
    post: operations["createOrganizationMember"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/members/{userId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    get?: never;
    /**
     * Change one Organization membership profile or role
     * @description Requires Organization administrator and the current membership ETag. Role changes stay Organization-scoped; Project, Space and Document sources are untouched, and the new role still never becomes a Project role. Profile, email, username and status changes are limited to a target whose only Organization is this one. The last remaining Organization administrator cannot be demoted.
     */
    put: operations["updateOrganizationMember"];
    post?: never;
    /**
     * Remove one Organization membership and its in-Organization grants
     * @description Requires Organization administrator. Removing admission deletes the user's Team memberships and every direct Project, Space and Document role grant inside the Organization, so a later readmission never resurrects an old grant. The last Organization administrator and the last effective Project administrator (direct or Team-derived) cannot be removed. Idempotent replay of an already removed membership is not modeled; a missing membership returns 404.
     */
    delete: operations["removeOrganizationMember"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/members/{userId}/password-reset": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Reset one member's local password
     * @description Requires Organization administrator. Only a target whose sole Organization membership is this Organization may be reset; a target in another Organization returns USER_HAS_OTHER_ORGANIZATIONS. The administrator may supply a password or omit it to have the server generate one; a generated temporary password is returned once and never stored in plaintext. Resetting revokes every session of the target and sets must_change_password. An administrator cannot reset their own password here; use changeAuthPassword.
     */
    post: operations["resetOrganizationMemberPassword"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/teams": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List Teams in an Organization
     * @description Any Organization member may read Teams. Permission-filtered snapshot cursor pagination; Teams are organization-scoped and never become a fifth default role, a Collection ACL or a publication source.
     */
    get: operations["listTeams"];
    put?: never;
    /**
     * Create an Organization Team
     * @description Requires Organization administrator. Team names are unique per Organization. Initial members are optional and must already be Organization members. Creates no Organization role and no project grant.
     */
    post: operations["createTeam"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/teams/{teamId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        teamId: components["parameters"]["TeamId"];
      };
      cookie?: never;
    };
    /**
     * Read a Team and its members
     * @description Any member of the owning Organization may read the Team.
     */
    get: operations["getTeam"];
    /**
     * Rename a Team or change its description
     * @description Requires Organization administrator and the current Team ETag. Team membership and Project/Space grants are separate operations.
     */
    put: operations["updateTeam"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/teams/{teamId}/members": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        teamId: components["parameters"]["TeamId"];
      };
      cookie?: never;
    };
    get?: never;
    /**
     * Replace the full Team member list
     * @description Requires Organization administrator and the current Team ETag. Every listed user must already be an Organization member. Removing the last effective Project administrator is rejected even when it is Team-derived.
     */
    put: operations["replaceTeamMembers"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/members": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List effective Project members and their role sources
     * @description Requires Project read access. Returns direct members and Team-derived members with explicit sources; Organization roles are never presented as Project roles. Collections never contribute a member.
     */
    get: operations["listProjectMembers"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/identity-provider": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * Read the Organization OIDC identity provider
     * @description Requires Organization administrator. The client secret is never returned; hasClientSecret only reports whether one is stored. Non-members receive the masked 404.
     */
    get: operations["getOrganizationIdentityProvider"];
    /**
     * Create or update the Organization OIDC identity provider
     * @description Requires Organization administrator. Send If-None-Match `*` to create; send If-Match with the current ETag to update. Exactly one of the two preconditions is required (428 otherwise). An unchanged clientSecret may be omitted on update; a submitted secret replaces the stored one and is never returned. Callback URL and allowed return URLs are fixed configuration used for redirect checks, never derived from Host.
     */
    put: operations["putOrganizationIdentityProvider"];
    post?: never;
    /**
     * Delete the Organization OIDC identity provider
     * @description Requires Organization administrator and the current ETag. Refused with 409 while any account binding exists; bindings are explicit and must be removed first. Remaining sessions for the provider are revoked.
     */
    delete: operations["deleteOrganizationIdentityProvider"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/identity-provider/accounts": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List explicit provider account bindings
     * @description Requires Organization administrator. Returns existing Organization members linked to provider subjects; no secret or token is present.
     */
    get: operations["listIdentityProviderAccounts"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/identity-provider/accounts/{userId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    get?: never;
    /**
     * Bind an existing Organization member to a provider subject
     * @description Requires Organization administrator. The target user must already be a member of this Organization (422 otherwise). A subject can map to only one user per provider (409). No user, membership or Project grant is created.
     */
    put: operations["bindIdentityProviderAccount"];
    post?: never;
    /**
     * Remove a provider account binding
     * @description Requires Organization administrator. Removes the explicit binding and revokes that user's sessions for this provider; it never changes Organization membership or Project grants.
     */
    delete: operations["unbindIdentityProviderAccount"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/api-tokens": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List Organization-scoped API tokens
     * @description Requires Organization administrator. Returns metadata only: label, owner, short prefix, creation/expiry and revocation. The raw token is never returned after creation. Cursor pagination by token id.
     */
    get: operations["listOrganizationApiTokens"];
    put?: never;
    /**
     * Issue an Organization-scoped API token
     * @description Requires Organization administrator. The token owner must be a current member of this Organization. The token is returned once and only its SHA-256 hash and a short prefix are stored. It inherits the owner's roles inside this Organization and grants no access outside it.
     */
    post: operations["createOrganizationApiToken"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/api-tokens/{tokenId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        tokenId: components["parameters"]["ApiTokenId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /**
     * Revoke an Organization-scoped API token
     * @description Requires Organization administrator. Revocation is idempotent only in the sense that the token stops authenticating; a token owned by another Organization is indistinguishable from an absent token (404).
     */
    delete: operations["revokeOrganizationApiToken"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/oidc/{organizationId}/authorize": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * Start an OIDC authorization-code login
     * @description Anonymous. Requires an enabled provider. returnTo must equal one configured allowed return URL exactly (no prefix or normalization); when omitted the server uses the first configured allowed return URL. The response redirects to the discovered authorization endpoint with a single-use state, nonce and PKCE S256 challenge; redirect_uri is the configured callback URL, never derived from the request Host.
     */
    get: operations["startOidcLogin"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/oidc/callback": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Complete an OIDC authorization-code login
     * @description Anonymous. Consumes the single-use state, exchanges the code with PKCE, verifies the RS256 ID Token (iss/aud/exp/nonce), requires an explicit account binding and current Organization membership, then creates a revocable session cookie and redirects to the allowlisted returnTo. No user, membership or Project grant is created.
     */
    get: operations["completeOidcLogin"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/session": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the current browser session
     * @description Anonymous endpoint authenticated only by the HttpOnly session cookie. Returns the authenticated principal, Organization and absolute expiry. The display name comes from the current Organization row on every read. Missing, expired or revoked sessions are 401.
     */
    get: operations["getAuthSession"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/logout": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Revoke the current browser session
     * @description Anonymous endpoint authenticated only by the session cookie. Revokes the session row, clears the cookie and returns no content. It does not change Organization membership or any authorization source.
     */
    post: operations["logoutAuthSession"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/login": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Sign in with a global username or email and password
     * @description Anonymous. Verifies a global local account by exactly one of username or email. Exactly one Organization (or a valid explicit organizationId) creates the Organization-scoped session and sets docfabric_session. A user with several Organizations receives a five-minute single-use selectionToken and no cookie until selectLoginOrganization consumes it. Wrong password, unknown identifier, disabled account and no admitted Organization share one 401 body. Repeated failures return 429 with Retry-After and are counted per account, so switching between username and email does not reset the lockout.
     */
    post: operations["loginWithPassword"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/login/organization": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Finish a multi-Organization password login
     * @description Anonymous. Consumes the single-use selectionToken returned by loginWithPassword and creates a session for the selected Organization. The token is stored hashed, expires after five minutes and can be used once. Missing, expired, consumed or mismatched tokens return LOGIN_SELECTION_INVALID; a user without current membership returns 403.
     */
    post: operations["selectLoginOrganization"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/organizations": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List Organizations available to the current principal
     * @description Authenticated by the browser session or a bearer credential. Returns the user's current Organization memberships with name and Organization role. A session or Organization-scoped token only sees its own Organization in this list; a trusted bootstrap credential sees all. Listing an Organization never grants access beyond the credential's scope.
     */
    get: operations["listAuthOrganizations"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/session/organization": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Switch the current password session to another Organization
     * @description Cookie-only. Requires a current membership in the target Organization. A password session is revoked and replaced by a fresh token for the target Organization. An OIDC session is bound to the provider and Organization that authenticated it and returns 409 ORGANIZATION_SWITCH_REQUIRES_LOGIN; the user must re-authenticate through the target Organization's provider.
     */
    post: operations["switchAuthOrganization"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/auth/password": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Change the current account password
     * @description Cookie-only. Requires the current password and a new password of 8-256 characters. On success the current session is rotated, every other session of the account is revoked, and must_change_password is cleared. A user without a local password receives PASSWORD_NOT_SET; an Organization administrator must reset it or the user continues with OIDC.
     */
    post: operations["changeAuthPassword"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/site-runtimes": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List SiteRuntimes configured for an Organization
     * @description Active Organization members may read configured rendering runtimes. Non-administrators receive `internalUrl: null` to protect internal topology; only Organization administrators see `internalUrl`.
     */
    get: operations["listOrganizationSiteRuntimes"];
    put?: never;
    /**
     * Create a SiteRuntime for an Organization
     * @description Requires Organization administrator role and Idempotency-Key (24h). Validates `publicBaseUrl` and applies SSRF checks to `internalUrl` when provided. Setting `isDefault: true` atomically clears any previous default runtime in the Organization.
     */
    post: operations["createOrganizationSiteRuntime"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/site-runtimes/{runtimeId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        runtimeId: components["parameters"]["RuntimeId"];
      };
      cookie?: never;
    };
    /**
     * Read one Organization SiteRuntime
     * @description Active Organization members may read one runtime with strong ETag. `internalUrl` is masked as null for non-administrators.
     */
    get: operations["getOrganizationSiteRuntime"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update an Organization SiteRuntime
     * @description Requires Organization administrator role and exact If-Match strong ETag. Protects against disabling the sole active default runtime when sites depend on it without replacement (`DEFAULT_RUNTIME_REQUIRED`). Never rewrites historical Publications.
     */
    patch: operations["updateOrganizationSiteRuntime"];
    trace?: never;
  };
  "/organizations/{organizationId}/site-runtimes/{runtimeId}/health-check": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        runtimeId: components["parameters"]["RuntimeId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Probe health of a configured SiteRuntime
     * @description Organization administrators or Project members with Site management permissions may trigger an SSRF-validated `/_healthz` probe without following redirects. Never leaks `internalUrl` to non-administrators.
     */
    post: operations["checkOrganizationSiteRuntimeHealth"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/entrypoints": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * List entrypoints bound to a Site
     * @description Project members may inspect all active, pending and revoked entrypoints ordered by `isPrimary DESC, priority DESC, createdAt ASC`.
     */
    get: operations["listSiteEntrypoints"];
    put?: never;
    /**
     * Register a new entrypoint for a Site
     * @description Project administrator or admitted Site owner only; frozen when Project or Site is archived. Requires Idempotency-Key. Rejects any `(host, basePath)` already claimed by another active or revoked row to prevent domain takeover (`ENTRYPOINT_CONFLICT`). Since `0.75.0` `kind: managed_default` only performs the first-ever binding for a Site without a platform address; once a managed row exists the request returns `409 ENTRYPOINT_MANAGED_DERIVED` and rebinding goes through `setSiteDefaultRuntime`.
     */
    post: operations["createSiteEntrypoint"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/entrypoints/{entrypointId}/verify": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Verify a Site entrypoint
     * @description Project administrator or Site owner only; frozen on archive. Supports `manual_attest` or SSRF-safe `http_challenge` against `/.well-known/docfabric-verify`. Managed default rows are born verified and return `409 ENTRYPOINT_MANAGED_DERIVED`.
     */
    post: operations["verifySiteEntrypoint"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/entrypoints/{entrypointId}/set-primary": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Promote an active verified entrypoint to primary
     * @description Project administrator or Site owner only; frozen on archive. Requires an active, verified entrypoint and atomically swaps `isPrimary` within one transaction.
     */
    post: operations["setSitePrimaryEntrypoint"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/entrypoints/{entrypointId}/revoke": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Revoke a Site entrypoint
     * @description Project administrator or Site owner only; frozen on archive. Marks the entrypoint `revoked` in place, stops it from serving and retains the `(host, basePath)` lock until the entrypoint is explicitly released; other Sites cannot claim the address while it is revoked. Since `0.73.0` the same Site may restore it; since `0.74.0` a revoked entry can be released into the terminal `released` state. A released entrypoint rejects revoke with `409 ENTRYPOINT_RELEASED`. Since `0.75.0` a `managed_default` row is a derived projection without a lifecycle and rejects revoke with `409 ENTRYPOINT_MANAGED_DERIVED`.
     */
    post: operations["revokeSiteEntrypoint"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/entrypoints/{entrypointId}/restore": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Restore a revoked Site entrypoint in the same Site
     * @description Project administrator or Site owner only; frozen when the Project or Site is archived. Returns a revoked entrypoint to `active` for the SAME Site only (the 0045 identity trigger still forbids rebinding `siteId`/`host`/`basePath`). `custom_domain` and `external` go back unverified with a fresh `verificationToken` and stay out of runtime resolution until verified again. Restoring an already active row returns `200` idempotently without an extra event; a `released` row is terminal and returns `409 ENTRYPOINT_RELEASED`. Since `0.75.0` a `managed_default` row follows the Site slug instead of a lifecycle and rejects restore with `409 ENTRYPOINT_MANAGED_DERIVED`. The response carries a new strong ETag derived from `metadataVersion`.
     */
    post: operations["restoreSiteEntrypoint"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/entrypoints/{entrypointId}/release": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Release a revoked Site entrypoint and free its address
     * @description Project administrator or Site owner only; frozen when the Project or Site is archived. Terminally releases a `revoked` entrypoint so the `(host, basePath)` slot stops being reserved: the row is kept for audit (the 0045 identity trigger still rejects `DELETE`) but any Site may register the same address again under the normal verification rules. Only `revoked` rows can be released, and `confirmTarget` must equal the stored `host + basePath` exactly. Releasing an already released row returns `200` idempotently with the current strong ETag; an `active` row returns `409 ENTRYPOINT_NOT_REVOKED`; a `managed_default` row is derived from the Site slug and returns `409 ENTRYPOINT_MANAGED_DERIVED`. Releasing clears verification, primary status and the fresh `releasedAt` marks the terminal state. The response carries a new strong ETag derived from `metadataVersion`.
     */
    post: operations["releaseSiteEntrypoint"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/slug": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update a Site Organization-unique readable slug
     * @description Project administrator or Site owner only; requires If-Match strong ETag and is frozen on archive. Since `0.75.0` the slug rename is an in-place platform address migration: `sites.slug` and the single `managed_default` row's `(host, basePath)` are updated in one transaction without revoking, inserting or restoring rows, and the old address stops resolving within the runtime cache TTL. The rename is rejected with `409 ENTRYPOINT_CONFLICT` when another non-released row already holds the derived address (pick another slug or runtime) and with `409 SITE_SLUG_EXISTS` on an Organization slug duplicate; the old slug is released immediately and may be reused by another Site in the same Organization. `syncDefaultEntrypoint` is retired: omit it or pass `true`, `false` returns `422`. Never modifies historical Publications.
     */
    patch: operations["updateSiteSlug"];
    trace?: never;
  };
  "/sites/{siteId}/default-runtime": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    /**
     * Bind or rebind the Site platform address to a SiteRuntime
     * @description Project administrator or Site owner only; requires an exact If-Match strong ETag on the Site and is frozen on archive. The runtime must belong to the Site's Organization, be `active` and `managed_multi_site`. When the Site has no `managed_default` row one is created from the current slug (and becomes primary if the Site has no other primary); otherwise the existing row's `runtimeId` and derived `(host, basePath)` are updated in place, keeping the primary flag. The derived address is globally unique across all non-released rows: a conflict returns `409 ENTRYPOINT_CONFLICT` with no partial change. The renderer picks up the new address via the usual invalidation push without a restart.
     */
    put: operations["setSiteDefaultRuntime"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/internal/runtime/resolve": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Internal read-only runtime routing resolution
     * @description Internal multi-site renderer endpoint authenticated solely via `X-DocFabric-Renderer-Token` matching `DOCFABRIC_RENDERER_SECRET`. Resolves normalized `(host, path)` to active verified entrypoint routing metadata and exact activation head pointers, without disclosing drafts or document content.
     */
    get: operations["resolveRuntimeEntrypoint"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/ai/settings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * Read Organization AI provider settings
     * @description Organization members may read redacted AI status; only Organization administrators may replace settings. Plaintext API keys are never returned in any response; only `hasApiKey` is reported.
     */
    get: operations["getOrganizationAiSettings"];
    /**
     * Replace Organization AI provider settings
     * @description Organization administrator only; requires strong ETag `If-Match`. API keys are write-only and encrypted at rest; omitted `apiKey` preserves an existing secret while `null` clears it. Custom `baseUrl` values are SSRF-validated at runtime before storage or outbound probes.
     */
    put: operations["replaceOrganizationAiSettings"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/ai/test-connection": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Probe an Organization AI provider capability
     * @description Organization administrator only. Executes a minimal, non-persisted SSRF-validated probe against either the supplied candidate config or the resolved saved/environment fallback provider for `chat`, `embedding`, or reserved `vision`.
     */
    post: operations["testOrganizationAiConnection"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/ai/usage": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * Read aggregated Organization AI token and request usage
     * @description Organization administrator only. Aggregates metadata-only `ai_usage_events` (90-day retention, zero prompt/content retention) over the requested UTC date range.
     */
    get: operations["getOrganizationAiUsage"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/ai/settings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read Project AI capability flags
     * @description Project members may read effective Project AI feature flags (`authoringEnabled`, `knowledgeAssistantEnabled`, both default false).
     */
    get: operations["getProjectAiSettings"];
    /**
     * Replace Project AI capability flags
     * @description Project administrator only; requires strong ETag `If-Match` and is frozen when the Project is archived (`409 ARCHIVED`).
     */
    put: operations["replaceProjectAiSettings"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/ai/jobs": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List asynchronous AI jobs for a Project
     * @description Project members may list AI jobs in the Project ordered by `createdAt DESC`, optionally filtered by `status` or `jobType`.
     */
    get: operations["listProjectAiJobs"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/ai/usage": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read aggregated Project AI token and request usage
     * @description Project administrator only. Aggregates metadata-only `ai_usage_events` for this Project (including Site reader Q&A events owned by the Project) over the requested UTC date range.
     */
    get: operations["getProjectAiUsage"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/ai/generate-faq-drafts": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue AI FAQ draft generation from 1..5 source Documents
     * @description Requires Project FAQ `edit` permission (editor, reviewer or administrator), an active Organization AI toggle (`enabled=true`), Project `authoringEnabled=true`, an unarchived Project and a required `Idempotency-Key`. Every `sourceDocumentIds` entry must belong to this Project, be live in the requested Locale, remain readable by the caller and (when `basis=approved_revision`) have an approved revision. Any failure returns one masked `422 AI_SOURCE_SCOPE_INVALID` without titles, counts or existence disclosure. Generation reads only KDoc V1 body text from the selected basis and never annotation threads or comments. Candidates are staged in the job `resultPayload`; nothing is written to FAQs until `commitAiFaqDraftsJob`.
     */
    post: operations["generateProjectFaqDrafts"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/ai/settings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read Site AI search and reader Q&A settings
     * @description Project members with Site read visibility may read Site AI settings (`hybridSearchEnabled`, `readerQaEnabled`, both default false, and `rateLimitRpm`).
     */
    get: operations["getSiteAiSettings"];
    /**
     * Replace Site AI search and reader Q&A settings
     * @description Project administrator or admitted Site owner only; requires strong ETag `If-Match` and is frozen when the owning Project is archived (`409 ARCHIVED`).
     */
    put: operations["replaceSiteAiSettings"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/ai/jobs/{jobId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    /**
     * Read an asynchronous AI job status and staged result
     * @description Requires access to the owning Project (or Organization administration for organization-scoped jobs). Returns masked 404 otherwise.
     */
    get: operations["getAiJob"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/ai/jobs/{jobId}/cancel": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Cancel a queued or running AI job
     * @description Requests cancellation of a `queued` or `running` AI job. Terminal jobs (`succeeded`, `failed`, `cancelled`) return `409 AI_JOB_NOT_CANCELLABLE`. Frozen on Project archive (`409 ARCHIVED`).
     */
    post: operations["cancelAiJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/ai/authoring/stream": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Stream inline AI authoring, rewriting, or selection translation as SSE
     * @description Requires Editor or higher permission on the target Document or FAQ, an active Organization AI toggle (`enabled=true`), Project `authoringEnabled=true`, and an unarchived Project/Space/locale (`403` or `409` otherwise). Streams controlled `text/event-stream` frames (`delta`, `citations`, `done`, `error`) and validates converted output into safe KDoc V1 blocks (`kdocPreview`) without persisting prompt or generated body text in `ai_usage_events`.
     */
    post: operations["streamProjectAiAuthoring"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/ai/ask": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Stream grounded Project knowledge Q&A answer as SSE (P9-T008)
     * @description Requires live Project membership, active Organization AI toggle (`enabled=true`), and Project `knowledgeAssistantEnabled=true` (`403 AI_FEATURE_DISABLED` otherwise). Performs query contextualization over bounded conversation history and retrieves Top-K chunks strictly trimmed by real-time Space and Document permissions (FAQs and API definitions remain visible to Project members). Streams `text/event-stream` frames (`delta`, `citations`, `done`, `error`); emits `finishReason: "grounded_refusal"` with zero citations when supporting evidence is absent or below relevance threshold. Never persists prompt or answer body text in `ai_usage_events`.
     */
    post: operations["askProjectAi"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/public/sites/{siteId}/ai/ask": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Stream grounded Site reader Q&A answer as SSE (P9-T008)
     * @description Reader-facing Grounded RAG SSE endpoint pinned to the exact active Publication resolved from the database on every request (`LoadServingPublication`). Unknown, deactivated, or unactivated Sites return the anonymous 404 body without existence disclosure. Restricted-mode Publications (`manifest.site.access.mode=restricted`) require a valid bearer token or `docfabric_session` cookie and effective Project membership (`401` or generic `403` with zero disclosure). Requires active Organization AI toggle (`enabled=true`) and Site `readerQaEnabled=true` (`403 AI_FEATURE_DISABLED` otherwise). Enforces sliding-window rate limiting configured by `rateLimitRpm` (`429` with `Retry-After`). Streams `text/event-stream` frames (`delta`, `citations`, `done`, `error`) using only the physically isolated reader index for the current active Publication.
     */
    post: operations["askPublicSiteAi"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/ai/translate-variant": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue asynchronous structured translation for a Document Locale variant
     * @description Requires Editor or higher permission on the Document, active AI authoring toggles, unarchived Project/Space/variant, and an `Idempotency-Key`. Asynchronous Worker execution is delivered in P9-T004.
     */
    post: operations["translateDocumentVariant"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/ai/translate-variant/stream": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Stream structured Document Locale variant translation as SSE
     * @description Requires Editor or higher permission on the Document, active AI authoring toggles, and unarchived Project/Space/source/target variants. Streams controlled `text/event-stream` frames (`delta`, `done`, `error`) while preserving KDoc structure, block IDs, code blocks, and entity references. Does not persist prompt or body text in `ai_usage_events`.
     */
    post: operations["streamTranslateDocumentVariant"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/ai/jobs/{jobId}/apply": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Apply a succeeded staged AI job result into the target draft under If-Match
     * @description Requires Editor or higher permission on the target entity, unarchived Project/Space/variant, and a matching target WorkingCopy strong `If-Match` validator. Writes only to the mutable draft without creating a Revision or publishing. Execution completes in P9-T004.
     */
    post: operations["applyAiJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/ai/jobs/{jobId}/commit-faq-drafts": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Commit reviewed FAQ drafts from a succeeded AI generation job
     * @description Requires the owning Project's FAQ `edit` permission, an unarchived Project, a succeeded `generate_faq_drafts` job with `appliedAt: null` and a required `Idempotency-Key`. Revalidates FAQ categories and the source Document scope; any invalid scope is one masked `422 AI_SOURCE_SCOPE_INVALID`. When `linkSourceDocuments` is true (the default), each answer KDoc receives a controlled reference paragraph carrying a validated `documentLink` mark. The transaction creates only FAQ drafts (identity, draft locale variant and WorkingCopy) and sets `appliedAt`; it never creates a Revision, submits review, approves or publishes. A repeat commit returns `409 AI_JOB_ALREADY_APPLIED`.
     */
    post: operations["commitAiFaqDraftsJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/ai/jobs/{jobId}/commit-api-guide": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Create a new Document draft from a succeeded AI API guide job
     * @description Requires the owning Project and target Space `edit` permission, an unarchived Project and target Space, a succeeded `generate_api_guide` job with `appliedAt: null`, a required `Idempotency-Key`, and a `title`. The optional `body` is rechecked against the exact revision's `apiRef` whitelist; an illegal or fabricated reference is rejected as `422 AI_SOURCE_SCOPE_INVALID` rather than persisted. The transaction creates a new Document, draft Locale variant, WorkingCopy and Space tree node, sets `appliedAt` and never overwrites an existing draft, creates a Revision, submits review, approves or publishes. A repeat commit returns `409 AI_JOB_ALREADY_APPLIED`.
     */
    post: operations["commitAiApiGuideJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/export": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Export one Document as Markdown or Word bytes synchronously
     * @description Synchronous single-Document export (ADR-061 D2/D3). A read: it creates no Revision, Publication or transfer job, emits no core change event and writes no row. Requires live read permission on the Document; archived Projects and Spaces stay exportable for archival retention (ADR-061 D6). `format=markdown` answers `text/markdown` when the KDoc body references no Asset and `application/zip` (`<name>.md` plus `assets/…`) when it does; `format=docx` always answers the OOXML Word media type. `source=working_copy` exports the current draft, `approved` exports the approved Revision (`404` when the Locale has none) and `revision` exports that exact immutable Revision. `revision` must be null for the first two sources and a number for the third. Locales are never merged: a missing variant is `404`. `X-DocFabric-Export-Warnings` always carries the JSON array of degradation codes (`[]` when lossless) so a lossy export is recognizable without downloading it. An empty body is `422 EXPORT_EMPTY_SCOPE` rather than an empty file.
     */
    post: operations["exportDocument"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/export-jobs": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue asynchronous Typst PDF export for one Document
     * @description Queues one `export_document_pdf` transfer job (`202`) for the `docfabric-worker` Typst pipeline. Requires Editor or higher permission on the Document. `source=revision` pins that exact Revision; the Worker resolves the KDoc under the caller's captured read scope and never widens it afterwards. The job's `expiresAt` is its artifact retention deadline (24 hours by default, ADR-061 D2). Archived Projects/Spaces remain exportable (ADR-061 D6). Without the offline Typst toolchain the request is refused with `503 EXPORT_RENDERER_UNAVAILABLE` instead of queueing work that can never run.
     */
    post: operations["createDocumentExportJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/export-jobs": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue asynchronous whole-Space or subtree export
     * @description Queues one `export_space_pdf`, `export_space_docx`, `export_space_docx_zip`, `export_space_markdown_zip` or `export_space_epub` job (`202`) covering the whole Space or the subtree rooted at `rootNodeId`. Requires Editor or higher permission on the Space; a `Viewer`/`Reviewer` bulk download is `403` (ADR-061 D6). The produced tree is trimmed by the caller's live Document permissions: documents the caller cannot read are silently excluded and never appear in the artifact, in the counted totals or in `warnings[].documentIds` (ADR-061 D3). `contentMode=approved` collects only Documents with an approved Revision in the requested single Locale and reports `missing_locale` / `no_approved_revision` instead of silently mixing in drafts; `latest_draft` collects the current draft. Folders left without a visible Document are pruned. A scope with no exportable Document is `422 EXPORT_EMPTY_SCOPE`; the Worker fails the job with the same code when trimming empties a scope that looked non-empty at admission. Never builds an empty book or archive. `pdfOptions` is only meaningful for `format=pdf` and must be null for `docx`, `docx_zip`, `markdown_zip` and `epub`; `epubOptions` is only meaningful for `format=epub` and must be null or omitted for other formats.
     */
    post: operations["createSpaceExportJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/transfer-jobs": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List Project export and import transfer jobs
     * @description Project members with read access page their Project's transfer jobs newest first (`createdAt DESC`, the project task drawer order), optionally filtered by `direction`, `status` or `jobType`. A caller without Project access sees `403`; the list never mixes Projects and never exposes artifact bytes, the storage key or another initiator's warnings.
     */
    get: operations["listProjectTransferJobs"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/transfer-jobs/{jobId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    /**
     * Read one transfer job with progress, warnings and artifact
     * @description Requires read access to the owning Project; an invisible job is masked `404`. Returns live progress counters, the structured warning list and the artifact metadata (media type, filename, size, digest, retention deadline) but never the storage key or bytes. A job whose retention elapsed reports `status=expired` here and `410 TRANSFER_ARTIFACT_EXPIRED` on download.
     */
    get: operations["getTransferJob"];
    put?: never;
    post?: never;
    /**
     * Delete one terminal transfer record and its stored artifact
     * @description Removes one terminal transfer record (`succeeded`, `failed`, `cancelled` or `expired`) from the Project's task drawer, reclaiming its stored artifact (or an import's staged upload) before the 24-hour retention sweep would. Only the job initiator or a Project administrator holding live Project access may delete; every other member sees the same masked `404` as a stranger, and a caller outside the Project after a membership removal is likewise masked `404`. A job that has not reached a terminal state (`pending_confirm`, `queued`, `running`) is `409 TRANSFER_JOB_NOT_DELETABLE` — cancel it first and wait for the terminal write, so a record can never vanish under the Worker's progress updates. Deletion is allowed on archived Projects and Spaces: it is record hygiene over an already-finished job, the same cleanup the retention sweep performs, and never touches Space content. The `transfer.job.v1` dispatch history in the outbox and the Worker's own logs are not rewritten; only the drawer record and its bytes are removed. The stored object is reclaimed first; a failing object deletion keeps the record (and its retention sweep entry) so the sweep retries, and answers `503 STORAGE_UNAVAILABLE`. The success answer is `204` with no body.
     */
    delete: operations["deleteTransferJob"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/transfer-jobs/{jobId}/cancel": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Cancel a not-yet-terminal transfer job
     * @description The initiator or a Project administrator may cancel a `pending_confirm`, `queued` or `running` job; the response is the job with `status=cancelled`. Terminal states (`succeeded`, `failed`, `cancelled`, `expired`) return `409 TRANSFER_JOB_NOT_CANCELLABLE`, and an archived Project/Space freezes queue mutations with `409 ARCHIVED` while still allowing the already-produced artifact to be downloaded. Cancelling never deletes a stored artifact; retention cleanup owns object deletion.
     */
    post: operations["cancelTransferJob"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/transfer-jobs/{jobId}/artifact": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    /**
     * Stream a retained export artifact under Core authorization
     * @description Streams the retained artifact of a succeeded export job. Only the job initiator or a Project administrator may download it, and only while holding live access to the Project; otherwise the job is masked `404` or refused `403`. No signed URL, public link or capability token is ever issued (ADR-061 D2) and `Cache-Control` is always `no-store`. A job that produced no bytes yet is `409 TRANSFER_ARTIFACT_UNAVAILABLE`; after `expiresAt` the object is gone and the download is `410 TRANSFER_ARTIFACT_EXPIRED`. The response media type is the artifact's own and `Content-Disposition` names the file.
     */
    get: operations["getTransferJobArtifact"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/mermaid-cache/missing": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Resolve uncached Mermaid diagrams within an export or hash scope
     * @description Finds Mermaid blocks inside a caller-readable Document or Space export scope (or probes an explicit list of `codeSha256` hashes) that do not yet have a rendered PNG in `mermaid_render_cache`. Unreadable Documents are silently excluded with zero leakage, matching export scope trimming.
     */
    post: operations["findMissingMermaidRenders"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/mermaid-cache": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    /**
     * Store browser-rendered light-theme PNG diagrams for Mermaid exports
     * @description Persists deduplicated, Project-scoped PNG renders produced by the browser Mermaid renderer (using a fixed light print palette) so PDF (Typst) and Word (`.docx`) exports embed crisp graphics instead of degrading to source cards. Requires Editor or higher Project write permission; an archived Project returns `409 ARCHIVED`.
     */
    put: operations["putMermaidRenderCache"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/import/preview": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Preflight one Markdown/Word file or one Markdown archive for import
     * @description Step 1 of the two-step import (ADR-061 D5). Requires Editor or higher permission on the Space: a Viewer or Reviewer is `403` and an archived Project/Space is `409 ARCHIVED`. The request is one `multipart/form-data` body with the upload part `file` and its original `fileName`; `.md` (`text/markdown`/`text/plain`), `.docx` (OOXML) and `.zip` (Markdown archive) are the only accepted formats, and anything else is `422 IMPORT_UNSUPPORTED_FORMAT`. A single `.md`/`.docx` is parsed synchronously into KDoc V1 and answered with `mode=single`: the suggested title, the exact body that a commit would write, the referenced image list and the structured degradation `warnings[]`. Nothing is written. A `.zip` is enumerated and answered with `mode=archive`: the complete prospective tree (folder/document kinds, directory-class document folding, per-node depth/size) plus the same-archive relative link statistics and warnings. A structural problem that still leaves an enumerable archive (path traversal, absolute path, expansion ratio, entry/file/document ceiling, tree depth above 10) answers `200` with `state=blocked` and `blockingErrors[]`: `previewJobId` and `expiresAt` are then null, so the archive can never be committed. A ready archive is staged under `transfer/imports/...` for one hour and answered with a `previewJobId` plus its `expiresAt`; the staged row is a `pending_confirm` `import_markdown_zip` transfer job that the initiator may inspect or cancel through the transfer job operations. This step creates no Document, Folder, Asset, Revision or Publication. `Idempotency-Key` replays the identical preview (including the same `previewJobId`) for that hour.
     */
    post: operations["previewSpaceImport"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/spaces/{spaceId}/import/commit": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Create one imported Document or enqueue a staged archive import
     * @description Step 2 of the two-step import. `source=single_file` re-sends the exact previewed `.md`/`.docx` bytes with the preview's `sourceSha256`, the accepted `title`, an optional `slug` and the target `parentNodeId`/`position`, and answers `201` with the created draft Document: one transaction creates the Document identity, its single Locale variant, the draft WorkingCopy, the Space tree node and the Project Assets for the linked images. `source=archive_preview` names a ready `previewJobId` (and sends no file part) and answers `202` with that `pending_confirm` job advanced to `queued`, so the `docfabric-worker` creates the tree parent-before-child, uploads or deduplicates the images and rewrites the same-archive `documentLink` marks; progress, warnings and the final `ImportJobResult` are read through the transfer job operations. Neither shape creates a Revision, submits for review, approves or publishes. Requires Editor or higher permission; an archived Project/Space is `409 ARCHIVED`, and an expired, unknown or foreign staged preview is `410 IMPORT_PREVIEW_EXPIRED`. `importExternalImages` (default `true`) applies to this import only.
     */
    post: operations["commitSpaceImport"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/import/preview": {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Preflight a Markdown/Word overwrite of one Locale draft
     * @description Step 1 of the in-document overwrite (ADR-061 D5). Requires Editor or higher permission on the Document and an unarchived Project/Space/variant: archived is `409 ARCHIVED`, an invisible Document is the same `404`, and a missing or archived Locale variant is also `404` (variants are never merged). The upload is one `multipart/form-data` body with `file` and its original `fileName`; `.md` and `.docx` are the only accepted formats (`422 IMPORT_UNSUPPORTED_FORMAT`; an archive upload is refused here with the same code). The answer carries the body that an apply would write, the referenced image list, the structured degradation `warnings[]`, the `sourceSha256` of the exact uploaded bytes and the current draft `workingCopyVersion` so the client can render the diff and then send that version as the strong `If-Match`. Nothing is written: no draft, Revision, review or Publication. `Idempotency-Key` replays the same assessment.
     */
    post: operations["previewDocumentImport"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/import/apply": {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Overwrite one Locale draft with an imported body under If-Match
     * @description Step 2 of the in-document overwrite. Re-sends the exact previewed `.md` or `.docx` bytes with the preview's `sourceSha256` and the draft `workingCopyVersion` as the strong `If-Match`: missing is `428 PRECONDITION_REQUIRED`, malformed (weak tag, list or wildcard) is `400 MALFORMED_REQUEST`, and a stale value is `412 DOCUMENT_CONFLICT` with the current WorkingCopy conflict context that the existing conflict dialog already consumes. A `sourceSha256` that does not describe the uploaded bytes is `422` at `/sourceSha256`, so an apply can only write the bytes its preview was built from. Only `body` is replaced; `title`, `audience` and `approvedRevision` stay as they are, and no Revision, review submit, approval or Publication is created. Images are uploaded or reused by SHA-256 in the owning Project before the transaction (a failed image never leaves a partial draft). Requires Editor or higher permission; archived Project/Space is `409 ARCHIVED`.
     */
    post: operations["applyDocumentImport"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/annotation-threads": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * List annotation threads for one Document locale variant
     * @description Returns active (non-deleted) annotation threads and their chronological comments for `(documentId, locale)`. Readable by any caller with live `read` permission on the Document, including archived Spaces/Projects; absent, trashed or unreadable Documents mask to `404`.
     */
    get: operations["listDocumentAnnotationThreads"];
    put?: never;
    /**
     * Create one inline or block annotation thread with its root comment
     * @description Creates an external annotation thread and its undeletable root comment for `(documentId, locale)` without modifying KDoc V1, WorkingCopy ETags or Revisions. Any caller with live `read` permission on the Document may create threads; archived Projects/Spaces return `409 ARCHIVED`, and `mentionedUserIds` must belong to active Organization members with live `read` permission on the Document (`422 ANNOTATION_MENTION_FORBIDDEN`).
     */
    post: operations["createDocumentAnnotationThread"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/annotation-threads/{threadId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    /**
     * Get one annotation thread and its comments
     * @description Returns a single non-deleted annotation thread and its strong ETag for any caller with live `read` permission on the owning Document.
     */
    get: operations["getDocumentAnnotationThread"];
    put?: never;
    post?: never;
    /**
     * Soft-delete one annotation thread
     * @description Soft-deletes the entire annotation thread (the required path to remove a thread and its root comment). Allowed only for the thread creator or a caller with live `edit` permission on the Document; `viewer` callers on foreign threads receive `403`. Archived Projects/Spaces return `409 ARCHIVED`.
     */
    delete: operations["deleteDocumentAnnotationThread"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/annotation-threads/{threadId}/comments": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Append a reply comment to an annotation thread
     * @description Appends a reply (`isRoot=false`) to an active annotation thread. Allowed for any caller with live `read` permission on the Document; archived Projects/Spaces return `409 ARCHIVED`.
     */
    post: operations["createDocumentAnnotationComment"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
        /** @description Document annotation comment identity (`ac_...`) */
        commentId: components["parameters"]["AnnotationCommentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /**
     * Soft-delete one non-root reply comment
     * @description Soft-deletes a reply comment (`isRoot=false`). Allowed only for the comment author or a Project administrator. Root comments cannot be deleted independently and return `409 ANNOTATION_ROOT_COMMENT_UNDELETABLE`. Archived Projects/Spaces return `409 ARCHIVED`.
     */
    delete: operations["deleteDocumentAnnotationComment"];
    options?: never;
    head?: never;
    /**
     * Edit an annotation comment body and mentions under strong If-Match
     * @description Updates the comment body and replaces its `@mentions` under strong `If-Match` concurrency protection. Allowed only for the comment author or a Project administrator. Archived Projects/Spaces return `409 ARCHIVED`.
     */
    patch: operations["updateDocumentAnnotationComment"];
    trace?: never;
  };
  "/documents/{documentId}/annotation-threads/{threadId}/resolve": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Resolve an annotation thread (idempotent)
     * @description Marks an annotation thread as `resolved` (idempotent if already resolved). Allowed only for the thread creator or a caller with live `edit` permission on the Document. Archived Projects/Spaces return `409 ARCHIVED`.
     */
    post: operations["resolveDocumentAnnotationThread"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/annotation-threads/{threadId}/reopen": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Reopen a resolved annotation thread (idempotent)
     * @description Reopens a `resolved` annotation thread back to `open` (idempotent if already open). Allowed only for the thread creator or a caller with live `edit` permission on the Document. Archived Projects/Spaces return `409 ARCHIVED`.
     */
    post: operations["reopenDocumentAnnotationThread"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/annotation-mention-candidates": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    /**
     * List active Organization members with live read access to mention
     * @description Returns active Organization members who currently hold live `read` permission on the target Document, optionally filtered by `q` (displayName/username). Never discloses non-readers or members outside the Document's permission boundary.
     */
    get: operations["listDocumentAnnotationMentionCandidates"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/annotations/inbox": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List Project annotation inbox items filtered by live Document access
     * @description Lists annotation inbox entries for the caller within `projectId`, enforcing live Document `read` permissions and excluding trashed Documents/variants/threads so revoked members never see hidden titles, excerpts or unread counts.
     */
    get: operations["listProjectAnnotationInbox"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/annotations/inbox/mark-read": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Mark personal annotation mentions in the Project inbox as read
     * @description Marks either specific `threadIds` or all personal `@mentions` in `projectId` as read for the authenticated caller and returns the updated live `unreadMentionCount`. Allowed even when the Project is archived so members can clear personal unread badges.
     */
    post: operations["markProjectAnnotationInboxRead"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/drawings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Create a Project drawing identity and its immutable version 1
     * @description Persists a new Project-scoped drawing identity (`drw_...`) with its append-only version 1 (`ViewSchema` JSON <= 4 MiB, sanitized SVG <= 4 MiB, optional PNG <= 8 MiB). Requires `Idempotency-Key` with 24-hour exact replay. Requires `editor`, `reviewer` or `administrator` Project role; non-members are masked `404`, `viewer` is `403`, and an archived Project returns `409 ARCHIVED`.
     */
    post: operations["createProjectDrawing"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/drawings/{drawingId}/revisions": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Append an immutable drawing revision (`currentVersion + 1`)
     * @description Appends the next immutable revision to an existing Project drawing (`currentVersion + 1`), optionally updating the drawing title. Requires `Idempotency-Key` with 24-hour exact replay, Project write role (`editor+`/`reviewer`), and an active Project (`409 ARCHIVED` when archived).
     */
    post: operations["createDrawingRevision"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/drawings/{drawingId}/revisions/{version}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
        /** @description Exact immutable drawing revision number (>= 1) */
        version: components["parameters"]["DrawingVersion"];
      };
      cookie?: never;
    };
    /**
     * Read immutable metadata of one drawing revision
     * @description Returns immutable metadata for an exact `(drawingId, version)` in `projectId`. Accessible to any active Project member (including `viewer`) and readable when the Project is archived; non-members or cross-Project IDs receive the masked `404 NOT_FOUND`.
     */
    get: operations["getDrawingRevision"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
        /** @description Exact immutable drawing revision number (>= 1) */
        version: components["parameters"]["DrawingVersion"];
      };
      cookie?: never;
    };
    /**
     * Stream the sanitized immutable SVG for one drawing revision
     * @description Streams the sanitized SVG bytes for `(drawingId, version)` under Project read authorization with strict `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, and immutable private caching.
     */
    get: operations["getDrawingRevisionSvg"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/schema": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
        /** @description Exact immutable drawing revision number (>= 1) */
        version: components["parameters"]["DrawingVersion"];
      };
      cookie?: never;
    };
    /**
     * Read the immutable ViewSchema JSON for one drawing revision
     * @description Returns the persisted `ViewSchema` JSON envelope for `(drawingId, version)` under Project read authorization so the editor workbench can reopen and edit historical drawings.
     */
    get: operations["getDrawingRevisionSchema"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/distribution-settings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read Site SEO and AI-Ready distribution settings
     * @description Project members with Site read visibility may read Site SEO and AI-Ready distribution settings (`robotsDisallowAll`, `robotsExtraRules`, `llmsTxtEnabled`, `llmsFullTxtEnabled`, `llmsFullMaxBytes`, `markdownEndpointsEnabled`, `mcpEnabled`). When no row has been persisted yet, Core returns authoritative defaults (`updatedAt: null`) with a deterministic strong ETag.
     */
    get: operations["getSiteDistributionSettings"];
    /**
     * Replace Site SEO and AI-Ready distribution settings
     * @description Project administrator or admitted Site owner only; requires strong ETag `If-Match` and is frozen when the owning Project is archived (`409 ARCHIVED`). Validates `robotsExtraRules` allowlist (forbids `Sitemap:`) and `llmsFullMaxBytes` bounds, and invalidates active multi-site renderers on commit.
     */
    put: operations["replaceSiteDistributionSettings"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/redirects": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * List real-time path redirect rules for a Site
     * @description Project members with Site read visibility may list Site redirect rules with optional substring filtering on `sourcePath`/`targetPath`, cursor pagination, and total count.
     */
    get: operations["listSiteRedirects"];
    put?: never;
    /**
     * Create a real-time path redirect rule for a Site
     * @description Project administrator or admitted Site owner only; requires `Idempotency-Key` (24h replay). Enforces the per-Site 500-rule limit (`422 SITE_REDIRECT_LIMIT_EXCEEDED`), reserved route protection, duplicate `sourcePath` rejection (`409 SITE_REDIRECT_CONFLICT`), and DFS cycle detection (`422 SITE_REDIRECT_CYCLE`), and is frozen when the owning Project is archived (`409 ARCHIVED`).
     */
    post: operations["createSiteRedirect"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/sites/{siteId}/redirects/{redirectId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        /** @description Site redirect rule identity (`red_...`) */
        redirectId: components["parameters"]["RedirectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /**
     * Delete a Site redirect rule under strong If-Match
     * @description Project administrator or admitted Site owner only; requires strong ETag `If-Match` and is frozen when the owning Project is archived (`409 ARCHIVED`). Hard-deletes the redirect rule and invalidates active multi-site renderers on commit.
     */
    delete: operations["deleteSiteRedirect"];
    options?: never;
    head?: never;
    /**
     * Update a Site redirect rule under strong If-Match
     * @description Project administrator or admitted Site owner only; requires strong ETag `If-Match`. Re-validates path normalization, reserved routes, duplicate `sourcePath` (`409 SITE_REDIRECT_CONFLICT`), and DFS cycle detection (`422 SITE_REDIRECT_CYCLE`), and is frozen when the owning Project is archived (`409 ARCHIVED`).
     */
    patch: operations["updateSiteRedirect"];
    trace?: never;
  };
  "/organizations/{organizationId}/webhook-subscriptions": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List Organization-scoped webhook subscriptions
     * @description Requires Organization administrator; every other member receives `403` without learning whether a subscription exists. Lists the subscriptions whose `projectId` is null, i.e. the ones that observe all Projects of this Organization. Returns metadata only: the signing secret is never returned after creation or rotation and every read exposes `secretPrefix` together with `hasSecret`. Cursor pagination by subscription id.
     */
    get: operations["listOrganizationWebhookSubscriptions"];
    put?: never;
    /**
     * Create an Organization-scoped webhook subscription
     * @description Requires Organization administrator and an `Idempotency-Key` (24h). `name` and `channel` are required; every non-`smtp` channel requires `targetUrl` and `smtp` requires `recipients` instead. `targetUrl` passes write-time SSRF validation, so a blocked host is `422`. A supplied `secret` is stored as ciphertext for channel signing only (required for `webhook`, optional for the IM channels, rejected for `slack`/`smtp`) and is returned exactly once in this response. Organizations have no archived state. A reused `Idempotency-Key` is `409 IDEMPOTENCY_KEY_REUSED` and a still-running replay is `409 IDEMPOTENCY_IN_PROGRESS`; an identical replay answers `201` with the same subscription and its signing secret.
     */
    post: operations["createOrganizationWebhookSubscription"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    /**
     * Read one Organization-scoped webhook subscription
     * @description Requires Organization administrator; a subscription of another Organization is indistinguishable from an absent one (`404`). The response carries the current `metadataVersion` as a strong `ETag` and masks the secret as `secretPrefix` plus `hasSecret`.
     */
    get: operations["getOrganizationWebhookSubscription"];
    put?: never;
    post?: never;
    /**
     * Delete an Organization-scoped webhook subscription
     * @description Requires Organization administrator. Hard-deletes the subscription and its delivery records; queued deliveries of this subscription are dropped and nothing is delivered afterwards. A subscription of another Organization is `404`.
     */
    delete: operations["deleteOrganizationWebhookSubscription"];
    options?: never;
    head?: never;
    /**
     * Update an Organization-scoped webhook subscription
     * @description Requires Organization administrator and the exact strong `If-Match` `metadataVersion` read before the edit; a missing precondition is `428` and a stale one is `412 RESOURCE_CONFLICT`, so a concurrent edit is never silently overwritten. The channel and the signing secret are immutable after creation; changing a channel requires a new subscription, and `targetUrl` / `recipients` are replaced under their creation rules. Organizations have no archived state.
     */
    patch: operations["updateOrganizationWebhookSubscription"];
    trace?: never;
  };
  "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Rotate the signing secret of an Organization subscription
     * @description Requires Organization administrator. Replaces the stored signing secret with a freshly generated one and returns the plaintext exactly once in this response; afterwards only `secretPrefix` and `hasSecret` are readable. Channels without a signing secret (`slack`, `smtp`) are `422`.
     */
    post: operations["rotateOrganizationWebhookSecret"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue one synthetic test delivery for an Organization subscription
     * @description Requires Organization administrator. Validates the stored channel configuration, SSRF policy and (for `smtp`) the enabled Organization SMTP settings, then enqueues exactly one synthetic delivery (`isTest: true`, event kind `subscription.test`, single attempt, never retried, never counted as a production notification) and answers `202` with its identity. The outcome is read through the delivery list, never through this response. A channel that cannot deliver (for example `smtp` without enabled SMTP settings) is `422`.
     */
    post: operations["testOrganizationWebhookSubscription"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/webhook-deliveries": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * List Organization webhook delivery records
     * @description Requires Organization administrator. Returns the delivery records of this Organization's subscriptions newest first, including synthetic test deliveries; members without the administration role receive `403`. Records never contain the payload, the signing secret or a digest of a body, only state, attempt counters, response status, duration and a redacted error summary. Cursor pagination by `createdAt DESC, deliveryId`.
     */
    get: operations["listOrganizationWebhookDeliveries"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/organizations/{organizationId}/notification-smtp-settings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    /**
     * Read the Organization notification SMTP settings
     * @description Requires Organization administrator; the settings are never readable by another member and never contain the stored password, only `hasPassword`. When no row was written yet the endpoint answers the authoritative defaults (`host` and `fromAddress` empty, `port` 587, `security` `starttls`, `enabled` false, no credentials) so a console can render the form before the first save.
     */
    get: operations["getOrganizationNotificationSmtpSettings"];
    /**
     * Replace the Organization notification SMTP settings
     * @description Requires Organization administrator and writes the single settings row, creating it on first save. `host`, `port`, `fromAddress`, `security` and `enabled` state the complete desired configuration; `username` and `password` are an all-or-nothing credential pair (`password` is write-only: omitted keeps the stored one, null clears it) and the response masks it as `hasPassword`. Disabling the row makes `smtp` subscriptions undeliverable until it is enabled again; existing subscriptions are never deleted.
     */
    put: operations["updateOrganizationNotificationSmtpSettings"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/webhook-subscriptions": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List Project-scoped webhook subscriptions
     * @description Requires Project administrator or Organization administrator; every other member, including a Project `Viewer` or `Editor`, receives `403` without learning whether a subscription exists. Lists the subscriptions bound to this Project, and therefore only this Project's events. Metadata only: the signing secret is never returned after creation or rotation and every read exposes `secretPrefix` with `hasSecret`. Cursor pagination by subscription id.
     */
    get: operations["listProjectWebhookSubscriptions"];
    put?: never;
    /**
     * Create a Project-scoped webhook subscription
     * @description Requires Project administrator or Organization administrator and an `Idempotency-Key` (24h). `name` and `channel` are required; every non-`smtp` channel requires `targetUrl` and `smtp` uses this Organization's SMTP settings plus `recipients`. `targetUrl` passes write-time SSRF validation, so a blocked host is `422`. A supplied `secret` is stored as ciphertext for channel signing only (required for `webhook`, optional for the IM channels, rejected for `slack`/`smtp`) and is returned exactly once in this response. An archived Project is `409 ARCHIVED`; a reused `Idempotency-Key` is `409 IDEMPOTENCY_KEY_REUSED` and a still-running replay is `409 IDEMPOTENCY_IN_PROGRESS`; an identical replay answers `201` with the same subscription and its signing secret.
     */
    post: operations["createProjectWebhookSubscription"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/webhook-subscriptions/{subscriptionId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    /**
     * Read one Project-scoped webhook subscription
     * @description Requires Project administrator or Organization administrator; a subscription of another Project is indistinguishable from an absent one (`404`). The response carries the current `metadataVersion` as a strong `ETag` and masks the secret as `secretPrefix` plus `hasSecret`.
     */
    get: operations["getProjectWebhookSubscription"];
    put?: never;
    post?: never;
    /**
     * Delete a Project-scoped webhook subscription
     * @description Requires Project administrator or Organization administrator. Hard-deletes the subscription and its delivery records; queued deliveries of this subscription are dropped and nothing is delivered afterwards. An archived Project freezes the deletion (`409 ARCHIVED`). A subscription of another Project is `404`.
     */
    delete: operations["deleteProjectWebhookSubscription"];
    options?: never;
    head?: never;
    /**
     * Update a Project-scoped webhook subscription
     * @description Requires Project administrator or Organization administrator and the exact strong `If-Match` `metadataVersion` read before the edit; a missing precondition is `428` and a stale one is `412 RESOURCE_CONFLICT`, so a concurrent edit is never silently overwritten. The channel and the signing secret are immutable after creation; changing a channel requires a new subscription, and `targetUrl` / `recipients` are replaced under their creation rules. An archived Project is `409 ARCHIVED`.
     */
    patch: operations["updateProjectWebhookSubscription"];
    trace?: never;
  };
  "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Rotate the signing secret of a Project subscription
     * @description Requires Project administrator or Organization administrator. Replaces the stored signing secret with a freshly generated one and returns the plaintext exactly once in this response; afterwards only `secretPrefix` and `hasSecret` are readable. Channels without a signing secret (`slack`, `smtp`) are `422`. An archived Project is `409 ARCHIVED`.
     */
    post: operations["rotateProjectWebhookSecret"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Enqueue one synthetic test delivery for a Project subscription
     * @description Requires Project administrator or Organization administrator. Validates the stored channel configuration, SSRF policy and (for `smtp`) the enabled Organization SMTP settings, then enqueues exactly one synthetic delivery (`isTest: true`, event kind `subscription.test`, single attempt, never retried, never counted as a production notification) and answers `202` with its identity. The outcome is read through the delivery list, never through this response. An archived Project is `409 ARCHIVED`; a channel that cannot deliver (for example `smtp` without enabled SMTP settings) is `422`.
     */
    post: operations["testProjectWebhookSubscription"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/webhook-deliveries": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List Project webhook delivery records
     * @description Requires Project administrator or Organization administrator. Returns the delivery records of this Project's subscriptions newest first, including synthetic test deliveries; Organization-scoped subscriptions are never mixed in, and members without the administration role receive `403`. Records never contain the payload, the signing secret or a digest of a body, only state, attempt counters, response status, duration and a redacted error summary. Cursor pagination by `createdAt DESC, deliveryId`.
     */
    get: operations["listProjectWebhookDeliveries"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/cli/downloads": {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the docfabric CLI builds bundled with this deployment
     * @description Requires any authenticated principal (console session or API token, either access scope). One entry per platform binary bundled with this docfabric-server image — the same files this release publishes on GitHub and the admin console offers on the API tokens page. A deployment built without the CLI directory answers `available: false` with an empty list instead of failing. `sha256` hashes the exact bytes `downloadCliBuild` returns, so a caller can verify a download.
     */
    get: operations["listCliDownloads"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/cli/downloads/{fileName}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description One of the names returned by `listCliDownloads`; `.exe` appears only for Windows builds. */
        fileName: components["parameters"]["CliDownloadFileName"];
      };
      cookie?: never;
    };
    /**
     * Download one docfabric CLI build
     * @description Requires any authenticated principal. `fileName` must be one of the names `listCliDownloads` returned; any other value is a masked `404`, so the on-disk layout is never probeable. The response is the exact static binary with an `attachment` `Content-Disposition`. Filenames are stable across releases, so nothing here is cacheable: `Cache-Control` stays `no-store` and re-downloading after an upgrade always yields the new build.
     */
    get: operations["downloadCliBuild"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-template-categories": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List built-in and Project-level document template categories
     * @description Requires live Project read permission. Returns the five read-only built-in category entries followed by custom Project-owned categories ordered by sortOrder and categoryId. templateCount only counts built-in and custom templates readable by the caller.
     */
    get: operations["listDocumentTemplateCategories"];
    put?: never;
    /**
     * Create a custom Project-level document template category
     * @description Requires Project Editor or higher permission and an unarchived Project. Server allocates a `tcat_` identifier. Case-insensitive collisions with existing custom categories or reserved built-in category identifiers or labels return 409 TEMPLATE_CATEGORY_NAME_CONFLICT; archived Project returns 409 ARCHIVED.
     */
    post: operations["createDocumentTemplateCategory"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-template-categories/{categoryId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read one built-in or Project-level document template category
     * @description Requires live Project read permission. Returns category metadata, caller-visible templateCount and a strong ETag suitable for If-None-Match (304) and If-Match on update/delete.
     */
    get: operations["getDocumentTemplateCategory"];
    /**
     * Update a custom Project-level document template category
     * @description Requires Project Editor or higher permission, an unarchived Project and strong If-Match. Built-in category identifiers always return 409 BUILTIN_TEMPLATE_CATEGORY_READ_ONLY; duplicate names return 409 TEMPLATE_CATEGORY_NAME_CONFLICT.
     */
    put: operations["updateDocumentTemplateCategory"];
    post?: never;
    /**
     * Delete a custom Project-level document template category
     * @description Requires Project Editor or higher permission, an unarchived Project and strong If-Match. Built-in category identifiers always return 409 BUILTIN_TEMPLATE_CATEGORY_READ_ONLY. Deleting a custom category resets referencing templates back to the built-in `custom` category in the same transaction without deleting any template.
     */
    delete: operations["deleteDocumentTemplateCategory"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-templates": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * List Project and Space document templates with optional built-ins
     * @description Requires live Project read permission. Space-scoped templates are silently filtered when the caller lacks live read permission on that Space (zero existence leak). Supports `spaceId`, `category`, `scope=all|project|space`, `q` (case-insensitive name/description substring), `includeBuiltins` and stateless Keyset `cursor`/`limit`. Built-in seeds use `source: "builtin"` and `builtin_*` identifiers.
     */
    get: operations["listDocumentTemplates"];
    put?: never;
    /**
     * Create a Project or Space document template
     * @description Requires Editor or higher permission in the target scope (Project for a project template, Space for a space-scoped template), unarchived Project/Space and a valid KDoc V1 body with nested-container constraints. Server allocates a `tpl_` identifier. Case-insensitive duplicate names in the same scope return 409 TEMPLATE_NAME_CONFLICT; archived scope returns 409 ARCHIVED. No document, revision, review or publication is created.
     */
    post: operations["createDocumentTemplate"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-templates/import": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Import a template from a .dfpkg V1 document package
     * @description Requires Editor or higher permission in the target scope and an unarchived Project/Space. Accepts multipart `.dfpkg` V1 with `kind: document`, validates SHA-256 and ZIP-bomb limits through the existing native package parser and creates one DocumentTemplate without changing `formatVersion`. Explicit multipart fields override optional `manifest.templateMeta`; a multi-locale package requires explicit `locale` or returns 422. Missing `snippetRef` follows ADR-078 D6: Editor cannot auto-approve unless `inlineMissingSnippets=true` expands inline; unreachable documentLink degrades to text with warnings[]. Physical assets use out-of-transaction object I/O; template reference triggers protect referenced assets/drawings. Case-insensitive duplicate names return 409 TEMPLATE_NAME_CONFLICT; archived scope returns 409 ARCHIVED; oversized uploads return 413 IMPORT_PAYLOAD_TOO_LARGE.
     */
    post: operations["importDocumentTemplatePackage"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-templates/{templateId}": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Read one Project, Space or built-in document template
     * @description Requires live Project read permission; Space-scoped templates require live read permission on that Space and invisible/unreadable templates share the same masked 404. Returns the full KDoc V1 body and a strong ETag used for If-Match on update/delete. Built-in `builtin_*` identifiers are read-only seeds.
     */
    get: operations["getDocumentTemplate"];
    /**
     * Replace a custom document template under strong If-Match
     * @description Requires Editor or higher permission in the template scope, unarchived Project/Space and a strong If-Match (missing 428, stale 412, malformed 400). Replaces metadata and KDoc V1 body; the custom identity and scope are immutable. Built-in `builtin_*` templates always return 409 BUILTIN_TEMPLATE_READ_ONLY; archived scope returns 409 ARCHIVED; same-scope case-insensitive duplicate name returns 409 TEMPLATE_NAME_CONFLICT.
     */
    put: operations["updateDocumentTemplate"];
    post?: never;
    /**
     * Delete a custom document template under strong If-Match
     * @description Requires the template creator or Project Administrator, unarchived Project/Space and strong If-Match. Physically deletes the custom template without affecting documents already created from it. Built-in `builtin_*` templates always return 409 BUILTIN_TEMPLATE_READ_ONLY; archived scope returns 409 ARCHIVED; stale If-Match returns 412.
     */
    delete: operations["deleteDocumentTemplate"];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-templates/{templateId}/create-document": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Create a draft Document from a template with regenerated block IDs
     * @description Requires Editor or higher permission on the target Space plus live read access to the template; target template and Space must belong to the Project and be unarchived. Requires Idempotency-Key replay stored in document_create_requests with fingerprint prefix `template-create|<templateId>`. Creates a new Document identity, single draft Locale variant, draft WorkingCopy and Space tree node, regenerating every blockId and occurrenceId. Never creates a Revision, submits review, approves or publishes. Invisible templates or Spaces share masked 404; archived Project/Space returns 409 ARCHIVED; invalid parent/locale/body returns 422.
     */
    post: operations["createDocumentFromTemplate"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/document-templates/{templateId}/export": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    /**
     * Export one template as a .dfpkg V1 document package
     * @description Requires live read access to the template; Space-scoped templates require Space read permission and unreadable/absent templates share masked 404. Archived Projects and Spaces stay exportable for archival retention. Writes a standard `kind: document` `.dfpkg` V1 archive with optional `manifest.templateMeta` (`name`, `description`, `category`, `titlePattern`) without bumping `formatVersion`; never creates a Revision, review or Publication.
     */
    get: operations["exportDocumentTemplatePackage"];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/documents/{documentId}/save-as-template": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Save a readable Document WorkingCopy as a new template
     * @description Requires live read permission on the source Document and Editor or higher permission in the target template scope (Project when `spaceId` is null, otherwise the named Space of the source Document Project). Archived Project or Space returns 409 ARCHIVED; same-scope case-insensitive name conflict returns 409 TEMPLATE_NAME_CONFLICT. Strips revision history, editorial state, annotations/comments and RBAC, regenerates all block IDs and occurrenceIds, and degrades unreachable or unreadable documentLink marks to plain text with `warnings[]`. Creates no Document, Revision, review or Publication.
     */
    post: operations["saveDocumentAsTemplate"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/documents/bulk": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Run up to 50 per-document editorial or governance actions in isolated short transactions
     * @description Requires live Project membership and an unarchived Project; per-document authorization (including Space/Document role overrides), archive and per-document state are rechecked inside each independent short transaction ordered by documentId COLLATE "C". Accepts 1..50 unique documentIds and only the closed actions assign_owner, set_governance_dates, set_audience, move_to_node, submit_review and move_to_trash. Batch approve and batch publish are forbidden by schema and always rejected 422. Partial success returns 200 with per-item ok/status/code/detail and failed items are never silently swallowed; invalid action, missing Idempotency-Key for submit_review, >50 ids or malformed body is 400/422. `submit_review` requires Idempotency-Key and derives a fixed-length per-document child key hashed with sha256(requestKey + "\x00" + documentId), persisted as revision_action_requests operation `bulk-submit-review`, so replay of a partial failure does not duplicate revisions or misreport successful items as EDITORIAL_CONFLICT. `move_to_trash` never force-unbinds active Sites (per-item 409 NODE_IN_USE). No action approves or publishes.
     */
    post: operations["bulkOperateDocuments"];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  "/projects/{projectId}/editorial-settings": {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    /**
     * Read Project editorial policy and rejection templates
     * @description Project Viewer or higher may read effective editorial settings. Missing rows return authoritative defaults unresolvedAnnotationPolicy=`warn` and rejectionTemplates=[] with a deterministic strong ETag derived from version `empty`. Archived Projects remain readable.
     */
    get: operations["getProjectEditorialSettings"];
    /**
     * Replace Project unresolved-annotation policy and rejection templates
     * @description Requires Project Administrator, unarchived Project and strong If-Match (missing 428, stale 412, malformed 400). unresolvedAnnotationPolicy is off|warn|block (default warn, preserving ADR-062 non-blocking behavior). rejectionTemplates holds at most 20 entries, each with unique core_id id, trimmed title 1..60 and trimmed body 1..1000. Policy changes take effect on subsequent approve decisions and never invalidate an in-flight Editorial If-Match ETag. Archived Project returns 409 ARCHIVED; identical replacement is a no-op preserving the ETag.
     */
    put: operations["updateProjectEditorialSettings"];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
export type webhooks = Record<string, never>;
export interface components {
  schemas: {
    /**
     * @description Job family. Phase 2 batch P2-E24 defines export only; `import` is reserved by migration 0066 for the stage-2 import pipeline and is never produced by this contract.
     * @enum {string}
     */
    TransferJobDirection: "export" | "import";
    /**
     * @description Exact producer job type, closed and paired with `direction`: an export job is never typed `import_*` and the reverse (DB constraint `document_transfer_jobs_direction_type_check`).
     * @enum {string}
     */
    TransferJobType:
      | "export_document_pdf"
      | "export_space_pdf"
      | "export_space_docx"
      | "export_space_docx_zip"
      | "export_space_markdown_zip"
      | "export_space_epub"
      | "export_space_native"
      | "import_markdown_zip"
      | "import_space_native"
      | "import_new_space_native";
    /**
     * @description `pending_confirm` exists only for the stage-2 two-step import preview; an export job starts `queued`. `expired` means the artifact retention window elapsed and the stored object was reclaimed.
     * @enum {string}
     */
    TransferJobStatus:
      | "pending_confirm"
      | "queued"
      | "running"
      | "succeeded"
      | "failed"
      | "cancelled"
      | "expired";
    /**
     * @description Structured degradation reasons. A warning never silently substitutes a different Locale or a draft for an approved Revision; it records that a node was skipped, degraded, simplified for PDF layout compatibility, or renamed (ADR-061 D3/D4).
     * @enum {string}
     */
    ExportWarningCode:
      | "missing_locale"
      | "no_approved_revision"
      | "snippet_unavailable"
      | "document_ref_unavailable"
      | "image_unavailable"
      | "table_merged_cells_flattened"
      | "math_degraded"
      | "mermaid_degraded"
      | "link_target_outside_scope"
      | "attachment_metadata_only"
      | "filename_normalized"
      | "render_block_degraded"
      | "render_document_degraded";
    ExportWarning: {
      code: components["schemas"]["ExportWarningCode"];
      message: string;
      /** @description Documents affected by this warning. Always empty for permission-trimmed Documents: an unreadable Document never appears here or in any count (ADR-061 D3). */
      documentIds: components["schemas"]["Id"][];
    };
    ExportWarningList: components["schemas"]["ExportWarning"][];
    /**
     * @description Paper size preset (`A4` or `Letter`) for Typst PDF export.
     * @enum {string}
     */
    PdfPaperSize: "A4" | "Letter";
    /**
     * @description Built-in Typst PDF template preset (ADR-061 D4). Defaults to `technical_handbook` when omitted.
     * @enum {string}
     */
    PdfTemplate: "technical_handbook" | "executive_report" | "compact_print";
    /**
     * @description How the cover hero image is resolved during Space export. `inherit` uses the Space's configured `coverImageAssetId` (or renders a text-only cover when the Space has none); `custom` uses the explicit `coverImageAssetId` supplied on this export; `none` suppresses the cover image even when the Space has one.
     * @enum {string}
     */
    CoverImageMode: "inherit" | "custom" | "none";
    /** @description Presentation-only options for the built-in Typst PDF templates (ADR-061 D4). Defaults are applied by the Worker; the contract rejects unknown keys rather than silently ignoring them. */
    PdfOptions: {
      template?: components["schemas"]["PdfTemplate"];
      paperSize?: components["schemas"]["PdfPaperSize"];
      includeCover?: boolean;
      coverTitle?: string | null;
      coverSubtitle?: string | null;
      coverLogoAssetId?: components["schemas"]["Id"] | null;
      coverImageMode?: components["schemas"]["CoverImageMode"];
      coverImageAssetId?: components["schemas"]["Id"] | null;
      coverFooterText?: string | null;
      includeToc?: boolean;
      tocDepth?: number;
      numberSections?: boolean;
      pageBreakPerDocument?: boolean;
      headerText?: string | null;
      footerText?: string | null;
      accentColor?: string | null;
    } & (unknown & unknown);
    /** @description Cover and presentation options for Space/subtree EPUB 3 export. Defaults are applied by the Worker (`includeCover=true`, `coverImageMode=inherit`); unknown keys are rejected. */
    EpubOptions: {
      includeCover?: boolean;
      coverTitle?: string | null;
      coverSubtitle?: string | null;
      coverLogoAssetId?: components["schemas"]["Id"] | null;
      coverImageMode?: components["schemas"]["CoverImageMode"];
      coverImageAssetId?: components["schemas"]["Id"] | null;
      coverFooterText?: string | null;
    } & (unknown & unknown);
    /**
     * @description Exact content basis. `working_copy` is the editable draft, `approved` the approved Revision in that Locale, `revision` one exact immutable Revision. Export never approves, reviews or publishes.
     * @enum {string}
     */
    DocumentExportSource: "working_copy" | "approved" | "revision";
    /**
     * @description Synchronous single-Document export format (`markdown`, `docx`, or `native_package`).
     * @enum {string}
     */
    DocumentExportFormat: "markdown" | "docx" | "native_package";
    /** @description Synchronous single-Document export. `revision` is required (nullable) so the basis is always explicit: it stays null for `working_copy` and `approved` and is a revision number for `revision`. For `markdown` and `docx` (or `source=revision`), a single `locale` is required and `locales` must be null/omitted; for `native_package`, `locales` may select multiple locales or be omitted/null for all non-deleted locales. */
    DocumentExportRequest: {
      format: components["schemas"]["DocumentExportFormat"];
      locale?: components["schemas"]["Locale"] | null;
      locales?: components["schemas"]["Locale"][] | null;
      source: components["schemas"]["DocumentExportSource"];
      revision: components["schemas"]["RevisionNumber"] | null;
    } & (unknown & unknown);
    DocumentPdfExportRequest: {
      locale: components["schemas"]["Locale"];
      source: components["schemas"]["DocumentExportSource"];
      revision: components["schemas"]["RevisionNumber"] | null;
      pdfOptions: components["schemas"]["PdfOptions"] | null;
    } & unknown;
    /**
     * @description Asynchronous Space or subtree export format (`pdf`, `docx`, `docx_zip`, `markdown_zip`, `epub`, or `native_package`).
     * @enum {string}
     */
    SpaceExportFormat:
      "pdf" | "docx" | "docx_zip" | "markdown_zip" | "epub" | "native_package";
    /**
     * @description Whole-scope collection mode. `approved` collects only approved Revisions and warns instead of falling back to drafts; `latest_draft` collects the current draft (corresponding to `.dfpkg` manifest `contentMode=working_copy`).
     * @enum {string}
     */
    SpaceContentMode: "approved" | "latest_draft";
    /** @description Whole-Space (`rootNodeId` null) or subtree export. `pdfOptions` is meaningful only for `format=pdf` and must be null for `docx`, `docx_zip`, `markdown_zip`, `epub`, and `native_package`. `epubOptions` is meaningful only for `format=epub` and must be null or omitted for other formats. For `native_package`, `locales` may filter exported locales or be omitted/null for all non-deleted locales; all other formats require a single `locale`. */
    SpaceExportRequest: {
      format: components["schemas"]["SpaceExportFormat"];
      locale?: components["schemas"]["Locale"] | null;
      locales?: components["schemas"]["Locale"][] | null;
      contentMode: components["schemas"]["SpaceContentMode"];
      rootNodeId: components["schemas"]["Id"] | null;
      pdfOptions: components["schemas"]["PdfOptions"] | null;
      epubOptions?: components["schemas"]["EpubOptions"] | null;
    } & (unknown & unknown & unknown);
    /** @description Artifact metadata only. The storage key is internal and never leaves Core; bytes are reachable exclusively through the authorized download operation. */
    TransferJobArtifact: {
      mediaType: components["schemas"]["MediaType"];
      filename: string;
      byteSize: number;
      sha256: components["schemas"]["Sha256"];
      /** Format: date-time */
      expiresAt: string;
      /** @description False once the retention window elapsed (status becomes `expired`); the download operation then answers `410`. */
      downloadAvailable: boolean;
    };
    TransferJob: {
      jobId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"] | null;
      createdByUserId: components["schemas"]["Id"] | null;
      direction: components["schemas"]["TransferJobDirection"];
      jobType: components["schemas"]["TransferJobType"];
      status: components["schemas"]["TransferJobStatus"];
      locale: components["schemas"]["Locale"] | null;
      progressCurrent: number;
      progressTotal: number;
      attempts: number;
      maxAttempts: number;
      warnings: components["schemas"]["ExportWarningList"];
      /** @description Final statistics of an `import_markdown_zip` job only. An export job, a staged `pending_confirm` preview and every not-yet-finished import job answer null. */
      importResult?: components["schemas"]["ImportJobResult"] | null;
      artifact: components["schemas"]["TransferJobArtifact"] | null;
      errorCode: string | null;
      errorMessage: string | null;
      /**
       * Format: date-time
       * @description Artifact retention deadline; download answers 410 after it.
       */
      expiresAt: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    TransferJobList: {
      projectId: components["schemas"]["Id"];
      items: components["schemas"]["TransferJob"][];
      nextCursor: null | components["schemas"]["CursorToken"];
      total?: number;
    };
    /** @description Either probe explicit `hashes`, or resolve missing diagrams inside one Document scope (`documentId`, `locale`, `source`, `revision`) or one Space/subtree scope (`spaceId`, `rootNodeId`, `locale`, `contentMode`). */
    MermaidRenderMissingRequest: {
      documentId?: components["schemas"]["NullableId"];
      spaceId?: components["schemas"]["NullableId"];
      rootNodeId?: components["schemas"]["NullableId"];
      locale?: components["schemas"]["Locale"] | null;
      source?: components["schemas"]["DocumentExportSource"] | null;
      revision?: components["schemas"]["NullableRevisionNumber"];
      contentMode?: components["schemas"]["SpaceContentMode"] | null;
      hashes?: components["schemas"]["Sha256"][] | null;
    };
    MermaidRenderMissingItem: {
      codeSha256: components["schemas"]["Sha256"];
      code?: string;
    };
    MermaidRenderMissingResponse: {
      items: components["schemas"]["MermaidRenderMissingItem"][];
    };
    MermaidRenderCachePutItem: {
      codeSha256: components["schemas"]["Sha256"];
      /** @enum {string} */
      mediaType: "image/png";
      /** @description Base64-encoded PNG bytes (decoded 1..8 MiB) */
      content: string;
    };
    PutMermaidRenderCacheRequest: {
      items: components["schemas"]["MermaidRenderCachePutItem"][];
    };
    MermaidRenderCachePutResponse: {
      storedCount: number;
      skippedCount: number;
    };
    ExportRendererUnavailableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:export-renderer-unavailable";
      /** @constant */
      title: "PDF renderer unavailable";
      /** @constant */
      status: 503;
      /** @constant */
      code: "EXPORT_RENDERER_UNAVAILABLE";
      traceId: components["schemas"]["Id"];
    };
    ExportScopeProblem:
      | components["schemas"]["ExportEmptyScopeProblem"]
      | components["schemas"]["InvalidProblem"];
    ExportEmptyScopeProblem: {
      /** @constant */
      type: "urn:docfabric:problem:export-empty-scope";
      /** @constant */
      title: "Nothing to export";
      /** @constant */
      status: 422;
      /** @constant */
      code: "EXPORT_EMPTY_SCOPE";
      traceId: components["schemas"]["Id"];
    };
    TransferArtifactExpiredProblem: {
      /** @constant */
      type: "urn:docfabric:problem:transfer-artifact-expired";
      /** @constant */
      title: "Artifact expired";
      /** @constant */
      status: 410;
      /** @constant */
      code: "TRANSFER_ARTIFACT_EXPIRED";
      traceId: components["schemas"]["Id"];
    };
    TransferArtifactUnavailableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:transfer-artifact-unavailable";
      /** @constant */
      title: "Artifact not ready";
      /** @constant */
      status: 409;
      /** @constant */
      code: "TRANSFER_ARTIFACT_UNAVAILABLE";
      traceId: components["schemas"]["Id"];
    };
    TransferJobConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["TransferJobNotCancellableProblem"]
      | components["schemas"]["TransferJobNotDeletableProblem"];
    TransferJobNotCancellableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:transfer-job-not-cancellable";
      /** @constant */
      title: "Transfer job cannot be cancelled";
      /** @constant */
      status: 409;
      /** @constant */
      code: "TRANSFER_JOB_NOT_CANCELLABLE";
      traceId: components["schemas"]["Id"];
    };
    TransferJobNotDeletableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:transfer-job-not-deletable";
      /** @constant */
      title: "Transfer record cannot be deleted";
      /** @constant */
      status: 409;
      /** @constant */
      code: "TRANSFER_JOB_NOT_DELETABLE";
      traceId: components["schemas"]["Id"];
    };
    PublicationRollback: {
      rollbackId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      buildId: components["schemas"]["Id"];
      previousPublicationId: components["schemas"]["NullableId"];
      previousBuildId: components["schemas"]["NullableId"];
      rolledBackByUserId: components["schemas"]["Id"];
      /** Format: date-time */
      rolledBackAt: string;
      policyChanged: boolean;
      policyConfirmed: boolean;
      reason: string;
    };
    PublicationHistoryEntry: {
      build: components["schemas"]["PublicationBuild"];
      snapshot: components["schemas"]["PublicationSnapshot"];
      isCurrent: boolean;
      /** @enum {string} */
      artifactStatus: "available" | "unavailable" | "not_built";
      rollbackEligible: boolean;
      /** @enum {string|null} */
      disabledReason:
        | "current"
        | "no_current"
        | "not_succeeded"
        | "artifact_unavailable"
        | null;
      activations: components["schemas"]["PublicationActivation"][];
      rollbacks: components["schemas"]["PublicationRollback"][];
    };
    PublicationHistory: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      currentPublicationId: components["schemas"]["NullableId"];
      currentBuildId: components["schemas"]["NullableId"];
      currentSnapshotNo?: number | null;
      currentBuildNo?: number | null;
      items: components["schemas"]["PublicationHistoryEntry"][];
      nextCursor: string | null;
      total?: number;
    };
    RollbackPolicy: {
      access: {
        /** @enum {string} */
        mode: "public" | "restricted";
      };
      audiences: ("Public" | "Customer" | "Partner" | "Internal" | "Private")[];
    };
    RollbackComparison: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      comparisonToken: string;
      current: components["schemas"]["PublicationSnapshotDetail"];
      currentBuild: components["schemas"]["PublicationBuild"];
      target: components["schemas"]["PublicationSnapshotDetail"];
      targetBuild: components["schemas"]["PublicationBuild"];
      currentPolicy: components["schemas"]["RollbackPolicy"];
      targetPolicy: components["schemas"]["RollbackPolicy"];
      policyChanged: boolean;
    };
    ConfirmDeactivation: {
      /** @constant */
      confirmed: true;
      reason: string;
    };
    SiteDeactivation: {
      deactivationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      publicationId: components["schemas"]["NullableId"];
      buildId: components["schemas"]["NullableId"];
      deactivatedByUserId: components["schemas"]["Id"];
      deactivatedByDisplayName?: string | null;
      /** Format: date-time */
      deactivatedAt: string;
      reason: string;
    };
    ConfirmRollback: {
      comparisonToken: string;
      /** @constant */
      confirmed: true;
      policyConfirmed: boolean;
      reason: string;
    };
    ActivationConflictProblem: {
      /** @constant */
      type: "urn:docfabric:problem:activation-conflict";
      /** @constant */
      title: "Active candidate changed";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ACTIVATION_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    CreateActivationBuild: {
      retryOf: components["schemas"]["Id"] | null;
      autoActivate: boolean;
    };
    /**
     * @description Outcome state of an optional pre-requested automatic activation attached to a Publication build.
     * @enum {string}
     */
    ActivationAutoStatus:
      | "not_requested"
      | "pending"
      | "activated"
      | "warnings"
      | "superseded"
      | "build_failed"
      | "unavailable";
    ActivationComparison: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      comparisonToken: string;
      current: components["schemas"]["PublicationSnapshotDetail"] | null;
      currentBuild: components["schemas"]["PublicationBuild"] | null;
      target: components["schemas"]["PublicationSnapshotDetail"];
      targetBuild: components["schemas"]["PublicationBuild"];
      autoActivate: boolean;
      autoActivationStatus: components["schemas"]["ActivationAutoStatus"];
    };
    ConfirmActivation: {
      comparisonToken: string;
      /** @constant */
      confirmed: true;
    };
    PublicationActivation: {
      activationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      buildId: components["schemas"]["Id"];
      previousPublicationId: components["schemas"]["NullableId"];
      previousBuildId: components["schemas"]["NullableId"];
      /** @enum {string} */
      mode: "explicit" | "automatic";
      activatedByUserId: components["schemas"]["Id"];
      /** Format: date-time */
      activatedAt: string;
    };
    SiteThemeResolutionV2: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      preset: components["schemas"]["ThemePreset"];
      overrides: components["schemas"]["ThemeTokenOverrides"];
      effectiveTokens: components["schemas"]["ThemeTokenSet"];
      darkTokens?: components["schemas"]["ThemeTokenSet"];
      appearance?: components["schemas"]["SiteAppearance"];
      contrast: components["schemas"]["ThemeContrastCheck"][];
      activePublicationId: components["schemas"]["NullableId"];
      activeSnapshotNo?: number | null;
      activeTokens: components["schemas"]["ThemeTokenSet"] | null;
      activeAppearance?: components["schemas"]["SiteAppearance"] | null;
      /** @constant */
      version: 2;
      activeBuildId: components["schemas"]["NullableId"];
      activeBuildNo?: number | null;
    };
    CreateSitePreview: Record<string, never>;
    PreviewStaleProblem: {
      /** @constant */
      type: "urn:docfabric:problem:preview-stale";
      /** @constant */
      title: "Draft preview is stale";
      /** @constant */
      status: 409;
      /** @constant */
      code: "PREVIEW_STALE";
      traceId: components["schemas"]["Id"];
    };
    /** @description Identity and derived staleness of one immutable draft preview record; the full frozen snapshot body is only on the single-preview read. */
    SitePreviewSummary: {
      previewId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      snapshotNo?: number;
      /** Format: date-time */
      createdAt: string;
      createdByUserId: components["schemas"]["Id"];
      stale: boolean;
      staleReasons: (
        | "site_changed"
        | "content_changed"
        | "authorization_changed"
        | "archived"
      )[];
    };
    SitePreviewSummaryList: {
      items: components["schemas"]["SitePreviewSummary"][];
    };
    /** @description Immutable snapshot plus live expiry. Replay preserves identity but recomputes expiry. Any Project editorial content change conservatively expires the preview; Project defaults and new builds do not. */
    SitePreview: {
      previewId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      snapshotNo?: number;
      /** Format: date-time */
      createdAt: string;
      createdByUserId: components["schemas"]["Id"];
      stale: boolean;
      staleReasons: (
        | "site_changed"
        | "content_changed"
        | "authorization_changed"
        | "archived"
      )[];
      /** @description Exact write-once FAQ Payload V1 values for entries in this preview manifest, from the same Publication. */
      faqPayloads?: {
        [key: string]: unknown;
      }[];
      snapshot: components["schemas"]["PublicationSnapshotDetail"];
    };
    BuildNotReadyProblem: {
      /** @constant */
      type: "urn:docfabric:problem:build-not-ready";
      /** @constant */
      title: "Build artifact is not ready";
      /** @constant */
      status: 409;
      /** @constant */
      code: "BUILD_NOT_READY";
      traceId: components["schemas"]["Id"];
    };
    CreatePublicationBuild: {
      retryOf: components["schemas"]["Id"] | null;
    };
    PublicationBuildArtifact: {
      sha256: string;
      byteSize: number;
      /** @enum {string} */
      mediaType: "application/zip";
    };
    PublicationBuild: {
      buildId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      buildNo?: number;
      createdByUserId: components["schemas"]["Id"];
      createdByDisplayName?: string | null;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
      retryOf: components["schemas"]["Id"] | null;
      /** @enum {string} */
      state:
        | "queued"
        | "resolving"
        | "validating"
        | "building"
        | "succeeded"
        | "failed";
      history: {
        /** @enum {string} */
        state:
          | "queued"
          | "resolving"
          | "validating"
          | "building"
          | "succeeded"
          | "failed";
        /** Format: date-time */
        at: string;
      }[];
      warnings: (
        | "hidden_content"
        | "locale_fallback"
        | "archived_sources"
        | "navigation_dropped"
        | "document_link_text_only"
        | "anchor_missing"
        | "excerpt_outside_sources"
        | "excerpt_scope_restricted"
        | "excerpt_unavailable"
        | "excerpt_binding_unsupported"
        | "excerpt_audience_risk"
      )[];
      error:
        | (
            | "SOURCE_ARCHIVED"
            | "AUTHORIZATION_CHANGED"
            | "RESOURCE_UNAVAILABLE"
            | "RESOURCE_INTEGRITY"
            | "SNAPSHOT_INVALID"
            | "ARTIFACT_STORAGE"
            | "BUILD_INTERRUPTED"
          )
        | null;
      artifact: components["schemas"]["PublicationBuildArtifact"] | null;
    };
    PublicationBuildListItem: {
      buildId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      buildNo?: number;
      createdByUserId: components["schemas"]["Id"];
      createdByDisplayName?: string | null;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
      retryOf: components["schemas"]["Id"] | null;
      /** @enum {string} */
      state:
        | "queued"
        | "resolving"
        | "validating"
        | "building"
        | "succeeded"
        | "failed";
      history?: {
        /** @enum {string} */
        state:
          | "queued"
          | "resolving"
          | "validating"
          | "building"
          | "succeeded"
          | "failed";
        /** Format: date-time */
        at: string;
      }[];
      warnings?: (
        | "hidden_content"
        | "locale_fallback"
        | "archived_sources"
        | "navigation_dropped"
        | "document_link_text_only"
        | "anchor_missing"
        | "excerpt_outside_sources"
        | "excerpt_scope_restricted"
        | "excerpt_unavailable"
        | "excerpt_binding_unsupported"
        | "excerpt_audience_risk"
      )[];
      error:
        | (
            | "SOURCE_ARCHIVED"
            | "AUTHORIZATION_CHANGED"
            | "RESOURCE_UNAVAILABLE"
            | "RESOURCE_INTEGRITY"
            | "SNAPSHOT_INVALID"
            | "ARTIFACT_STORAGE"
            | "BUILD_INTERRUPTED"
          )
        | null;
      artifact: components["schemas"]["PublicationBuildArtifact"] | null;
    };
    PublicationBuildList: {
      items: components["schemas"]["PublicationBuildListItem"][];
      nextCursor: string | null;
      total?: number;
    };
    PublicationBuildContent: {
      buildId: components["schemas"]["Id"];
      sha256: string;
      byteSize: number;
      /** @enum {string} */
      mediaType: "application/zip";
      contentBase64: string;
    };
    /**
     * @description Default RBAC role assigned at Organization, Project, Space, or Document scope (`administrator`, `editor`, `reviewer`, `viewer`). Role labels do not bypass server-side effective action resolution.
     * @enum {string}
     */
    PermissionRole: "administrator" | "editor" | "reviewer" | "viewer";
    /**
     * @description Fine-grained server-resolved permission action (`read`, `edit`, `submit_review`, `approve`, `manage_permissions`, `manage_project`, `build`, `activate`, `rollback`).
     * @enum {string}
     */
    PermissionAction:
      | "read"
      | "edit"
      | "submit_review"
      | "approve"
      | "manage_permissions"
      | "manage_project"
      | "build"
      | "activate"
      | "rollback";
    PermissionView: {
      principalId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["NullableId"];
      documentId: components["schemas"]["NullableId"];
      /** @enum {string} */
      mode: "inherit" | "restricted" | "custom";
      actions: components["schemas"]["PermissionAction"][];
      sources: components["schemas"]["PermissionSource"][];
    };
    PermissionSource: {
      /** @enum {string} */
      scope: "project" | "space" | "document";
      scopeId: components["schemas"]["Id"];
      role: components["schemas"]["PermissionRole"];
      inherited: boolean;
      /** @description Present only when the role comes from a Team; omission means a direct user grant. */
      teamId?: components["schemas"]["Id"];
      /** @description Display name of the granting Team; never an authorization input. */
      teamName?: string;
    };
    EffectivePermissionSource: {
      /**
       * @description organization is admission only and never supplies a Project role or an action; direct and team identify the stored grant row.
       * @enum {string}
       */
      kind: "organization" | "direct" | "team";
      /** @enum {string} */
      scope: "organization" | "project" | "space" | "document";
      scopeId: components["schemas"]["Id"];
      role: components["schemas"]["PermissionRole"];
      /** @description True when this source's role reaches the requested nested scope. */
      inherited: boolean;
      teamId?: components["schemas"]["Id"] | null;
      teamName?: string | null;
    };
    EffectivePermissionExplanation: {
      userId: components["schemas"]["Id"];
      displayName: string;
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["NullableId"];
      documentId: components["schemas"]["NullableId"];
      /** @enum {string} */
      mode: "inherit" | "restricted" | "custom";
      /** @description Enterprise back-office role; never a Project role. */
      organizationRole: components["schemas"]["PermissionRole"];
      effectiveProjectRole: components["schemas"]["PermissionRole"] | null;
      effectiveActions: components["schemas"]["PermissionAction"][];
      sources: components["schemas"]["EffectivePermissionSource"][];
      /** @description Direct grant at the requested scope; inherited sources survive its removal. */
      directRole: components["schemas"]["PermissionRole"] | null;
      /** @description Non-null only when the requested scope has no effective action. */
      blockedReason:
        | (
            | "NOT_ORGANIZATION_MEMBER"
            | "NO_PROJECT_ACCESS"
            | "SPACE_RESTRICTED"
            | "DOCUMENT_CUSTOM"
          )
        | null;
      /** @description Target is the only effective Project administrator. */
      lastAdministrator: boolean;
    };
    /** @description Either set/remove one direct user or team role (optionally updating Space/Document mode), or update Space/Document mode alone without changing any direct grant. */
    PermissionUpdate:
      | {
          userId: components["schemas"]["Id"];
          role: components["schemas"]["PermissionRole"] | null;
          /** @enum {string} */
          mode?: "inherit" | "restricted" | "custom";
        }
      | {
          /** @description Team grant target. Rejected at Document scope; Team must belong to the Project Organization. */
          teamId: components["schemas"]["Id"];
          role: components["schemas"]["PermissionRole"] | null;
          /** @enum {string} */
          mode?: "inherit" | "restricted" | "custom";
        }
      | {
          /** @enum {string} */
          mode: "inherit" | "restricted" | "custom";
        };
    LastAdministratorProblem: {
      /** @constant */
      type: "urn:docfabric:problem:last-administrator";
      /** @constant */
      title: "Last administrator required";
      /** @constant */
      status: 409;
      /** @constant */
      code: "LAST_ADMINISTRATOR";
      traceId: components["schemas"]["Id"];
    };
    MembershipExistsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:membership-exists";
      /** @constant */
      title: "Membership already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "MEMBERSHIP_EXISTS";
      traceId: components["schemas"]["Id"];
    };
    /** @description Opaque server-issued optimistic concurrency token for mutable metadata or drafts. */
    VersionToken: string;
    /** @description Quoted strong HTTP entity tag used with `If-Match` and `If-None-Match` preconditions. */
    StrongETag: string;
    /** @description Opaque keyset pagination cursor returned by list endpoints as `nextCursor`. */
    CursorToken: string;
    /**
     * @description Immutable server-assigned entity identifier (`[A-Za-z0-9][A-Za-z0-9_-]{0,127}`).
     * @example prj_01J9EXAMPLE
     */
    Id: string;
    /** @description Lowercase global login name. It is separate from the generated user identity and from the optional email; two accounts cannot share one. */
    Username: string;
    /** @description BCP47 shape only; producer normalizes casing, not an IANA registry validator */
    Locale: string;
    /** @description 1-based monotonic immutable revision sequence number within a Document, FAQ, or API Definition. */
    RevisionNumber: number;
    /** @description Exact revision for this Document/Locale, or null when none */
    NullableRevisionNumber: number | null;
    /** @description Optional entity identifier (`Id`) or `null` when unset. */
    NullableId: components["schemas"]["Id"] | null;
    /** @description Non-empty human-readable display name. */
    Name: string;
    /**
     * @description Classification only, never an ACL, Site access mode or public-risk confirmation
     * @enum {string}
     */
    Audience: "Public" | "Customer" | "Partner" | "Internal" | "Private";
    /**
     * @description Project or Space lifecycle state. `archived` freezes creation, editing, and new Publication builds while preserving existing live Sites.
     * @enum {string}
     */
    Lifecycle: "active" | "archived";
    /**
     * @description Public-serving gate, independent of lifecycle archive. Only the explicit deactivateSite command moves it to deactivated; the anonymous public reads answer the same 404 as an unknown Site while deactivated.
     * @enum {string}
     */
    ServingState: "serving" | "deactivated";
    /** @description Server-derived effective scope context, never accepted in write requests. Four default roles; role label alone is not an action grant. Project/Space inheritance and Document exceptions must be resolved by the server. Space tree nodes (folders and parent documents) have no ACL. Detailed permission matrix is Phase 1. */
    AuthorizationContext: {
      principalId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["NullableId"];
      /** @enum {string} */
      role: "administrator" | "editor" | "reviewer" | "viewer";
    };
    Project: {
      projectId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      lifecycle: components["schemas"]["Lifecycle"];
      defaultLocale: components["schemas"]["Locale"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    CreateProject: {
      /**
       * @description One-time initialization of an empty Project; omission means blank. No permanent Project type or Site template. Other templates require separately specified defaults.
       * @enum {string}
       */
      template?: "blank";
      organizationId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      defaultLocale: components["schemas"]["Locale"];
    };
    UpdateProject: {
      name?: components["schemas"]["Name"];
      defaultLocale?: components["schemas"]["Locale"];
    };
    /** @description Project-unique immutable identifier, independent of management and reader URLs */
    SpaceSlug: string;
    /** @description Plain text, rendered as text; whitespace-only input is stored as an empty string */
    SpaceDescription: string;
    /** @description Initial language for new Documents; null follows the current Project default */
    SpaceDefaultLocale: components["schemas"]["Locale"] | null;
    SpaceOwnerCandidate: {
      id: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
    };
    SpaceOwnerCandidateList: {
      items: components["schemas"]["SpaceOwnerCandidate"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      total?: number;
    };
    /** @description Maintenance IDs are historical associations; resolve current names through the eligible candidate query. */
    Space: {
      spaceId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      lifecycle: components["schemas"]["Lifecycle"];
      authorization: components["schemas"]["AuthorizationContext"];
      slug: components["schemas"]["SpaceSlug"];
      description: components["schemas"]["SpaceDescription"];
      defaultAudience: components["schemas"]["Audience"];
      defaultLocale: components["schemas"]["SpaceDefaultLocale"];
      ownerTeamId: components["schemas"]["NullableId"];
      ownerUserId: components["schemas"]["NullableId"];
      coverImageAssetId?: components["schemas"]["NullableId"];
      documentCount?: number;
      folderCount?: number;
    };
    /** @description Name is trimmed. Omitted settings default to a generated slug, an empty description, Customer classification, Project language inheritance and no maintainers. Defaults apply solely when initializing new Documents. */
    CreateSpace: {
      name: components["schemas"]["Name"];
      /** @description Empty or omitted requests server generation; a duplicate returns slug_taken on /slug */
      slug?: string;
      description?: components["schemas"]["SpaceDescription"];
      defaultAudience?: components["schemas"]["Audience"];
      defaultLocale?: components["schemas"]["SpaceDefaultLocale"];
      ownerTeamId?: components["schemas"]["NullableId"];
      ownerUserId?: components["schemas"]["NullableId"];
      coverImageAssetId?: components["schemas"]["NullableId"];
    };
    /** @description Space-owned settings only. Omitted fields are retained; null clears the language override, cover image or either maintainer. Slug, owner Project, identity and permission inputs are immutable. Lifecycle changes use the explicit archive command. An identical update keeps its ETag and emits no change event. */
    UpdateSpace: {
      name?: components["schemas"]["Name"];
      description?: components["schemas"]["SpaceDescription"];
      defaultAudience?: components["schemas"]["Audience"];
      defaultLocale?: components["schemas"]["SpaceDefaultLocale"];
      ownerTeamId?: components["schemas"]["NullableId"];
      ownerUserId?: components["schemas"]["NullableId"];
      coverImageAssetId?: components["schemas"]["NullableId"];
    };
    /** @description Readable identity-level route segment, unique per entity kind within a Space. */
    ContentSlug: string;
    /**
     * @description Editorial display only; no global published state and no API-definition review state
     * @enum {string}
     */
    EditorialState: "draft" | "in_review" | "approved" | "archived";
    /**
     * @description Node kind inside a single-parent unified Space tree (`space_nodes`). `folder` nodes may only live at the Space root or under another `folder`.
     * @enum {string}
     */
    SpaceNodeKind: "folder" | "document";
    /** @description Visible ancestor node ordered from Space root down to the Document's effective parent. Restricted intermediate ancestor Documents are omitted and readable descendants float upward. */
    SpaceNodeAncestor: {
      nodeId: components["schemas"]["Id"];
      kind: components["schemas"]["SpaceNodeKind"];
      title: components["schemas"]["Name"];
      slug?: components["schemas"]["ContentSlug"];
    };
    /** @description Unified single-parent Space tree node (folder or document). Folders are pure structural containers placed only at the Space root or under another folder (never under a document); documents carry id=documentId and may sit at Space root, under a folder, or under another document. */
    SpaceNode: {
      nodeId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      kind: components["schemas"]["SpaceNodeKind"];
      parentNodeId: components["schemas"]["NullableId"];
      /** @description Dense 1-based sibling slot under (spaceId, parentNodeId) */
      position: number;
      name: components["schemas"]["Name"] | null;
      /** @description Optional per-locale display names for folder nodes. */
      labels?: {
        [key: string]: string;
      };
      slug?: components["schemas"]["ContentSlug"];
      documentId: components["schemas"]["NullableId"];
      authorization: components["schemas"]["AuthorizationContext"];
    } & (unknown & unknown);
    /** @description Permission-masked node entry returned by GET /spaces/{spaceId}/tree. Carries strong ETag for If-Match operations and optional locale-projected summary metadata for document nodes. */
    SpaceTreeNode: {
      nodeId: components["schemas"]["Id"];
      kind: components["schemas"]["SpaceNodeKind"];
      parentNodeId: components["schemas"]["NullableId"];
      position: number;
      etag: components["schemas"]["StrongETag"];
      name: components["schemas"]["Name"] | null;
      /** @description Optional per-locale display names for folder nodes. */
      labels?: {
        [key: string]: string;
      };
      slug?: components["schemas"]["ContentSlug"];
      documentId: components["schemas"]["NullableId"];
      ownerUserId: components["schemas"]["NullableId"];
      displayTitle: components["schemas"]["Name"] | null;
      missingRequestedLocale: boolean;
      editorialState: components["schemas"]["EditorialState"] | null;
      variants: components["schemas"]["VariantSummary"][];
    } & (unknown & unknown);
    SpaceTreeSummary: {
      totalNodes: number;
      folderCount: number;
      documentCount: number;
    };
    SpaceTreeResponse: {
      spaceId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      defaultLocale: components["schemas"]["Locale"];
      requestedLocale: components["schemas"]["Locale"] | null;
      nodes: components["schemas"]["SpaceTreeNode"][];
      summary: components["schemas"]["SpaceTreeSummary"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    /** @description New folder in the path Space. Omitted or null parentNodeId creates at the Space root; a present parentNodeId must reference an existing folder in the same Space (folders may not be placed under documents). */
    CreateSpaceFolder: {
      name: components["schemas"]["Name"];
      /** @description Optional per-locale display names keyed by BCP-47 locale. */
      labels?: {
        [key: string]: string;
      };
      /** @description Omit to allocate from name. Explicit values must be unique among folders in the Space. */
      slug?: components["schemas"]["ContentSlug"];
      parentNodeId?: components["schemas"]["NullableId"];
      /** @description Optional 1-based target slot among siblings; omitted appends at the end */
      position?: number;
    };
    /** @description Rename/re-slug/re-localize a folder or move/reorder any node in the Space. name, slug and labels apply to folder nodes only. Moving a folder under a document or forming a cycle is rejected. */
    UpdateSpaceNode: {
      name?: components["schemas"]["Name"];
      /** @description Optional complete replacement map of per-locale folder display names ({} clears all; folder nodes only). */
      labels?: {
        [key: string]: string;
      };
      /** @description Omit to preserve the current slug (folder nodes only). */
      slug?: components["schemas"]["ContentSlug"];
      parentNodeId?: components["schemas"]["NullableId"];
      /** @description 1-based target slot among the resulting siblings */
      position?: number;
    };
    /** @description Duplicate a Document into the same Space or another writable Space in the same Project as a clean draft copy. */
    DuplicateDocument: {
      /** @description Optional same-Project target Space; omitted or null defaults to the source Document's Space */
      targetSpaceId?: components["schemas"]["NullableId"];
      /** @description Optional parent node in the target Space (null = Space root) */
      parentNodeId?: components["schemas"]["NullableId"];
      /** @description Optional 1-based target slot among siblings in the target parent */
      position?: number;
      /** @description Optional override title */
      title?: components["schemas"]["Name"];
      /**
       * @description Copy all current locale WorkingCopies (default) or only sourceLocale
       * @enum {string}
       */
      localeMode?: "all" | "single";
      /** @description Required when localeMode is single */
      sourceLocale?: components["schemas"]["Locale"];
      /** @description Whether to copy ownerUserId metadata to the duplicate (default false) */
      copyGovernanceOwner?: boolean;
    } & unknown;
    /** @description Add a new Locale variant to an existing Document, either cloned from an existing locale or created as a blank draft. */
    CreateDocumentVariant: {
      locale: components["schemas"]["Locale"];
      /** @description Existing locale on this Document to clone initial draft fields from */
      copyFromLocale?: components["schemas"]["Locale"] | null;
      /**
       * @description Source snapshot when copyFromLocale is set (defaults to working_copy)
       * @enum {string}
       */
      copyBasis?: "working_copy" | "approved_revision";
      title?: components["schemas"]["Name"];
      audience?: components["schemas"]["Audience"];
      body?: components["schemas"]["EditorialKDoc"];
    } & (unknown & unknown);
    VariantSummary: {
      audience?: components["schemas"]["Audience"];
      locale: components["schemas"]["Locale"];
      title: components["schemas"]["Name"];
      /**
       * @description Editorial display only; no global published state and no API-definition review state
       * @enum {string}
       */
      editorialState: "draft" | "in_review" | "approved" | "archived";
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      /** @description Exact immutable target of an open review for this Locale; never follows WorkingCopy */
      reviewRevision: components["schemas"]["NullableRevisionNumber"];
      /** @description True when WorkingCopy differs from approvedRevision (or when no revision has been approved yet) */
      hasUnapprovedChanges?: boolean;
      /** @description Optional active assigned reviewer for an in_review undeleted variant; null or omitted when unassigned */
      assignedReviewerUserId?: components["schemas"]["NullableId"];
      /** @description Derived live display name for assignedReviewerUserId; excluded from Editorial write If-Match */
      assignedReviewerDisplayName?: string | null;
      /** @description Assignment timestamp paired with assignedReviewerUserId */
      assignedAt?: string | null;
      /** @description Current open undeleted annotation thread count for this Document Locale */
      unresolvedAnnotationCount?: number;
    };
    /** @description Single identity with exactly one Space and a single parent position in that Space's unified tree; Locale variants never create extra identities or Spaces. Server enforces unique Locale entries and validates all revision references against this identity and Locale. */
    Document: {
      slug?: components["schemas"]["ContentSlug"];
      /** @description Optional metadata label only; confers no permissions */
      ownerUserId?: components["schemas"]["NullableId"];
      documentId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      /** @description Parent lifecycle for freezing Document editing, including for Document-only grants. Does not authorize reading the Space. */
      spaceLifecycle?: components["schemas"]["Lifecycle"];
      /** @description Immediate visible parent node ID in the owning Space tree, or null at Space root */
      parentNodeId: components["schemas"]["NullableId"];
      /** @description 1-based sibling slot under the Document's effective parent node */
      position: number;
      /** @description Visible ancestor nodes ordered from Space root down to parentNodeId */
      ancestorPath: components["schemas"]["SpaceNodeAncestor"][];
      variants: components["schemas"]["VariantSummary"][];
      /** @description Aggregate sum of unresolved annotations across all live Locale variants; the root carries no singular reviewer field */
      totalUnresolvedAnnotationCount?: number;
      /** @description Soft-deleted locale variants available for restore/purge while the Document remains active */
      deletedVariants?: components["schemas"]["DeletedDocumentVariantSummary"][];
      /** @description Present on restoreDocument responses when the Document had to be placed at Space root because its original parent was absent/trashed */
      restoredParentNodeId?: components["schemas"]["NullableId"];
      /** @description Present and true on restoreDocument responses when the Document's previous slug had been claimed while in trash and was reallocated */
      slugReallocated?: boolean;
      /** Format: date-time */
      createdAt?: string;
      /** Format: date-time */
      updatedAt?: string;
      authorization: components["schemas"]["AuthorizationContext"];
    };
    /**
     * Format: date
     * @description Calendar date in UTC (YYYY-MM-DD). The server rejects non-existent dates and years outside 1970-9999. Health evaluation uses the server's UTC calendar date; the expiration date itself is still valid through its day.
     */
    BusinessDate: string;
    NullableBusinessDate: components["schemas"]["BusinessDate"] | null;
    /** @description Document-level governance metadata and health annotations. Shared by all Locale variants; health markers never change editorial state, Revision, Site Draft or the active Publication and never trigger an automatic unpublish. needsReview is true when reviewDate is set and evaluatedOn is on or after it. expired is true when expirationDate is set and evaluatedOn is strictly after it. Derived annotations are evaluated per response and deliberately excluded from the ETag so that crossing midnight never invalidates a client's If-Match. */
    DocumentGovernance: {
      slug?: components["schemas"]["ContentSlug"];
      documentId: components["schemas"]["Id"];
      /** @description Optional metadata label only; confers no permissions */
      ownerUserId: components["schemas"]["NullableId"];
      reviewDate: components["schemas"]["NullableBusinessDate"];
      expirationDate: components["schemas"]["NullableBusinessDate"];
      /** @description reviewDate is due on the evaluated UTC date */
      needsReview: boolean;
      /** @description expirationDate has passed; the expiration date itself is still valid */
      expired: boolean;
      evaluatedOn: components["schemas"]["BusinessDate"];
    };
    /** @description Full replacement of owner and dates, with optional slug change. Omitted required or extra fields are rejected. The same values are a no-op: no metadata_version rotation, no Core change event and the same ETag. ownerUserId must be a member of this Project and its Organization. The two dates are independent; no ordering or automatic cycle is imposed. */
    ReplaceDocumentGovernance: {
      /** @description Omit to preserve the current slug. An unavailable value is rejected. */
      slug?: components["schemas"]["ContentSlug"];
      ownerUserId: components["schemas"]["NullableId"];
      reviewDate: components["schemas"]["NullableBusinessDate"];
      expirationDate: components["schemas"]["NullableBusinessDate"];
    };
    /**
     * @description One governance marker. needs_review and expired come from the P8-T001 dates evaluated on the UTC calendar date; broken comes from P8-T002 current-content references; unassigned means ownerUserId is null.
     * @enum {string}
     */
    GovernanceIssueType: "needs_review" | "expired" | "broken" | "unassigned";
    /**
     * @description Deterministic list order. urgency ranks expired, broken, needs_review and unassigned in that order, then the relevant date and documentId. review_date and expiration_date sort by that date with unset values last and documentId as the tie-breaker.
     * @enum {string}
     */
    GovernanceSort: "urgency" | "review_date" | "expiration_date";
    /** @description Complete counts over every Document visible to the caller. Filters and pagination never change this summary. issues is the sum of the four marker counts, so one Document may contribute more than once; affectedDocuments counts each marked Document once. brokenReferences and unverifiedReferences are reference counts, not Document counts. */
    GovernanceSummary: {
      /** @description Visible Documents, the complete denominator */
      documents: number;
      /** @description Visible Documents with at least one governance marker */
      affectedDocuments: number;
      /** @description needsReview + expired + broken + unassignedOwner */
      issues: number;
      needsReview: number;
      expired: number;
      broken: number;
      unassignedOwner: number;
      /** @description Broken references across the current P8-T002 contexts */
      brokenReferences: number;
      /** @description External links reported unverified and excluded from broken */
      unverifiedReferences: number;
    };
    /** @description One Document identity in the governance list. Governance metadata and markers are Document-level; variants only describe the visible Locale summaries. Broken and unverified counts use the same current-content contexts as getDocumentHealth. No Publication state is implied: an active Publication keeps serving its frozen snapshot. */
    GovernanceDocument: {
      documentId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      /** @description Optional metadata label only; confers no permissions */
      ownerUserId: components["schemas"]["NullableId"];
      reviewDate: components["schemas"]["NullableBusinessDate"];
      expirationDate: components["schemas"]["NullableBusinessDate"];
      needsReview: boolean;
      expired: boolean;
      /** @description ownerUserId is null */
      unassigned: boolean;
      brokenReferences: number;
      unverifiedReferences: number;
      variants: components["schemas"]["VariantSummary"][];
    };
    /** @description Project-level governance dashboard. summary is the complete visible denominator and is filter-independent; total is the complete number of Documents matching the current filters, while items is the requested page. evaluatedOn is the UTC calendar date used for the two date markers. */
    ProjectGovernance: {
      projectId: components["schemas"]["Id"];
      evaluatedOn: components["schemas"]["BusinessDate"];
      summary: components["schemas"]["GovernanceSummary"];
      /** @description Complete filtered Document count, independent of pagination */
      total: number;
      items: components["schemas"]["GovernanceDocument"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
    };
    /**
     * @description KDoc V1 reference kind; block_link is an in-document
     * @enum {string}
     */
    HealthReferenceType:
      | "document_reference"
      | "snippet_reference"
      | "asset_reference"
      | "api_reference"
      | "block_link"
      | "external_link";
    /**
     * @description unverified is used only for external links that were not fetched
     * @enum {string}
     */
    HealthIssueStatus: "broken" | "unverified";
    /**
     * @description Fixed diagnostic vocabulary. target_unavailable masks absent, cross- Project and caller-unreadable Document/Snippet/Asset/API targets so a hidden identity is never distinguished from a missing one. excerpt_binding_unsupported means the referenced block subtree contains image/attachment/snippetRef/documentRef/apiRef/embed content that cannot be frozen as a paragraph excerpt.
     * @enum {string}
     */
    HealthIssueReason:
      | "target_unavailable"
      | "target_archived"
      | "target_locale_missing"
      | "target_unapproved"
      | "anchor_missing"
      | "revision_missing"
      | "revision_unapproved"
      | "revision_invalid"
      | "asset_missing"
      | "operation_missing"
      | "excerpt_binding_unsupported"
      | "external_not_checked";
    /** @description Complete counts for the scope; issues may be truncated but these counts are not. unverified external links are not counted as broken. */
    HealthIssueSummary: {
      references: number;
      broken: number;
      unverified: number;
    };
    /** @description One locatable problem in a KDoc body. pointer is an RFC 6901 pointer to the reference node or link mark; blockId is the nearest ancestor block. targetId echoes only the ID or href already present in the body and never a hidden title or existence proof. */
    HealthIssue: {
      pointer: string;
      blockId: string;
      referenceType: components["schemas"]["HealthReferenceType"];
      targetId: string;
      /** @description documentRef blockId anchor, or null */
      anchor: string | null;
      /** @description apiRef operationId, or null */
      operationId: string | null;
      status: components["schemas"]["HealthIssueStatus"];
      reason: components["schemas"]["HealthIssueReason"];
      /** @description Target display title when readable by the caller; null for missing, cross-project, or unauthorized targets. */
      targetTitle?: string | null;
      /** @description Source document context title. */
      sourceTitle?: string | null;
      /** @description Plain-text excerpt of the source block when target is not masked as target_unavailable; null when masked. */
      blockExcerpt?: string | null;
    };
    /** @description One current-content context. working_copy is the mutable WorkingCopy; revision is a current reviewRevision or approvedRevision. A Revision that is both appears once. Historical Revisions that are no longer current are not scanned. */
    HealthContext: {
      /** @enum {string} */
      kind: "working_copy" | "revision";
      locale: components["schemas"]["Locale"];
      /** @description Exact current Revision number; null for working_copy */
      revision: number | null;
      issues: components["schemas"]["HealthIssue"][];
      /** @description More than 200 issues existed; summary still carries full counts */
      issuesTruncated: boolean;
      summary: components["schemas"]["HealthIssueSummary"];
    };
    /** @description Read-time derived health for current content only. It never changes editorial state, a Revision, the Site Draft or a Publication and never writes a Core event or search projection. Contexts and issues are sorted deterministically; repeated same-day calls are byte-identical. */
    DocumentHealth: {
      documentId: components["schemas"]["Id"];
      evaluatedOn: components["schemas"]["BusinessDate"];
      contexts: components["schemas"]["HealthContext"][];
      summary: components["schemas"]["HealthIssueSummary"];
    };
    /**
     * @description Category of frozen cross-entity binding checked by Publication health diagnostics.
     * @enum {string}
     */
    PublicationHealthReferenceType:
      | "document_reference"
      | "snippet_reference"
      | "asset_reference"
      | "api_reference"
      | "faq_payload";
    /**
     * @description Diagnostic reason code explaining why a frozen Publication reference is degraded or unresolved.
     * @enum {string}
     */
    PublicationHealthReason:
      | "missing_manifest_document"
      | "invalid_document_binding"
      | "missing_anchor"
      | "missing_snippet_revision"
      | "missing_asset_version"
      | "missing_api_revision"
      | "missing_faq_payload";
    /** @description Snapshot-internal closure problem. pointer locates the frozen manifest or payload entry; targetId is the pinned ID already stored in the snapshot. */
    PublicationHealthIssue: {
      pointer: string;
      referenceType: components["schemas"]["PublicationHealthReferenceType"];
      targetId: string;
      reason: components["schemas"]["PublicationHealthReason"];
      targetTitle?: string | null;
      sourceTitle?: string | null;
      blockExcerpt?: string | null;
    };
    /** @description Audit of one immutable Publication artifact. The validator reads only the stored manifest and immutable FAQ payloads; it never resolves against current content, never repairs the snapshot and never builds or activates. status is healthy when no closure issue exists. */
    PublicationHealth: {
      publicationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      evaluatedOn: components["schemas"]["BusinessDate"];
      /** @enum {string} */
      status: "healthy" | "broken";
      issues: components["schemas"]["PublicationHealthIssue"][];
      issuesTruncated: boolean;
      summary: components["schemas"]["HealthIssueSummary"];
    };
    CreateDocument: {
      /** @description Omit to allocate from the title or name. Explicit values must be available in the Space. */
      slug?: components["schemas"]["ContentSlug"];
      /** @description Omitted means null; non-null must be a member of this Project and its Organization. Metadata only, no ACL grant. */
      ownerUserId?: components["schemas"]["NullableId"];
      locale: components["schemas"]["Locale"];
      title: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      body: components["schemas"]["EditorialKDoc"];
      /** @description Optional parent folder or document node in the owning Space; omitted or null places at Space root */
      parentNodeId?: components["schemas"]["NullableId"];
      /** @description Optional 1-based target slot among siblings; omitted appends at the end */
      position?: number;
    };
    /**
     * KDoc V1
     * @description Editor-independent document body. Closed nodes/attrs; references use IDs, not storage URLs. See README for semantic validation boundaries.
     */
    KDoc: {
      /** @constant */
      schema: "kdoc";
      /** @constant */
      version: 1;
      /** @constant */
      type: "document";
      content: components["schemas"]["KDoc_block"][];
    };
    /** @description Editorial body language for Document, FAQ and Snippet working copies and revisions. Since P3-T032 it is exactly KDoc V1; cross-site V2 syntax was retired and no Site identity is stored in the body. */
    EditorialKDoc: components["schemas"]["KDoc"];
    /** @description Server current mutable value. workingCopyVersion is an opaque concurrency basis, not a content Revision or approval number. approvedRevision is the exact comparison basis for this Document/Locale (nullable); the server returns current context after each successful save. ETag is the quoted workingCopyVersion; any representation/context change rotates it. Same approval does not imply unchanged WorkingCopy. */
    WorkingCopy: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      workingCopyVersion: components["schemas"]["VersionToken"];
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      title: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      body: components["schemas"]["EditorialKDoc"];
    };
    /** @description Full content replacement for the path Document and query Locale. Client retains its unsaved input, documentId/locale and approved basis on any failure. Expected approval basis identifies comparison context and is never a substitute for the independently checked WorkingCopy version. If-Match replaces the former expectedWorkingCopyVersion body field. */
    SaveWorkingCopy: {
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
      title: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      body: components["schemas"]["EditorialKDoc"];
    };
    CreateRevision: {
      expectedWorkingCopyVersion: components["schemas"]["VersionToken"];
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
    };
    /** @description Immutable content snapshot at documentId/locale/revision. Review and approval decisions bind this exact tuple separately. Neither current WorkingCopy nor Site Active pointer can replace it. Body, metadata and fixed Snippet revisions remain immutable. */
    Revision: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      revision: components["schemas"]["RevisionNumber"];
      sourceWorkingCopyVersion: components["schemas"]["VersionToken"];
      title: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      body: components["schemas"]["EditorialKDoc"];
    };
    /** @description Immutable content snapshot summary or full snapshot in RevisionList (`body` omitted when `includeBody=false`). */
    RevisionListItem: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      revision: components["schemas"]["RevisionNumber"];
      sourceWorkingCopyVersion: components["schemas"]["VersionToken"];
      title: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      body?: components["schemas"]["EditorialKDoc"];
    };
    ProjectList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["Project"][];
      total?: number;
    };
    TeamMember: {
      userId: components["schemas"]["Id"];
      displayName: string;
    };
    OrganizationMember: {
      userId: components["schemas"]["Id"];
      displayName: string;
      /** @description Local login email. Returned only to Organization administrators. */
      email?: string;
      username?: components["schemas"]["Username"];
      /**
       * @description Account status. Returned only to Organization administrators.
       * @enum {string}
       */
      status?: "active" | "disabled";
      /** @description The account still holds a temporary password. Returned only to Organization administrators. */
      mustChangePassword?: boolean;
      /** @description The account has a local password (it may also use OIDC). Returned only to Organization administrators. */
      hasPassword?: boolean;
      /** @description Organization back-office role; never a Project role. */
      role: components["schemas"]["PermissionRole"];
      /** @description Only remaining Organization administrator row. */
      lastAdministrator: boolean;
      /** @description Conditional tag for updateOrganizationMember. */
      etag: string;
    };
    OrganizationMemberList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["OrganizationMember"][];
      total?: number;
    };
    /** @description Exactly one of userId or email. userId admits an existing identity; email creates a local account and admits it in the same transaction. The email form requires displayName and initialPassword and accepts an optional username; when omitted, a valid username is derived from the email local part and suffixed on collision. A supplied username that is already taken returns 409 USERNAME_EXISTS. There is no invitation mail or pending state. */
    CreateOrganizationMember: {
      userId?: components["schemas"]["Id"];
      /** @description New local account email; must not already exist. */
      email?: string;
      /** @description Optional explicit username for the email form; derived from the email local part when omitted. */
      username?: components["schemas"]["Username"];
      /** @description Required when creating by email. */
      displayName?: string;
      /** @description Initial local password shown once by the administrator. The account must change it on first login. */
      initialPassword?: string;
      /** @description Organization role only; it grants no Project action. */
      role: components["schemas"]["PermissionRole"];
    };
    /** @description At least one of role, displayName, email, username or status. Profile, email, username and status changes are limited to a target whose only Organization is this one. The current ETag is required. */
    UpdateOrganizationMember: {
      /** @description Organization role only; it grants no Project action. */
      role?: components["schemas"]["PermissionRole"];
      displayName?: string;
      email?: string;
      username?: components["schemas"]["Username"];
      /** @enum {string} */
      status?: "active" | "disabled";
    };
    Team: {
      teamId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      name: string;
      description: string;
      members: components["schemas"]["TeamMember"][];
    };
    TeamSummary: {
      teamId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      name: string;
      description: string;
      memberCount: number;
    };
    TeamList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["TeamSummary"][];
      total?: number;
    };
    CreateTeam: {
      name: string;
      description?: string;
      memberIds?: components["schemas"]["Id"][];
    };
    UpdateTeam: {
      name?: string;
      description?: string;
    };
    ReplaceTeamMembers: {
      userIds: components["schemas"]["Id"][];
    };
    ProjectMemberSource: {
      /** @enum {string} */
      kind: "direct" | "team";
      role: components["schemas"]["PermissionRole"];
      teamId?: components["schemas"]["NullableId"];
      teamName?: string | null;
    };
    ProjectMember: {
      userId: components["schemas"]["Id"];
      displayName: string;
      role: components["schemas"]["PermissionRole"];
      sources: components["schemas"]["ProjectMemberSource"][];
    };
    ProjectMemberList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["ProjectMember"][];
      total?: number;
    };
    SpaceList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["Space"][];
      total?: number;
    };
    DocumentList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["Document"][];
      total?: number;
    };
    /** @description Append-only immutable Asset version number, allocated as exactly the current maximum plus one. It is the exact reference identity pinned by publication resolution; never a product version, content Revision or API DefinitionRevision. */
    AssetVersionNumber: number;
    /** @description Lowercase media type without parameters; same shape as the Publication resource contract */
    MediaType: string;
    /** @description Lowercase hex SHA-256 of the exact stored bytes */
    Sha256: string;
    /** @description Library default AltText; empty means no default. A Document image node may override it per reference. */
    AltText: string;
    /** @description Complete content as standard padded base64 without whitespace. The decoded size must be 1..8388608 bytes (8 MiB) in this contract; oversized or undecodable content is invalid input at /content. */
    Base64Content: string;
    /**
     * @description Optional strict console-upload mode. `adminMedia` accepts only image/png, image/jpeg, image/webp, image/svg+xml and application/pdf whose decoded bytes match the declared media type and can be decoded or parsed. Core checks this before writing any object and returns 422 VALIDATION_FAILED with an errors[] code at /mediaType or /content: unsupported_media_type, media_type_mismatch or content_corrupt. Omitting the field keeps the legacy generic upload contract, so older clients and existing other media types are unchanged.
     * @enum {string}
     */
    AssetUploadValidation: "adminMedia";
    /** @description One Project-owned Asset identity: library metadata plus the current (highest) immutable version number. Bytes, digests and media types live on versions. Appending a version rotates this representation's concurrency basis; changing the library default AltText rewrites no version, Document reference, Revision or Publication. */
    Asset: {
      assetId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      defaultAltText: components["schemas"]["AltText"];
      currentVersion: components["schemas"]["AssetVersionNumber"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    /** @description Immutable metadata of exactly one stored version. The object key is internal and version-specific; older versions keep their bytes after replacement so existing Publications continue to pin them. */
    AssetVersion: {
      assetId: components["schemas"]["Id"];
      version: components["schemas"]["AssetVersionNumber"];
      mediaType: components["schemas"]["MediaType"];
      byteSize: number;
      sha256: components["schemas"]["Sha256"];
      /** Format: date-time */
      createdAt: string;
    };
    AssetVersionDetails: {
      assetId: components["schemas"]["Id"];
      version: components["schemas"]["AssetVersionNumber"];
      mediaType: components["schemas"]["MediaType"];
      byteSize: number;
      sha256: components["schemas"]["Sha256"];
      /** Format: date-time */
      createdAt: string;
      image: components["schemas"]["AssetImageInfo"];
    };
    /** @description Inspection of the exact original bytes. Dimensions describe the source before resizing and appear together when fixed pixel dimensions are known. PDF recognition identifies attachment format and does not guarantee that a PDF reader can open every page. */
    AssetImageInspection: {
      /** @enum {string} */
      kind: "pending" | "raster" | "vector" | "pdf" | "other" | "unknown";
      /** @enum {string} */
      contentStatus:
        | "pending"
        | "verified"
        | "mimeMismatch"
        | "corrupt"
        | "unsupported"
        | "unrecognized"
        | "unsafe"
        | "budgetExceeded";
      canInsertImage: boolean;
      detectedMediaType?: components["schemas"]["MediaType"];
      /** Format: double */
      width?: number;
      /** Format: double */
      height?: number;
    };
    /**
     * @description Asynchronous thumbnail/large preview generation state for an Asset version.
     * @enum {string}
     */
    AssetPreviewState:
      "pending" | "retrying" | "ready" | "unavailable" | "failed";
    /**
     * @description Closed diagnostic reason when an Asset preview cannot be generated.
     * @enum {string}
     */
    AssetPreviewIssue:
      | "unsupportedSvg"
      | "budgetExceeded"
      | "generationFailed"
      | "storageUnavailable"
      | "sourceIntegrity"
      | "interrupted";
    AssetImageInfo: {
      inspection: components["schemas"]["AssetImageInspection"];
      previewState: components["schemas"]["AssetPreviewState"];
      previewIssue?: components["schemas"]["AssetPreviewIssue"];
    };
    /**
     * @description Thumbnail fits 320 × 320 and 256 KiB. Large fits 1600 × 1600 and 2 MiB. Neither upscales a fixed-size source.
     * @enum {string}
     */
    AssetPreviewVariant: "thumbnail" | "large";
    AssetPreviewBytes: {
      /** @enum {string} */
      mediaType: "image/png";
      width: number;
      height: number;
      byteSize: number;
      sha256: components["schemas"]["Sha256"];
      content: string;
    };
    AssetPreviewResponse: {
      assetId: components["schemas"]["Id"];
      version: components["schemas"]["AssetVersionNumber"];
      variant: components["schemas"]["AssetPreviewVariant"];
      image: components["schemas"]["AssetImageInfo"];
      /** @description Present only when previewState is ready. */
      preview?: components["schemas"]["AssetPreviewBytes"];
    };
    /** @description Exact version metadata with its complete verified bytes as standard base64 */
    AssetVersionContent: {
      assetId: components["schemas"]["Id"];
      version: components["schemas"]["AssetVersionNumber"];
      mediaType: components["schemas"]["MediaType"];
      byteSize: number;
      sha256: components["schemas"]["Sha256"];
      /** Format: date-time */
      createdAt: string;
      content: components["schemas"]["Base64Content"];
    };
    /** @description New Asset in the path Project with its complete first version. Omitted defaultAltText is an empty library default. byteSize and sha256 are server-derived from the decoded content, never caller-supplied. */
    CreateAsset: {
      name: components["schemas"]["Name"];
      defaultAltText?: components["schemas"]["AltText"];
      mediaType: components["schemas"]["MediaType"];
      content: components["schemas"]["Base64Content"];
      /** @description Optional primary folder for the new Asset. Omitted or null means "未分组". An absent or cross-Project folder is a masked 404. */
      folderId?: components["schemas"]["Id"] | null;
      validation?: components["schemas"]["AssetUploadValidation"];
    };
    /** @description External HTTP(S) image source to fetch server-side and persist as a new Asset in the path Project. Omitted name is derived from the URL path and detected image type; omitted defaultAltText is empty. */
    ImportAssetFromUrl: {
      url: string;
      name?: components["schemas"]["Name"];
      defaultAltText?: components["schemas"]["AltText"];
      /** @description Optional primary folder for the new Asset. Omitted or null means "未分组". An absent or cross-Project folder is a masked 404. */
      folderId?: components["schemas"]["Id"] | null;
    };
    /** @description Folder display name. Core trims surrounding Unicode whitespace and rejects an empty result. Uniqueness is per Project and case-insensitive in the database locale (lower(name)), so names differing only by case or surrounding whitespace are the same name. */
    AssetFolderName: string;
    /** @description One flat, Project-owned folder. Folders organize library metadata only: they are not an ACL, not publication navigation and not a Document, Collection or Site concept. assetFolderId is stable across renames and Asset moves. */
    AssetFolder: {
      assetFolderId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      name: components["schemas"]["AssetFolderName"];
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    AssetFolderSummary: {
      assetFolderId: components["schemas"]["Id"];
      name: components["schemas"]["AssetFolderName"];
      /** @description Assets whose primary location is this folder, counted in the same authorized Project scope as queryAssets. */
      assetCount: number;
    };
    /** @description Flat folder navigation plus the "未分组" count. There is no nested tree and no pagination: the first version bounds folders per Project. */
    AssetFolderList: {
      items: components["schemas"]["AssetFolderSummary"][];
      /** @description Assets of this Project whose folderId is null. */
      ungroupedAssetCount: number;
    };
    CreateAssetFolder: {
      name: components["schemas"]["AssetFolderName"];
    };
    RenameAssetFolder: {
      name: components["schemas"]["AssetFolderName"];
    };
    /** @description One Asset named by identity plus the library metadata basis read from queryAssets */
    AssetLocation: {
      assetId: components["schemas"]["Id"];
      /** @description Exact basis from the same Project query; a differing basis is 412 RESOURCE_CONFLICT at this item. */
      metadataVersion: string;
    };
    MoveAssets: {
      /** @description Target folder, or null for "未分组". A folder of another Project or an absent folder is a masked 404 for the whole request. */
      folderId: components["schemas"]["Id"] | null;
      /** @description Exact Assets to move, all-or-nothing. Duplicate assetId is 422. */
      items: components["schemas"]["AssetLocation"][];
    };
    MoveAssetsResult: {
      movedCount: number;
      folderId: components["schemas"]["Id"] | null;
      /** @description Moved Asset identities in the requested order. */
      assetIds: components["schemas"]["Id"][];
    };
    AssetFolderNameProblem: {
      /** @constant */
      type: "urn:docfabric:problem:asset-folder-name-conflict";
      /** @constant */
      title: "Folder name already used";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ASSET_FOLDER_NAME_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    AssetFolderNotEmptyProblem: {
      /** @constant */
      type: "urn:docfabric:problem:asset-folder-not-empty";
      /** @constant */
      title: "Folder still holds assets";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ASSET_FOLDER_NOT_EMPTY";
      traceId: components["schemas"]["Id"];
    };
    /** @description At least one named Asset changed its library metadata basis after the page was read. No Asset moved; each pointer names the offending items[i] so the client can refresh and retry. */
    AssetMoveConflictProblem: {
      /** @constant */
      type: "urn:docfabric:problem:resource-conflict";
      /** @constant */
      title: "Resource changed";
      /** @constant */
      status: 412;
      /** @constant */
      code: "RESOURCE_CONFLICT";
      traceId: components["schemas"]["Id"];
      errors: components["schemas"]["InputIssue"][];
    };
    AssetFolderConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"]
      | components["schemas"]["AssetFolderNameProblem"];
    AssetFolderDeletionProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["AssetFolderNotEmptyProblem"];
    AssetMoveProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    /** @description Complete replacement content appended as the next immutable version; library metadata is unchanged */
    ReplaceAsset: {
      mediaType: components["schemas"]["MediaType"];
      content: components["schemas"]["Base64Content"];
      validation?: components["schemas"]["AssetUploadValidation"];
    };
    /** @description At least one of rename (name) or library default AltText change; identity, owner Project and versions are immutable here */
    UpdateAsset: {
      name?: components["schemas"]["Name"];
      defaultAltText?: components["schemas"]["AltText"];
    };
    AssetList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["Asset"][];
      total?: number;
    };
    /**
     * @description Field used to sort Project Asset query results (`name`, `byteSize`, `addedAt`, or `updatedAt`).
     * @default updatedAt
     * @enum {string}
     */
    AssetQuerySort: "name" | "byteSize" | "addedAt" | "updatedAt";
    /**
     * @description Sort direction (`asc` or `desc`) for Project Asset queries.
     * @enum {string}
     */
    AssetQueryDirection: "asc" | "desc";
    AssetQueryItem: {
      assetId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      defaultAltText: components["schemas"]["AltText"];
      /**
       * Format: date-time
       * @description Creation time of version 1.
       */
      addedAt: string;
      currentVersion: components["schemas"]["AssetCurrentVersionSummary"];
      /** @description Opaque library metadata basis of this Asset. Resend the exact value in moveAssets for this assetId; a concurrent rename, AltText edit, replacement or move rotates it and makes the move a 409 conflict. */
      metadataVersion: string;
      /** @description Current primary folder, or null for "未分组". A folder organizes library metadata only. */
      folderId: components["schemas"]["Id"] | null;
      /** @description Name of folderId at query time, so a cross-folder result can show and open its location; null exactly when folderId is null. */
      folderName: components["schemas"]["AssetFolderName"] | null;
    };
    AssetCurrentVersionSummary: {
      image: components["schemas"]["AssetImageInfo"];
      version: components["schemas"]["AssetVersionNumber"];
      mediaType: components["schemas"]["MediaType"];
      byteSize: number;
      /**
       * Format: date-time
       * @description Creation time of this version, used by the updatedAt sort.
       */
      createdAt: string;
    };
    AssetQueryPage: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["AssetQueryItem"][];
      total?: number;
    };
    AssetCleanupCommand: {
      /** @enum {string} */
      action: "confirm" | "cancel" | "retry";
    };
    AssetCleanupCandidate: {
      assetId: components["schemas"]["Id"];
      name: string;
      /** @enum {string} */
      state: "pending" | "reclaiming" | "deleted" | "skipped" | "failed";
    };
    AssetCleanupJob: {
      jobId: components["schemas"]["Id"];
      /** @enum {string} */
      state:
        | "scanning"
        | "awaiting_confirmation"
        | "running"
        | "completed"
        | "failed"
        | "cancelled";
      scannedCount: number;
      candidateCount: number;
      deletedCount: number;
      skippedCount: number;
      failedCount: number;
      candidates: components["schemas"]["AssetCleanupCandidate"][];
      nextAfter: components["schemas"]["Id"] | null;
    };
    AssetVersionList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["AssetVersion"][];
      total?: number;
    };
    EditorialAction: {
      /** @enum {string} */
      action: "submit" | "approve" | "return" | "archive";
      revision: components["schemas"]["NullableRevisionNumber"];
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
      reason?: string;
      /** @description Optional reviewer assignment on submit only; must hold approve permission for the document or the transaction rolls back with 422 */
      reviewerUserId?: components["schemas"]["NullableId"];
    } & (unknown & unknown & unknown);
    EditorialDecision: {
      sequence: components["schemas"]["RevisionNumber"];
      /** @enum {string} */
      action: "submit" | "approve" | "return" | "archive" | "assign_reviewer";
      revision: components["schemas"]["NullableRevisionNumber"];
      actorId: components["schemas"]["Id"];
      actorDisplayName?: string | null;
      /** @description Historical assigned reviewer recorded by submit or assign_reviewer decisions */
      reviewerUserId?: components["schemas"]["NullableId"];
      reason: string | null;
      /** Format: date-time */
      createdAt: string;
    };
    /** @description Exact Locale editorial context. Write If-Match ETags are bound to stable editorial state (editorial_version, editorialState, reviewRevision, approvedRevision, assignedReviewerUserId and decisions) and explicitly exclude unresolvedAnnotationCount, unresolvedAnnotationPolicy and live display names so annotation or policy changes never break an edit lock. */
    Editorial: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      /** @enum {string} */
      editorialState: "draft" | "in_review" | "approved" | "archived";
      reviewRevision: components["schemas"]["NullableRevisionNumber"];
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      decisions: components["schemas"]["EditorialDecision"][];
      assignedReviewerUserId?: components["schemas"]["NullableId"];
      assignedReviewerDisplayName?: string | null;
      assignedAt?: string | null;
      unresolvedAnnotationCount?: number;
      unresolvedAnnotationPolicy?: components["schemas"]["UnresolvedAnnotationPolicy"];
    };
    EditorialProblem: {
      /** @constant */
      type: "urn:docfabric:problem:editorial-conflict";
      /** @constant */
      title: "Editorial context changed";
      /** @constant */
      status: 409;
      /** @constant */
      code: "EDITORIAL_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    RevisionList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["RevisionListItem"][];
      total?: number;
    };
    ConflictContext: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
      latestWorkingCopy: components["schemas"]["WorkingCopy"];
      latestETag: components["schemas"]["StrongETag"];
      approvedBase: components["schemas"]["Revision"] | null;
      comparable: boolean;
    };
    InputIssue: {
      pointer: string;
      /** @enum {string} */
      code:
        | "required"
        | "invalid"
        | "inconsistent"
        | "slug_taken"
        | "asset_unavailable"
        | "asset_metadata_changed"
        | "unsupported_media_type"
        | "media_type_mismatch"
        | "content_corrupt"
        | "invalid_url"
        | "ssrf_blocked"
        | "fetch_failed"
        | "file_too_large";
    };
    /** @description Generic stable problem+json envelope used by P7-T008/P7-T009 state conflicts whose exact code is part of the description. */
    Problem: {
      type: string;
      title: string;
      status: number;
      code: string;
      traceId: components["schemas"]["Id"];
    };
    TooManyAttemptsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:too-many-attempts";
      /** @constant */
      title: "Too many login attempts";
      /** @constant */
      status: 429;
      /** @constant */
      code: "TOO_MANY_ATTEMPTS";
      traceId: components["schemas"]["Id"];
    };
    UnauthenticatedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:unauthenticated";
      /** @constant */
      title: "Authentication required";
      /** @constant */
      status: 401;
      /** @constant */
      code: "UNAUTHENTICATED";
      traceId: components["schemas"]["Id"];
    };
    /** @description Action denied. P7-T008 adds PASSWORD_CHANGE_REQUIRED for a temporary password session; the envelope shape is unchanged. */
    ForbiddenProblem: {
      type: string;
      title: string;
      /** @constant */
      status: 403;
      code: string;
      traceId: components["schemas"]["Id"];
    };
    NotFoundProblem: {
      /** @constant */
      type: "urn:docfabric:problem:not-found";
      /** @constant */
      title: "Resource unavailable";
      /** @constant */
      status: 404;
      /** @constant */
      code: "NOT_FOUND";
      traceId: components["schemas"]["Id"];
    };
    InvalidProblem: {
      /** @constant */
      type: "urn:docfabric:problem:validation-failed";
      /** @constant */
      title: "Invalid input";
      /** @constant */
      status: 422;
      /** @constant */
      code: "VALIDATION_FAILED";
      traceId: components["schemas"]["Id"];
      errors: components["schemas"]["InputIssue"][];
    };
    PublicationCandidateProblem:
      | components["schemas"]["InvalidProblem"]
      | components["schemas"]["PublicationReferenceProblem"];
    /** @description Blocking document references in the proposed Site closure. The generic errors pointer does not locate or count unreadable sources. Only visible occurrences appear in referenceDiagnostics and only those occurrences affect truncation. */
    PublicationReferenceProblem: {
      /** @constant */
      type: "urn:docfabric:problem:validation-failed";
      /** @constant */
      title: "Invalid input";
      /** @constant */
      status: 422;
      /** @constant */
      code: "VALIDATION_FAILED";
      traceId: components["schemas"]["Id"];
      errors: components["schemas"]["InputIssue"][];
      referenceDiagnostics: components["schemas"]["PublicationReferenceDiagnostic"][];
      diagnosticsTruncated: boolean;
    };
    PublicationReferenceDiagnostic: {
      /** @enum {string} */
      sourceKind: "document" | "faq" | "snippet";
      sourceId: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      actualLocale: components["schemas"]["Locale"];
      targetLocale: components["schemas"]["Locale"];
      blockId: components["schemas"]["Id"];
      /** @description RFC 6901 pointer to the KDoc node or first mark of an occurrence in the exact source revision. */
      pointer: string;
      /** @description Present for an inline link; blockId identifies its source text block. */
      occurrenceId?: components["schemas"]["Id"];
      /**
       * @description Build-time resolution kind. document_link covers an inline documentLink occurrence that did not produce a route binding; excerpt covers a documentRef block whose frozen excerpt is unavailable or carries a published-content advisory.
       * @enum {string}
       */
      referenceKind?: "document_link" | "excerpt";
      /** @enum {string} */
      reason:
        | "target_unavailable"
        | "source_excluded"
        | "locale_hidden"
        | "target_unapproved"
        | "target_archived"
        | "anchor_missing"
        | "excerpt_outside_sources"
        | "excerpt_scope_restricted"
        | "excerpt_unavailable"
        | "excerpt_binding_unsupported"
        | "excerpt_audience_risk";
      /** @description Present only when the caller can read the target Document. */
      targetDocumentId?: components["schemas"]["Id"];
      /** @description Target document title when readable by the caller; null when reason is target_unavailable. */
      targetTitle?: string | null;
      /** @description Source document, FAQ question, or snippet display name. */
      sourceTitle?: string | null;
      /** @description Plain-text excerpt of the source block when target is readable; null when reason is target_unavailable. */
      blockExcerpt?: string | null;
    };
    PreconditionRequiredProblem: {
      /** @constant */
      type: "urn:docfabric:problem:precondition-required";
      /** @constant */
      title: "If-Match required";
      /** @constant */
      status: 428;
      /** @constant */
      code: "PRECONDITION_REQUIRED";
      traceId: components["schemas"]["Id"];
    };
    MalformedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:malformed-request";
      /** @constant */
      title: "Malformed request";
      /** @constant */
      status: 400;
      /** @constant */
      code: "MALFORMED_REQUEST";
      traceId: components["schemas"]["Id"];
    };
    CursorProblem: {
      /** @constant */
      type: "urn:docfabric:problem:invalid-cursor";
      /** @constant */
      title: "Cursor unavailable";
      /** @constant */
      status: 400;
      /** @constant */
      code: "INVALID_CURSOR";
      traceId: components["schemas"]["Id"];
    };
    ArchivedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:archived";
      /** @constant */
      title: "Resource is archived";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ARCHIVED";
      traceId: components["schemas"]["Id"];
    };
    ResourcePreconditionProblem: {
      /** @constant */
      type: "urn:docfabric:problem:resource-conflict";
      /** @constant */
      title: "Resource changed";
      /** @constant */
      status: 412;
      /** @constant */
      code: "RESOURCE_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    KeyReusedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:idempotency-key-reused";
      /** @constant */
      title: "Key already used for another request";
      /** @constant */
      status: 409;
      /** @constant */
      code: "IDEMPOTENCY_KEY_REUSED";
      traceId: components["schemas"]["Id"];
    };
    KeyPendingProblem: {
      /** @constant */
      type: "urn:docfabric:problem:idempotency-in-progress";
      /** @constant */
      title: "Request in progress";
      /** @constant */
      status: 409;
      /** @constant */
      code: "IDEMPOTENCY_IN_PROGRESS";
      traceId: components["schemas"]["Id"];
    };
    StorageUnavailableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:storage-unavailable";
      /** @constant */
      title: "Object storage unavailable";
      /** @constant */
      status: 503;
      /** @constant */
      code: "STORAGE_UNAVAILABLE";
      traceId: components["schemas"]["Id"];
    };
    DocumentConflict: {
      /** @constant */
      type: "urn:docfabric:problem:document-conflict";
      /** @constant */
      title: "Document changed";
      /** @constant */
      status: 409;
      /** @constant */
      code: "DOCUMENT_CONFLICT";
      traceId: components["schemas"]["Id"];
      conflict: components["schemas"]["ConflictContext"];
    };
    DocumentPrecondition: {
      /** @constant */
      type: "urn:docfabric:problem:document-conflict";
      /** @constant */
      title: "Document changed";
      /** @constant */
      status: 412;
      /** @constant */
      code: "DOCUMENT_CONFLICT";
      traceId: components["schemas"]["Id"];
      conflict: components["schemas"]["ConflictContext"];
    };
    BadRequestProblem:
      | components["schemas"]["MalformedProblem"]
      | components["schemas"]["CursorProblem"]
      | components["schemas"]["RedirectNotAllowedProblem"]
      | components["schemas"]["OidcStateProblem"];
    IdempotencyProblem:
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    CreationProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    RevisionProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"]
      | components["schemas"]["DocumentConflict"];
    DocumentWriteProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["DocumentConflict"];
    FolderNotEmptyProblem: {
      /** @constant */
      type: "urn:docfabric:problem:folder-not-empty";
      /** @constant */
      title: "Folder is not empty";
      /** @constant */
      status: 409;
      /** @constant */
      code: "FOLDER_NOT_EMPTY";
      traceId: components["schemas"]["Id"];
    };
    NodeInUseProblem: {
      /** @constant */
      type: "urn:docfabric:problem:node-in-use";
      /** @constant */
      title: "Node is referenced by a Site configuration";
      /** @constant */
      status: 409;
      /** @constant */
      code: "NODE_IN_USE";
      traceId: components["schemas"]["Id"];
      /** @description Active Site references blocking non-forced deletion */
      bindings?: components["schemas"]["SiteDeletionBinding"][];
    };
    VariantAlreadyExistsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:variant-already-exists";
      /** @constant */
      title: "Locale variant already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "VARIANT_ALREADY_EXISTS";
      traceId: components["schemas"]["Id"];
    };
    SpaceFolderDeleteProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["FolderNotEmptyProblem"]
      | components["schemas"]["NodeInUseProblem"];
    DocumentVariantCreateProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"]
      | components["schemas"]["VariantAlreadyExistsProblem"];
    Snippet: {
      snippetId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      name: string;
      lifecycle: components["schemas"]["Lifecycle"];
      authorization: components["schemas"]["AuthorizationContext"];
      referenceCount?: number;
      latestRevision?: number;
      approvedRevision?: number;
      hasUnapprovedChanges?: boolean;
      locales?: components["schemas"]["Locale"][];
    };
    SnippetDraft: {
      snippetId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      workingCopyVersion: string;
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      body: components["schemas"]["EditorialKDoc"];
    };
    CreateSnippet: {
      name: string;
      locale: components["schemas"]["Locale"];
      body: components["schemas"]["EditorialKDoc"];
    };
    SaveSnippetDraft: {
      body: components["schemas"]["EditorialKDoc"];
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
    };
    SnippetRevision: {
      snippetId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      revision: components["schemas"]["RevisionNumber"];
      body: components["schemas"]["EditorialKDoc"];
      /** Format: date-time */
      approvedAt: string | null;
      approvedBy: components["schemas"]["NullableId"];
      /** Format: date-time */
      createdAt: string;
    } & unknown;
    SnippetReference: {
      snippetId: components["schemas"]["Id"];
      snippetRevision: components["schemas"]["RevisionNumber"];
      documentId: components["schemas"]["Id"];
      documentTitle?: string | null;
      locale: components["schemas"]["Locale"];
      /** @enum {string} */
      source: "working_copy" | "revision";
      revision: components["schemas"]["NullableRevisionNumber"];
      blockId: components["schemas"]["Id"];
      blockExcerpt?: string | null;
      pointer: string;
    } & unknown;
    ApproveSnippetRevision: {
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
    };
    SnippetRevisionListItem: {
      snippetId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      revision: components["schemas"]["RevisionNumber"];
      body?: components["schemas"]["EditorialKDoc"];
      /** Format: date-time */
      approvedAt: string | null;
      approvedBy: components["schemas"]["NullableId"];
      /** Format: date-time */
      createdAt: string;
    } & unknown;
    SnippetList: {
      items: components["schemas"]["Snippet"][];
      nextCursor: string | null;
      total?: number;
    };
    SnippetRevisionList: {
      items: components["schemas"]["SnippetRevisionListItem"][];
      nextCursor: string | null;
      total?: number;
    };
    SnippetReferenceList: {
      items: components["schemas"]["SnippetReference"][];
      nextCursor: string | null;
      total?: number;
    };
    SnippetProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EditorialProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    SiteDraft: {
      name: string;
      description: string;
      basePath: string;
      canonicalUrl: string;
      defaultLocale: components["schemas"]["Locale"];
      enabledLocales: components["schemas"]["Locale"][];
      /** @enum {string} */
      missingLocalePolicy: "hide" | "fallback";
      fallbackLocale: components["schemas"]["Locale"] | null;
      /** @enum {string} */
      accessMode: "public" | "restricted";
      themePreset: string;
    };
    Site: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      ownerUserId: components["schemas"]["Id"];
      ownerDisplayName?: string | null;
      lifecycle: components["schemas"]["Lifecycle"];
      servingState: components["schemas"]["ServingState"];
      currentPublicationId: components["schemas"]["NullableId"];
      currentSnapshotNo?: number | null;
      slug?: components["schemas"]["SiteSlug"];
      primaryEntrypoint?: components["schemas"]["SiteEntrypointSummary"] | null;
      /** @description Read-only derived platform address (the Site's single managed_default row); null when the Site has no usable managed runtime. Never an input field. */
      defaultEntrypoint?: components["schemas"]["SiteEntrypointSummary"] | null;
      servingReady?: boolean;
      draft: components["schemas"]["SiteDraft"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    CreateSite: {
      name: string;
      /** @enum {string} */
      template:
        | "help-center"
        | "developer-portal"
        | "internal-knowledge"
        | "partner-portal"
        | "blank";
      ownerUserId: components["schemas"]["Id"];
    };
    UpdateSite: {
      ownerUserId: components["schemas"]["Id"];
    };
    SiteAudienceExposure: {
      documentId?: components["schemas"]["Id"];
      faqId?: components["schemas"]["Id"];
      title: string;
      audience: components["schemas"]["Audience"];
    } & (
      | {
          documentId: components["schemas"]["Id"];
          faqId?: unknown;
        }
      | {
          faqId: components["schemas"]["Id"];
          documentId?: unknown;
        }
    );
    SiteAudienceCoverage: {
      documentId?: components["schemas"]["Id"];
      faqId?: components["schemas"]["Id"];
      audience: components["schemas"]["Audience"];
    } & (
      | {
          documentId: components["schemas"]["Id"];
          faqId?: unknown;
        }
      | {
          faqId: components["schemas"]["Id"];
          documentId?: unknown;
        }
    );
    SiteAudienceConfirmation: {
      confirmedByUserId: components["schemas"]["Id"];
      confirmedByDisplayName?: string | null;
      /** Format: date-time */
      confirmedAt: string;
      covered: components["schemas"]["SiteAudienceCoverage"][];
    };
    SiteAudienceConfirmationRecord: {
      siteId: components["schemas"]["Id"];
      confirmedByUserId: components["schemas"]["Id"];
      confirmedByDisplayName?: string | null;
      /** Format: date-time */
      confirmedAt: string;
      covered: components["schemas"]["SiteAudienceCoverage"][];
    };
    /** @description Classification exposure report for the frozen rule that Audience is a label, never an ACL or authentication. flagged lists the exact (documentId, audience) pairs an anonymous public site would publish right now; it is empty unless the draft access mode is public. stale reports that a stored confirmation no longer covers every flagged pair; the snapshot gate enforces this under the Site lock regardless of this advisory read. */
    SiteAudienceRisk: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      /** @enum {string} */
      accessMode: "public" | "restricted";
      flagged: components["schemas"]["SiteAudienceExposure"][];
      stale: boolean;
      confirmation: components["schemas"]["SiteAudienceConfirmation"] | null;
    };
    /** @description The administrator attests exactly the flagged (documentId, audience) pairs they saw; the server requires set equality with the recomputed exposure under the Site lock, so a stale view is rejected instead of silently authorizing more content. */
    ConfirmSiteAudienceRisk: {
      covered: components["schemas"]["SiteAudienceCoverage"][];
    };
    SitePins: {
      projectId: components["schemas"]["Id"];
      siteIds: components["schemas"]["Id"][];
    };
    ReplaceSitePins: {
      siteIds: components["schemas"]["Id"][];
    };
    SiteListItem: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      ownerUserId: components["schemas"]["Id"];
      ownerDisplayName?: string | null;
      lifecycle: components["schemas"]["Lifecycle"];
      servingState: components["schemas"]["ServingState"];
      currentPublicationId: components["schemas"]["NullableId"];
      currentSnapshotNo?: number | null;
      slug?: components["schemas"]["SiteSlug"];
      primaryEntrypoint?: components["schemas"]["SiteEntrypointSummary"] | null;
      /** @description Read-only derived platform address (the Site's single managed_default row); null when the Site has no usable managed runtime. Never an input field. */
      defaultEntrypoint?: components["schemas"]["SiteEntrypointSummary"] | null;
      servingReady?: boolean;
      draft?: components["schemas"]["SiteDraft"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    SiteList: {
      items: components["schemas"]["SiteListItem"][];
      nextCursor: string | null;
      total?: number;
    };
    CreateSitePublication: Record<string, never>;
    PublicationSnapshotSummary: {
      rawReferences: number;
      dedupedCandidates: number;
      visible: number;
      fallback: number;
      hidden: number;
      hiddenMissingLocale: number;
      hiddenNoApprovedRevision: number;
      excludedArchivedVariant: number;
      archivedSpaces: number;
      navDroppedPages: number;
      navigationTrees: number;
      snippets: number;
      assets: number;
      faqs?: components["schemas"]["PublicationSnapshotFaqSummary"];
      apis?: components["schemas"]["PublicationSnapshotApiSummary"];
      documentLinks?: components["schemas"]["PublicationDocumentLinkSummary"];
      excerpts?: components["schemas"]["PublicationExcerptSummary"];
    };
    /** @description Build-time documentLink resolution counts for one snapshot. textOnly counts occurrences that degraded to the author's text because the target was outside this Publication's visible set or an anchor was absent; anchorMissing counts the absent-anchor subset. */
    PublicationDocumentLinkSummary: {
      resolved: number;
      textOnly: number;
      anchorMissing: number;
    };
    /** @description Build-time documentRef excerpt counts for one snapshot. total = available + unavailable + bindingUnsupported + scopeRestricted; outsideSources and audienceRisk are advisory subsets of available. */
    PublicationExcerptSummary: {
      total: number;
      available: number;
      unavailable: number;
      bindingUnsupported: number;
      scopeRestricted: number;
      outsideSources: number;
      audienceRisk: number;
    };
    PublicationSnapshotApiSummary: {
      definitions: number;
      published: number;
      noUsableRevision: number;
      excludedInvalidRevision: number;
      excludedMissingRevision: number;
      archivedDefinitions: components["schemas"]["Id"][];
      entries: number;
    };
    PublicationSnapshotFaqSummary: {
      rawReferences: number;
      dedupedCandidates: number;
      visible: number;
      fallback: number;
      hidden: number;
      hiddenMissingLocale: number;
      hiddenNoApprovedRevision: number;
      excludedArchivedVariant: number;
      archivedCategories: components["schemas"]["Id"][];
    };
    PublicationSnapshot: {
      publicationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      snapshotNo?: number;
      createdByUserId: components["schemas"]["Id"];
      /** Format: date-time */
      createdAt: string;
      summary: components["schemas"]["PublicationSnapshotSummary"];
    };
    PublicationSnapshotDetail: {
      publicationId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      snapshotNo?: number;
      createdByUserId: components["schemas"]["Id"];
      /** Format: date-time */
      createdAt: string;
      summary: components["schemas"]["PublicationSnapshotSummary"];
      effectiveTheme: components["schemas"]["ThemeTokenSet"];
      /** @description Publication Manifest V1, V2, or V3 document. Its closed shape is the frozen packages/publication-schema contract validated by the Ajv snapshot-integrity chain; this API envelope carries it verbatim instead of duplicating the schema. New snapshots are V3 and carry top-level excerpts without productVersion. */
      manifest: Record<string, never>;
      /** @description Build-time document link and excerpt resolution findings for this exact snapshot, with masked target visibility. Publisher-only read model; never part of the reader artifact. */
      referenceDiagnostics?: components["schemas"]["PublicationReferenceDiagnostic"][];
      diagnosticsTruncated?: boolean;
    };
    PublicationList: {
      items: components["schemas"]["PublicationSnapshot"][];
      nextCursor: string | null;
      total?: number;
    };
    /** @description Anonymous reader envelope of the exact activation head. The manifest is carried verbatim; the frozen packages/publication-schema contracts remain its only formal shape (V1/V2 for historical snapshots, V3 for new snapshots without productVersion). effectiveTheme is the publication row's full eight-token theme (the manifest theme subset alone cannot rebuild it). */
    PublicSitePublication: {
      siteId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      buildId: components["schemas"]["Id"];
      /** @description Publication Manifest V1, V2, or V3 document. Its closed shape is the frozen packages/publication-schema contract validated by the Ajv snapshot-integrity chain; this API envelope carries it verbatim instead of duplicating the schema. V2/V3 add top-level excerpts frozen from documentRef targets; V3 retires productVersion. */
      manifest: Record<string, never>;
      effectiveTheme: components["schemas"]["ThemeTokenSet"];
    };
    /** @description Exact approved target block frozen into a Publication V2 excerpt. Presentational only, with no route or access claim. */
    PublicationExcerptTarget: {
      documentId: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      locale: {
        target: components["schemas"]["Locale"];
        actual: components["schemas"]["Locale"];
        fallback: boolean;
      };
      title: string;
      blockId: components["schemas"]["Id"];
      content: Record<string, never>[];
    };
    /** @description One top-level Publication V2 excerpt keyed by the source documentRef block and its source target locale. available false carries no target identity, title, revision or hidden count. */
    PublicationExcerpt: {
      sourceBlockId: components["schemas"]["Id"];
      /** @description Target locale of the source document entry that owns the documentRef. New snapshots always set it so one block can be frozen once per published locale; historical single-locale fixtures may omit it. */
      sourceLocale?: components["schemas"]["Locale"];
      available: boolean;
      target?: components["schemas"]["PublicationExcerptTarget"];
    };
    /** @description One manifest-pinned resource of the activation head artifact, served anonymously with its verified digest; readers decode content and re-check sha256 before use. */
    PublicationResourceContent: {
      siteId: components["schemas"]["Id"];
      publicationId: components["schemas"]["Id"];
      buildId: components["schemas"]["Id"];
      path: string;
      mediaType: components["schemas"]["MediaType"];
      byteSize: number;
      sha256: components["schemas"]["Sha256"];
      content: components["schemas"]["Base64Content"];
    };
    SiteSource: {
      /** @enum {string} */
      kind: "space" | "subtree" | "faq_category" | "api_definition";
      label: string;
      spaceId: components["schemas"]["Id"] | null;
      rootNodeId: components["schemas"]["NullableId"];
      categoryId?: components["schemas"]["NullableId"];
      apiDefinitionId?: components["schemas"]["NullableId"];
    } & (unknown & unknown & unknown & unknown);
    SiteSources: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      sources: components["schemas"]["SiteSource"][];
    };
    ReplaceSiteSources: {
      sources: components["schemas"]["SiteSource"][];
    };
    SiteSourceResolutionEntry: {
      /** @enum {string} */
      kind: "space" | "subtree" | "faq_category" | "api_definition";
      label: string;
      spaceId: components["schemas"]["Id"] | null;
      rootNodeId: components["schemas"]["NullableId"];
      categoryId?: components["schemas"]["NullableId"];
      apiDefinitionId?: components["schemas"]["NullableId"];
      candidates: number;
      archivedSpace: boolean;
      archivedCategory?: boolean;
      api?: components["schemas"]["SiteSourceApiEntry"] | null;
    };
    SiteSourceApiEntry: {
      definitionRevision: number | null;
      apiVersion: string | null;
      validationState: ("valid" | "warning" | "invalid") | null;
      archivedDefinition: boolean;
      noUsableRevision: boolean;
      excludedReason:
        | ("archived_definition" | "missing_revision" | "invalid_revision")
        | null;
    };
    LocaleResolution: {
      target: components["schemas"]["Locale"];
      usable: number;
      fallback: number;
      hiddenMissingLocale: number;
      hiddenNoApprovedRevision: number;
      excludedArchivedVariant: number;
    };
    SiteSourceResolution: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      defaultLocale: components["schemas"]["Locale"];
      fallbackLocale: components["schemas"]["Locale"] | null;
      /** @enum {string} */
      missingLocalePolicy: "hide" | "fallback";
      rawReferences: number;
      dedupedCandidates: number;
      archivedSpaces: components["schemas"]["Id"][];
      sources: components["schemas"]["SiteSourceResolutionEntry"][];
      locales: components["schemas"]["LocaleResolution"][];
      faq?: components["schemas"]["SiteSourceFaqResolution"];
      apis: components["schemas"]["SiteSourceApiResolution"];
    };
    SiteSourceApiResolution: {
      definitions: number;
      candidates: number;
      noUsableRevision: number;
      excludedInvalidRevision: number;
      excludedMissingRevision: number;
      archivedDefinitions: components["schemas"]["Id"][];
      publishedRevisions: number;
    };
    SiteSourceFaqResolution: {
      rawReferences: number;
      dedupedCandidates: number;
      visible: number;
      fallback: number;
      hidden: number;
      hiddenMissingLocale: number;
      hiddenNoApprovedRevision: number;
      excludedArchivedVariant: number;
      archivedCategories: components["schemas"]["Id"][];
    };
    NavigationRoute: string;
    /**
     * @description Reason why a navigation item cannot be published for the requested Locale (`missing_approved_translation`, `no_approved_revision`, or `archived_variant`).
     * @enum {string}
     */
    NavigationUnusableReason:
      | "missing_approved_translation"
      | "no_approved_revision"
      | "archived_variant";
    SiteNavigationNode: {
      /** @enum {string} */
      kind: "group" | "page" | "subtree";
      nodeId: components["schemas"]["Id"];
      label: string;
      labels?: {
        [key: string]: string;
      };
      route: components["schemas"]["NavigationRoute"];
      children: components["schemas"]["SiteNavigationNode"][] | null;
      documentId: components["schemas"]["NullableId"];
      spaceId: components["schemas"]["NullableId"];
      rootNodeId: components["schemas"]["NullableId"];
    } & (unknown & unknown & unknown);
    ReplaceSiteNavigation: {
      nodes: components["schemas"]["SiteNavigationNode"][];
    };
    SiteNavigation: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      /** @description Effective runtime site navigation node limit configured by DOCFABRIC_SITE_NAVIGATION_MAX_NODES. */
      maxNodes?: number;
      nodes: components["schemas"]["SiteNavigationNode"][];
    };
    ResolvedNavigationNode: {
      /** @enum {string} */
      kind: "group" | "page" | "subtree";
      nodeId: components["schemas"]["Id"];
      label: string;
      labels?: {
        [key: string]: string;
      };
      route: components["schemas"]["NavigationRoute"];
      children: components["schemas"]["ResolvedNavigationNode"][] | null;
      documentId: components["schemas"]["NullableId"];
      spaceId: components["schemas"]["NullableId"];
      rootNodeId: components["schemas"]["NullableId"];
      /** @enum {string} */
      state: "ok" | "archived_space" | "outside_sources" | "missing_node";
      publishable: boolean;
      fallback: boolean;
      unusableReason: components["schemas"]["NavigationUnusableReason"] | null;
      generatedCount: number;
      publishableCount: number;
    };
    NavigationRouteConflict: {
      route: components["schemas"]["NavigationRoute"];
      nodeIds: components["schemas"]["Id"][];
    };
    NavigationLostSource: {
      nodeId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      rootNodeId: components["schemas"]["NullableId"];
      /** @enum {string} */
      reason: "archived_space" | "outside_sources" | "missing_node";
    };
    NavigationAvailableDocument: {
      slug?: components["schemas"]["ContentSlug"];
      documentId: components["schemas"]["Id"];
      label: string;
      publishable: boolean;
      fallback: boolean;
      unusableReason: components["schemas"]["NavigationUnusableReason"] | null;
    };
    NavigationAvailableEntry: {
      /** @enum {string} */
      kind: "space" | "subtree";
      label: string;
      spaceId: components["schemas"]["Id"];
      rootNodeId: components["schemas"]["NullableId"];
      archivedSpace: boolean;
      documents: components["schemas"]["NavigationAvailableDocument"][];
    };
    SiteNavigationResolution: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      defaultLocale: components["schemas"]["Locale"];
      fallbackLocale: components["schemas"]["Locale"] | null;
      /** @enum {string} */
      missingLocalePolicy: "hide" | "fallback";
      /** @description Effective runtime site navigation node limit configured by DOCFABRIC_SITE_NAVIGATION_MAX_NODES. */
      maxNodes?: number;
      nodes: components["schemas"]["ResolvedNavigationNode"][];
      conflicts: components["schemas"]["NavigationRouteConflict"][];
      lostSources: components["schemas"]["NavigationLostSource"][];
      archivedSpaces: components["schemas"]["Id"][];
      available: components["schemas"]["NavigationAvailableEntry"][];
    };
    ThemeColor: string;
    /**
     * @description Semantic theme color token identifier used in reader site theme presets and overrides.
     * @enum {string}
     */
    ThemeTokenKey:
      | "brandPrimary"
      | "pageBackground"
      | "bodyText"
      | "bodyLink"
      | "sidebarBackground"
      | "mutedText"
      | "borderDivider"
      | "containerBackground";
    ThemeTokenOverrides: {
      brandPrimary: components["schemas"]["ThemeColor"] | null;
      pageBackground: components["schemas"]["ThemeColor"] | null;
      bodyText: components["schemas"]["ThemeColor"] | null;
      bodyLink: components["schemas"]["ThemeColor"] | null;
      sidebarBackground: components["schemas"]["ThemeColor"] | null;
      mutedText: components["schemas"]["ThemeColor"] | null;
      borderDivider: components["schemas"]["ThemeColor"] | null;
      containerBackground: components["schemas"]["ThemeColor"] | null;
    };
    ThemeTokenSet: {
      brandPrimary: components["schemas"]["ThemeColor"];
      pageBackground: components["schemas"]["ThemeColor"];
      bodyText: components["schemas"]["ThemeColor"];
      bodyLink: components["schemas"]["ThemeColor"];
      sidebarBackground: components["schemas"]["ThemeColor"];
      mutedText: components["schemas"]["ThemeColor"];
      borderDivider: components["schemas"]["ThemeColor"];
      containerBackground: components["schemas"]["ThemeColor"];
    };
    /**
     * @description Default reader color scheme preference (`light`, `dark`, or `system`).
     * @enum {string}
     */
    SiteColorMode: "light" | "dark" | "system";
    /**
     * @description Reader site landing route mode (`portal` home page or `first-doc` redirect).
     * @enum {string}
     */
    SiteHomeMode: "portal" | "first-doc";
    /**
     * @description Reader article column width preset (`standard` or `wide`).
     * @enum {string}
     */
    SiteContentWidth: "standard" | "wide";
    SiteAppearanceLink: {
      label: string;
      url: string;
    };
    SiteAppearanceAnnouncement: {
      enabled: boolean;
      text: string;
      linkLabel?: string | null;
      linkUrl?: string | null;
    };
    SiteAppearanceHero: {
      title?: string | null;
      subtitle?: string | null;
      cliCommand?: string | null;
      quickTopics?: components["schemas"]["SiteAppearanceLink"][];
    };
    SiteAppearanceFooterColumn: {
      title: string;
      links: components["schemas"]["SiteAppearanceLink"][];
    };
    SiteAppearanceFooter: {
      copyright?: string | null;
      columns?: components["schemas"]["SiteAppearanceFooterColumn"][];
    };
    SiteAppearance: {
      colorMode: components["schemas"]["SiteColorMode"];
      homeMode: components["schemas"]["SiteHomeMode"];
      contentWidth: components["schemas"]["SiteContentWidth"];
      brandSubtitle?: string | null;
      logoAssetId?: components["schemas"]["NullableId"];
      darkLogoAssetId?: components["schemas"]["NullableId"];
      faviconAssetId?: components["schemas"]["NullableId"];
      announcement?: components["schemas"]["SiteAppearanceAnnouncement"] | null;
      hero?: components["schemas"]["SiteAppearanceHero"] | null;
      headerLinks?: components["schemas"]["SiteAppearanceLink"][];
      footer?: components["schemas"]["SiteAppearanceFooter"] | null;
    };
    ReplaceSiteTheme: {
      presetKey?: string;
      overrides?: components["schemas"]["ThemeTokenOverrides"];
      appearance?: components["schemas"]["SiteAppearance"];
    };
    SiteTheme: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      presetKey?: string;
      overrides: components["schemas"]["ThemeTokenOverrides"];
      appearance?: components["schemas"]["SiteAppearance"];
    };
    ThemePreset: {
      key: string;
      label: string;
      description?: string;
      recognized: boolean;
      tokens: components["schemas"]["ThemeTokenSet"];
      lightTokens?: components["schemas"]["ThemeTokenSet"];
      darkTokens?: components["schemas"]["ThemeTokenSet"];
      recommendedHomeMode?: components["schemas"]["SiteHomeMode"];
      recommendedWidth?: components["schemas"]["SiteContentWidth"];
    };
    /**
     * @description WCAG contrast check verdict (`ok`, `warn`, or `fail`) for a foreground/background token pair.
     * @enum {string}
     */
    ThemeContrastLevel: "ok" | "warn" | "fail";
    ThemeContrastCheck: {
      foreground: components["schemas"]["ThemeTokenKey"];
      background: components["schemas"]["ThemeTokenKey"];
      ratio: number;
      level: components["schemas"]["ThemeContrastLevel"];
    };
    SiteThemeResolution: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      preset: components["schemas"]["ThemePreset"];
      overrides: components["schemas"]["ThemeTokenOverrides"];
      effectiveTokens: components["schemas"]["ThemeTokenSet"];
      darkTokens?: components["schemas"]["ThemeTokenSet"];
      appearance?: components["schemas"]["SiteAppearance"];
      contrast: components["schemas"]["ThemeContrastCheck"][];
      activePublicationId: components["schemas"]["NullableId"];
      activeSnapshotNo?: number | null;
      activeTokens: components["schemas"]["ThemeTokenSet"] | null;
      activeAppearance?: components["schemas"]["SiteAppearance"] | null;
    };
    SearchUnavailableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:search-unavailable";
      /** @constant */
      title: "Search service unavailable";
      /** @constant */
      status: 503;
      /** @constant */
      code: "SEARCH_UNAVAILABLE";
      traceId: components["schemas"]["Id"];
    };
    ProjectSearchHighlights: {
      title: string;
      bodyText: string;
    };
    /** @description One admin search hit. Document and FAQ hits carry locale and editorial state; API definition hits are locale-neutral and carry exact definition revision metadata instead. API definitions are Project-owned, so an api_contract hit has no spaceId, documentId, faqId, audience, ownerUserId or editorialState. */
    ProjectSearchHit: {
      /** @description Logical projection identity. Documents use adm:<projectId>:<documentId>:<locale>; FAQs use admf:<projectId>:<faqId>:<locale>; API definitions use the locale-neutral adma:<projectId>:<apiDefinitionId> family. */
      documentKey: string;
      /** @description Engine primary key; the canonical length-prefixed encoding of documentKey (adm-… for documents, admf-… for FAQs, adma-… for API definitions). */
      indexId: string;
      /** @enum {string} */
      kind: "document" | "faq" | "api_contract" | "snippet";
      projectId: components["schemas"]["Id"];
      spaceId?: components["schemas"]["Id"];
      spaceName?: string | null;
      documentId?: components["schemas"]["Id"];
      faqId?: components["schemas"]["Id"];
      apiDefinitionId?: components["schemas"]["Id"];
      apiDefinitionName?: string | null;
      /** @description FAQ-only: active Project category memberships carried by the admin projection. */
      faqCategoryIds?: components["schemas"]["Id"][];
      /** @description FAQ-only: human-readable Project category names hydrated by Core. */
      faqCategoryNames?: string[];
      locale?: components["schemas"]["Locale"];
      /** @enum {string} */
      editorialState?: "draft" | "in_review" | "approved" | "archived";
      title: string;
      bodySnippet: string;
      highlights: components["schemas"]["ProjectSearchHighlights"];
      workingCopyVersion?: string;
      approvedRevision?: components["schemas"]["NullableRevisionNumber"];
      reviewRevision?: components["schemas"]["NullableRevisionNumber"];
      audience?: components["schemas"]["Audience"];
      ownerUserId?: components["schemas"]["NullableId"];
      definitionRevision?: components["schemas"]["NullableRevisionNumber"];
      apiVersion?: string;
      openapiVersion?: string;
      /**
       * @description API-only: definition lifecycle. Archived definitions remain in the admin index because it covers every editorial state.
       * @enum {string}
       */
      lifecycle?: "active" | "archived";
      /**
       * @description API-only: the latest revision's import-time validation result. An invalid revision is never persisted, so this describes the exact indexed revision.
       * @enum {string}
       */
      validationState?: "valid" | "warning" | "invalid";
      /** Format: date-time */
      updatedAt: string;
      blockId?: components["schemas"]["Id"];
      headingPath?: string[];
    } & (unknown & unknown & unknown & unknown);
    ProjectSearchFacets: {
      kinds: {
        [key: string]: number;
      };
      editorialStates: {
        [key: string]: number;
      };
      locales: {
        [key: string]: number;
      };
      spaces: {
        [key: string]: number;
      };
    };
    ProjectSearchResult: {
      total: number;
      offset: number;
      limit: number;
      items: components["schemas"]["ProjectSearchHit"][];
      facets: components["schemas"]["ProjectSearchFacets"];
      searchMode?: components["schemas"]["SearchMode"];
    };
    /** @description Highlight snippets with <mark> tags; only these two tags are ever engine-inserted and clients must escape everything else before rendering. */
    SiteSearchHighlights: {
      title: string;
      bodyText: string;
    };
    /** @description One reader search hit of the current active publication. Derived from the closed reader projection document; it carries no siteId/publicationId/engine key and no editorial state. localeFallback=true means the hit is served from a fallback locale and must never be presented as translated. Document hits carry documentId; FAQ hits carry faqId; API definition hits carry apiDefinitionId, use revision as the exact published DefinitionRevision and use the frozen manifest route. */
    SiteSearchHit: {
      documentId?: components["schemas"]["Id"];
      faqId?: components["schemas"]["Id"];
      apiDefinitionId?: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      /**
       * @description The reader projection types of the current active publication: documents, FAQs and API definitions.
       * @enum {string}
       */
      kind: "document" | "faq" | "api_contract";
      locale: components["schemas"]["Locale"];
      actualLocale: components["schemas"]["Locale"];
      localeFallback: boolean;
      title: string;
      bodySnippet: string;
      highlights: components["schemas"]["SiteSearchHighlights"];
      route: components["schemas"]["NavigationRoute"];
      audience: components["schemas"]["Audience"];
      blockId?: components["schemas"]["Id"];
      headingPath?: string[];
    } & (unknown & unknown & unknown);
    /** @description Facet counts over the exact queried publication family. kinds carries document, faq and api_contract; locales carries the target locales present in the family; faqCategories carries opaque cat- filter keys derived from the Publication-selected FAQ categories inside the same frozen payloads. */
    SiteSearchFacets: {
      kinds: {
        [key: string]: number;
      };
      locales: {
        [key: string]: number;
      };
      faqCategories?: {
        [key: string]: number;
      };
    };
    /** @description Anonymous reader search result page over the exact current publication family of one Site. Denial never reaches this shape: unauthorized or unknown contexts answer the same 404 as the public reader reads, with no counts. */
    SiteSearchResult: {
      total: number;
      offset: number;
      limit: number;
      items: components["schemas"]["SiteSearchHit"][];
      facets: components["schemas"]["SiteSearchFacets"];
      searchMode?: components["schemas"]["SearchMode"];
    };
    /** @description Server current mutable value. workingCopyVersion is an opaque concurrency basis, not a content Revision or approval number. approvedRevision is the exact comparison basis for this FAQ/Locale (nullable); the server returns current context after each successful save. ETag is the quoted workingCopyVersion; any representation/context change rotates it. Same approval does not imply unchanged WorkingCopy. */
    FaqWorkingCopy: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      workingCopyVersion: components["schemas"]["VersionToken"];
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      question: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      answer: components["schemas"]["EditorialKDoc"];
    };
    /** @description Full content replacement for the path FAQ and query Locale. Client retains its unsaved input, faqId/locale and approved basis on any failure. Expected approval basis identifies comparison context and is never a substitute for the independently checked WorkingCopy version. If-Match replaces the former expectedWorkingCopyVersion body field. */
    FaqSaveWorkingCopy: {
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
      question: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      answer: components["schemas"]["EditorialKDoc"];
    };
    /** @description Immutable content snapshot at faqId/locale/revision. Review and approval decisions bind this exact tuple separately. Neither current WorkingCopy nor Site Active pointer can replace it. Body, metadata and fixed Snippet revisions remain immutable. */
    FaqRevision: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      revision: components["schemas"]["RevisionNumber"];
      sourceWorkingCopyVersion: components["schemas"]["VersionToken"];
      question: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      answer: components["schemas"]["EditorialKDoc"];
    };
    /** @description Immutable content snapshot summary or full snapshot in FaqRevisionList (answer omitted when includeBody=false). */
    FaqRevisionListItem: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      revision: components["schemas"]["RevisionNumber"];
      sourceWorkingCopyVersion: components["schemas"]["VersionToken"];
      question: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      answer?: components["schemas"]["EditorialKDoc"];
    };
    FaqRevisionList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["FaqRevisionListItem"][];
      total?: number;
    };
    FaqEditorial: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      /** @enum {string} */
      editorialState: "draft" | "in_review" | "approved" | "archived";
      reviewRevision: components["schemas"]["NullableRevisionNumber"];
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      decisions: components["schemas"]["EditorialDecision"][];
    };
    FaqConflictContext: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      expectedApprovedRevision: components["schemas"]["NullableRevisionNumber"];
      latestWorkingCopy: components["schemas"]["FaqWorkingCopy"];
      latestETag: components["schemas"]["StrongETag"];
      approvedBase: components["schemas"]["FaqRevision"] | null;
      comparable: boolean;
    };
    FaqConflict: {
      /** @constant */
      type: "urn:docfabric:problem:faq-conflict";
      /** @constant */
      title: "FAQ changed";
      /** @constant */
      status: 409;
      /** @constant */
      code: "FAQ_CONFLICT";
      traceId: components["schemas"]["Id"];
      conflict: components["schemas"]["FaqConflictContext"];
    };
    FaqPrecondition: {
      /** @constant */
      type: "urn:docfabric:problem:faq-conflict";
      /** @constant */
      title: "FAQ changed";
      /** @constant */
      status: 412;
      /** @constant */
      code: "FAQ_CONFLICT";
      traceId: components["schemas"]["Id"];
      conflict: components["schemas"]["FaqConflictContext"];
    };
    Faq: {
      faqId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      locales: components["schemas"]["Locale"][];
      authorization: components["schemas"]["AuthorizationContext"];
      /** @description Active ordinary category memberships in (sortOrder, name, categoryId) order. Additive optional field; zero items is the explicit uncategorized state and never a Primary category. */
      categories?: components["schemas"]["FaqCategorySummary"][];
      /** @description Additive optional read-only per-Locale editorial summary in Locale order (same identity, never a duplicate FAQ). Each entry mirrors the per-Locale WorkingCopy question and editorial pointers; consumers must not infer a published, indexed or site-usage state from it. */
      variants?: components["schemas"]["FaqVariantSummary"][];
      /** @description Soft-deleted locale variants available for restore/purge while the FAQ remains active. */
      deletedVariants?: components["schemas"]["DeletedFaqVariantSummary"][];
    };
    /** @description One FAQ Locale variant summary derived from faq_variants and the current WorkingCopy question. editorialState is display only; an open review binds the exact reviewRevision and never follows the WorkingCopy. No owner, publication or index state exists on the FAQ contract. */
    FaqVariantSummary: {
      locale: components["schemas"]["Locale"];
      question: components["schemas"]["Name"];
      /** @enum {string} */
      editorialState: "draft" | "in_review" | "approved" | "archived";
      approvedRevision: components["schemas"]["NullableRevisionNumber"];
      /** @description Exact immutable target of an open review for this Locale; never follows WorkingCopy. */
      reviewRevision: components["schemas"]["NullableRevisionNumber"];
      audience?: components["schemas"]["Audience"];
    };
    /** @description Project-owned FAQ organization metadata. Never a Collection, ACL, Publication selector or permission boundary. */
    FaqCategorySummary: {
      categoryId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      sortOrder: number;
    };
    /** @description One Project-owned ordinary FAQ category. lifecycle=archived is terminal, read-only and cannot receive memberships. */
    FaqCategory: {
      categoryId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      sortOrder: number;
      /** @enum {string} */
      lifecycle: "active" | "archived";
      authorization: components["schemas"]["AuthorizationContext"];
      faqCount?: number;
    };
    CreateFaqCategory: {
      name: components["schemas"]["Name"];
      sortOrder?: number;
    };
    UpdateFaqCategory: {
      name?: components["schemas"]["Name"];
      sortOrder?: number;
    };
    FaqCategoryList: {
      items: components["schemas"]["FaqCategory"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      total?: number;
    };
    /** @description Current ordinary memberships of one FAQ identity (0..N). version is an opaque concurrency basis; ETag is its quoted digest bound to the actor, role and complete representation. */
    FaqCategoryAssignments: {
      faqId: components["schemas"]["Id"];
      /** @description Ordered (sortOrder, name, categoryId); zero items means uncategorized. No Primary field exists. */
      categories: components["schemas"]["FaqCategorySummary"][];
      version: components["schemas"]["VersionToken"];
    };
    ReplaceFaqCategoryAssignments: {
      categoryIds: components["schemas"]["Id"][];
    };
    /** @description One documentRef occurrence resolved against the same Project. available and archived expose display metadata; unavailable and missing expose neither title, summary nor spaceId. Document editorial state does not gate this resolution. */
    FaqRelatedDocument: {
      referenceId: components["schemas"]["Id"];
      documentId: components["schemas"]["Id"];
      targetBlockId?: components["schemas"]["Id"] | null;
      /** @enum {string} */
      state: "available" | "archived" | "unavailable" | "missing";
      title?: components["schemas"]["Name"] | null;
      summary?: string;
      spaceId?: components["schemas"]["Id"] | null;
    };
    FaqRelatedDocuments: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      /** @enum {string} */
      source: "working_copy" | "revision";
      revision: components["schemas"]["NullableRevisionNumber"];
      items: components["schemas"]["FaqRelatedDocument"][];
    };
    CreateFaq: {
      locale: components["schemas"]["Locale"];
      question: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      answer: components["schemas"]["EditorialKDoc"];
    };
    CreateFaqLocale: {
      locale: components["schemas"]["Locale"];
      question: components["schemas"]["Name"];
      audience: components["schemas"]["Audience"];
      answer: components["schemas"]["EditorialKDoc"];
    };
    FaqList: {
      items: components["schemas"]["Faq"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      total?: number;
    };
    /** @description Project-unique, immutable API definition identifier. Never a Space id, route, Publication selector or editable display name. */
    ApiDefinitionSlug: string;
    /**
     * @description Lifecycle state of a Project-level API definition (`active` or `archived`).
     * @enum {string}
     */
    ApiDefinitionLifecycle: "active" | "archived";
    /**
     * @description Server-detected serialization format (`yaml` or `json`) of an imported OpenAPI document.
     * @enum {string}
     */
    ApiDefinitionSourceFormat: "yaml" | "json";
    ApiDefinitionStats: {
      operations: number;
      tags: number;
      schemas: number;
    };
    ApiDefinitionValidationDiagnostic: {
      /** @enum {string} */
      severity: "error" | "warning" | "suggestion";
      /** @description JSON Pointer or document location; never a hyperlink */
      path: string;
      message: string;
      /**
       * @description True only for findings that prevent a normalized snapshot; such a document can never be imported. P6-T002 additive field.
       * @default false
       */
      blocking: boolean;
      /** @description 1-based line in the original document; P6-T002 additive. */
      line?: number;
      /** @description 1-based column in the original document; P6-T002 additive. */
      column?: number;
    };
    /** @description Frozen validation result shape. P6-T002 computes it; reading it does not imply publication, approval or index availability. */
    ApiDefinitionValidation: {
      /** @enum {string} */
      state: "valid" | "warning" | "invalid";
      errorCount: number;
      warningCount: number;
      suggestionCount: number;
      diagnostics: components["schemas"]["ApiDefinitionValidationDiagnostic"][];
    };
    ApiDefinitionLatestRevision: {
      revision: components["schemas"]["RevisionNumber"];
      apiVersion: string;
      openapiVersion: string;
      sourceFormat: components["schemas"]["ApiDefinitionSourceFormat"];
      /** @enum {string} */
      validationState: "valid" | "warning" | "invalid";
      importedBy: components["schemas"]["Id"];
      /** Format: date-time */
      createdAt: string;
    };
    /** @description Project-level API identity. ownerUserId/ownerTeamId are mutable management metadata; they never enter an exact Revision, a derived contract or a publication payload. No spaceId, editorial state, publication state, indexed state or category ACL exists. */
    ApiDefinition: {
      apiDefinitionId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      slug: components["schemas"]["ApiDefinitionSlug"];
      name: components["schemas"]["Name"];
      description: string;
      lifecycle: components["schemas"]["ApiDefinitionLifecycle"];
      revisionCount: number;
      latestRevision:
        components["schemas"]["ApiDefinitionLatestRevision"] | null;
      ownerUserId: components["schemas"]["NullableId"];
      ownerTeamId: components["schemas"]["NullableId"];
      authorization: components["schemas"]["AuthorizationContext"];
      /** @description Present and true on restoreApiDefinition responses when the previous slug had been claimed while in trash and was reallocated */
      slugReallocated?: boolean;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    ApiDefinitionList: {
      items: components["schemas"]["ApiDefinition"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      total?: number;
    };
    CreateApiDefinition: {
      slug: components["schemas"]["ApiDefinitionSlug"];
      name: components["schemas"]["Name"];
      /** @default  */
      description: string;
      ownerUserId?: components["schemas"]["NullableId"];
      ownerTeamId?: components["schemas"]["NullableId"];
    };
    UpdateApiDefinition: {
      name?: components["schemas"]["Name"];
      description?: string;
      ownerUserId?: components["schemas"]["NullableId"];
      ownerTeamId?: components["schemas"]["NullableId"];
    };
    ApiDefinitionRevisionSummary: {
      apiDefinitionId: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      apiVersion: string;
      openapiVersion: string;
      sourceFormat: components["schemas"]["ApiDefinitionSourceFormat"];
      stats: components["schemas"]["ApiDefinitionStats"];
      /** @enum {string} */
      validationState: "valid" | "warning" | "invalid";
      byteSize: number;
      sha256: string;
      importedBy: components["schemas"]["Id"];
      /** Format: date-time */
      createdAt: string;
    };
    /** @description Exact immutable definition revision. It has no editorial approval, published flag or live pointer; P6-T005 pins the exact revision. */
    ApiDefinitionRevision: {
      apiDefinitionId: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      apiVersion: string;
      openapiVersion: string;
      sourceFormat: components["schemas"]["ApiDefinitionSourceFormat"];
      document: string;
      byteSize: number;
      sha256: string;
      stats: components["schemas"]["ApiDefinitionStats"];
      validation: components["schemas"]["ApiDefinitionValidation"];
      importedBy: components["schemas"]["Id"];
      /** Format: date-time */
      createdAt: string;
    };
    ApiDefinitionRevisionList: {
      items: components["schemas"]["ApiDefinitionRevisionSummary"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      total?: number;
    };
    /** @description Normalized OpenAPI tag group with optional Markdown description and operation count. */
    ApiContractTag: {
      name: string;
      description: string | null;
      operationCount: number;
    };
    /** @description Normalized JSON Schema validation and default constraints extracted from a schema, property, parameter, header, or `$ref` target. */
    ApiContractConstraints: {
      minLength: number | null;
      maxLength: number | null;
      minimum: number | null;
      maximum: number | null;
      pattern: string | null;
      default: string | null;
      minItems?: number | null;
      maxItems?: number | null;
      uniqueItems?: boolean | null;
      exclusiveMinimum?: number | null;
      exclusiveMaximum?: number | null;
      multipleOf?: number | null;
      const?: string | null;
    };
    /** @description Native example value extracted from the OpenAPI specification (object, array, string, number, integer, boolean, or null). */
    ApiContractExampleValue: unknown;
    /** @description Named OpenAPI `examples` entry with optional summary, Markdown description, and parsed value. */
    ApiContractNamedExample: {
      name: string;
      summary?: string | null;
      description?: string | null;
      value: components["schemas"]["ApiContractExampleValue"];
    };
    /**
     * @description Composition keyword (`oneOf`, `anyOf`, or `allOf`) preserved when normalizing schema branches.
     * @enum {string}
     */
    ApiContractVariantKind: "oneOf" | "anyOf" | "allOf";
    /** @description Normalized JSON Schema reference. A 3.1 type array containing "null" becomes type plus nullable=true; the string "null" is never a type. Unresolved references keep ref and type "unknown". */
    ApiContractTypeRef: {
      type: string;
      format: string | null;
      nullable: boolean;
      ref: string | null;
      items: components["schemas"]["ApiContractTypeRef"] | null;
      description?: string | null;
      enum?: string[];
      constraints?: components["schemas"]["ApiContractConstraints"];
      additionalProperties?: components["schemas"]["ApiContractTypeRef"] | null;
      required?: string[];
      properties?: components["schemas"]["ApiContractSchemaProperty"][];
      variantKind?: components["schemas"]["ApiContractVariantKind"] | null;
      variants?: components["schemas"]["ApiContractTypeRef"][];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description Normalized object property or inline branch property, including resolved `$ref` metadata, constraints, array `items`, dictionary `additionalProperties`, and cycle markers. */
    ApiContractSchemaProperty: {
      name: string;
      type: string;
      format: string | null;
      nullable: boolean;
      ref: string | null;
      required: boolean;
      readOnly: boolean;
      writeOnly?: boolean;
      deprecated: boolean;
      description: string | null;
      enum: string[];
      constraints: components["schemas"]["ApiContractConstraints"];
      cycle: boolean;
      items?: components["schemas"]["ApiContractTypeRef"] | null;
      additionalProperties?: components["schemas"]["ApiContractTypeRef"] | null;
      properties?: components["schemas"]["ApiContractSchemaProperty"][];
      variantKind?: components["schemas"]["ApiContractVariantKind"] | null;
      variants?: components["schemas"]["ApiContractTypeRef"][];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description Normalized top-level `components.schemas` entry. Preserves both object properties and non-object models (`enum`, scalar aliases, arrays, dictionaries, and `oneOf`/`anyOf`/`allOf` compositions). */
    ApiContractSchema: {
      name: string;
      type: string;
      format: string | null;
      nullable: boolean;
      description: string | null;
      deprecated: boolean;
      required: string[];
      properties: components["schemas"]["ApiContractSchemaProperty"][];
      allOf: string[];
      oneOf: string[];
      anyOf: string[];
      /** @description True when this schema reachably references itself. Cyclic property references are collapsed in the reader and never expanded infinitely. */
      cycle: boolean;
      enum?: string[];
      constraints?: components["schemas"]["ApiContractConstraints"];
      items?: components["schemas"]["ApiContractTypeRef"] | null;
      additionalProperties?: components["schemas"]["ApiContractTypeRef"] | null;
      variantKind?: components["schemas"]["ApiContractVariantKind"] | null;
      variants?: components["schemas"]["ApiContractTypeRef"][];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description Normalized operation or path-level parameter (`path`, `query`, `header`, or `cookie`) with resolved schema constraints and example. */
    ApiContractParameter: {
      name: string;
      /** @enum {string} */
      in: "path" | "query" | "header" | "cookie";
      required: boolean;
      deprecated: boolean;
      description: string | null;
      schema: components["schemas"]["ApiContractTypeRef"];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description Normalized per-media-type schema and native examples for a request body or response status. */
    ApiContractMediaType: {
      contentType: string;
      schema: components["schemas"]["ApiContractTypeRef"];
      example?: components["schemas"]["ApiContractExampleValue"];
      examples?: components["schemas"]["ApiContractNamedExample"][];
    };
    /** @description Normalized HTTP response header definition extracted from an OpenAPI response object. */
    ApiContractHeader: {
      name: string;
      required: boolean;
      deprecated: boolean;
      description: string | null;
      schema: components["schemas"]["ApiContractTypeRef"];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description Normalized operation request body with primary media schema, per-content-type schemas, and native example. */
    ApiContractRequestBody: {
      required: boolean;
      description: string | null;
      contentTypes: string[];
      schema: components["schemas"]["ApiContractTypeRef"];
      mediaTypes?: components["schemas"]["ApiContractMediaType"][];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description Normalized operation response status entry with media types, response headers, and native example. */
    ApiContractResponse: {
      status: string;
      description: string | null;
      contentTypes: string[];
      schema: components["schemas"]["ApiContractTypeRef"];
      mediaTypes?: components["schemas"]["ApiContractMediaType"][];
      headers?: components["schemas"]["ApiContractHeader"][];
      example?: components["schemas"]["ApiContractExampleValue"];
    };
    /** @description One security requirement object. Schemes inside this object are ANDed; sibling requirement objects are ORed. An empty object means anonymous. */
    ApiContractSecurityRequirement: {
      [key: string]: string[];
    };
    /** @description Normalized HTTP path operation or OpenAPI 3.1 webhook entry with parameters, body, responses, and security requirements. */
    ApiContractOperation: {
      method: string;
      path: string;
      operationId: string | null;
      summary: string | null;
      description: string | null;
      deprecated: boolean;
      tags: string[];
      parameters: components["schemas"]["ApiContractParameter"][];
      requestBody: components["schemas"]["ApiContractRequestBody"] | null;
      responses: components["schemas"]["ApiContractResponse"][];
      /** @description Null means the operation omitted security and inherits the root. An empty array is an explicit "no authentication" override. */
      security:
        components["schemas"]["ApiContractSecurityRequirement"][] | null;
      /** @description True when the operation declared security itself. */
      securityExplicit: boolean;
    };
    /** @description OAuth 2.0 scope name and optional description declared inside a security flow. */
    ApiContractSecurityScope: {
      name: string;
      description: string | null;
    };
    /** @description Normalized OAuth 2.0 flow configuration (`implicit`, `password`, `clientCredentials`, or `authorizationCode`). */
    ApiContractSecurityFlow: {
      /** @enum {string} */
      name: "implicit" | "password" | "clientCredentials" | "authorizationCode";
      authorizationUrl: string | null;
      tokenUrl: string | null;
      refreshUrl: string | null;
      scopes: components["schemas"]["ApiContractSecurityScope"][];
    };
    ApiContractSecurityScheme: {
      name: string;
      /**
       * @description Unknown is used only for a retained revision whose declared type is outside the OpenAPI set; the reader must not infer a scheme. P6-T004.
       * @enum {string}
       */
      type:
        | "http"
        | "apiKey"
        | "oauth2"
        | "openIdConnect"
        | "mutualTLS"
        | "unknown";
      description: string | null;
      deprecated: boolean;
      scheme: string | null;
      bearerFormat: string | null;
      in: ("query" | "header" | "cookie") | null;
      paramName: string | null;
      flows: components["schemas"]["ApiContractSecurityFlow"][];
      openIdConnectUrl: string | null;
    };
    /** @description Normalized OpenAPI `servers` entry providing a base URL and optional description. */
    ApiContractServer: {
      url: string;
      description: string | null;
    };
    /** @description Non-local or missing `$ref` recorded during normalization without failing contract reads. */
    ApiContractUnresolvedReference: {
      path: string;
      ref: string;
    };
    /** @description Derived read-only view of one exact revision. It is never persisted, published, indexed or used as a runtime authentication promise, and it has no Publication, approval or WorkingCopy fields. P6-T004. */
    ApiDefinitionContract: {
      apiDefinitionId: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      apiVersion: string;
      openapiVersion: string;
      tags: components["schemas"]["ApiContractTag"][];
      operations: components["schemas"]["ApiContractOperation"][];
      schemas: components["schemas"]["ApiContractSchema"][];
      securitySchemes: components["schemas"]["ApiContractSecurityScheme"][];
      security: components["schemas"]["ApiContractSecurityRequirement"][];
      servers: components["schemas"]["ApiContractServer"][];
      unresolvedReferences: components["schemas"]["ApiContractUnresolvedReference"][];
    };
    /**
     * @description HTTP method supported by the authenticated admin Try-It proxy (`ADR-075`).
     * @enum {string}
     */
    ApiTryItMethod:
      "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
    /** @description Single HTTP header name/value pair sent or received by the Try-It proxy. */
    ApiTryItHeader: {
      name: string;
      value: string;
    };
    /**
     * @description Authenticated admin Try-It proxy request payload. Ephemeral and never persisted (`ADR-075`).
     * @example {
     *       "method": "GET",
     *       "url": "https://api.example.invalid/v1/projects",
     *       "headers": [
     *         {
     *           "name": "Accept",
     *           "value": "application/json"
     *         }
     *       ],
     *       "body": null
     *     }
     */
    ApiTryItRequest: {
      method: components["schemas"]["ApiTryItMethod"];
      url: string;
      headers?: components["schemas"]["ApiTryItHeader"][];
      body?: string | null;
    };
    /** @description Try-It proxy execution result encapsulating either the upstream HTTP response (with `bodyTruncated` flag above 512 KiB) or a structured transport/SSRF diagnostic (`diagnosticCode`). */
    ApiTryItResult: {
      apiDefinitionId: components["schemas"]["Id"];
      revision: components["schemas"]["RevisionNumber"];
      ok: boolean;
      method: components["schemas"]["ApiTryItMethod"];
      requestUrl: string;
      status: number | null;
      statusText: string | null;
      headers: components["schemas"]["ApiTryItHeader"][];
      body: string | null;
      bodyTruncated: boolean;
      latencyMs: number;
      diagnosticCode:
        | (
            | "SSRF_BLOCKED"
            | "TIMEOUT"
            | "REDIRECT_REJECTED"
            | "UPSTREAM_UNREACHABLE"
          )
        | null;
      errorMessage: string | null;
      /** Format: date-time */
      executedAt: string;
    };
    /** @description One OpenAPI 3.0.x/3.1.x document as UTF-8 text. sourceFormat is detected server-side, never asserted by the client. The document must be 1 to 8,388,608 bytes; an empty or oversized value is rejected with 422 before parsing. P6-T002. */
    ImportApiDefinitionRevision: {
      document: string;
    };
    /** @description Same single-document payload as import, assessed without writing any revision, event or audit row. P6-T002. */
    PreflightApiDefinitionRevision: {
      document: string;
    };
    /** @description Signed change in operations, tags, and schemas compared with the latest stored revision. */
    ApiDefinitionStatsDelta: {
      operations: number;
      tags: number;
      schemas: number;
    };
    /** @description Latest stored revision versus the candidate. Fields are null when no revision exists or the candidate cannot be normalized. P6-T002. */
    ApiDefinitionImportComparison: {
      baseRevision: components["schemas"]["RevisionNumber"] | null;
      baseApiVersion: string | null;
      baseStats: components["schemas"]["ApiDefinitionStats"] | null;
      statsDelta: components["schemas"]["ApiDefinitionStatsDelta"] | null;
    };
    /** @description Read-only pre-parse assessment. canImport is false only when blocking findings exist; non-blocking invalid documents remain importable as retained invalid revisions. P6-T002. */
    ApiDefinitionImportPreflight: {
      sourceFormat: components["schemas"]["ApiDefinitionSourceFormat"];
      byteSize: number;
      sha256: string;
      apiVersion: string | null;
      openapiVersion: string | null;
      stats: components["schemas"]["ApiDefinitionStats"] | null;
      validation: components["schemas"]["ApiDefinitionValidation"];
      blocking: number;
      canImport: boolean;
      nextRevision: components["schemas"]["RevisionNumber"];
      comparison: components["schemas"]["ApiDefinitionImportComparison"];
    };
    ApiDefinitionImportBlockedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:api-definition-import-blocked";
      /** @constant */
      title: "API definition import blocked";
      /** @constant */
      status: 422;
      /** @constant */
      code: "API_DEFINITION_IMPORT_BLOCKED";
      traceId: components["schemas"]["Id"];
      validation: components["schemas"]["ApiDefinitionValidation"];
    };
    ApiDefinitionSlugProblem: {
      /** @constant */
      type: "urn:docfabric:problem:api-definition-slug-exists";
      /** @constant */
      title: "API definition slug already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "API_DEFINITION_SLUG_EXISTS";
      traceId: components["schemas"]["Id"];
    };
    ApiDefinitionHasRevisionsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:api-definition-has-revisions";
      /** @constant */
      title: "API definition has revisions";
      /** @constant */
      status: 409;
      /** @constant */
      code: "API_DEFINITION_HAS_REVISIONS";
      traceId: components["schemas"]["Id"];
    };
    AbsoluteUrl: string;
    OrganizationIdentityProvider: {
      organizationId: components["schemas"]["Id"];
      issuer: string;
      clientId: string;
      hasClientSecret: boolean;
      callbackUrl: components["schemas"]["AbsoluteUrl"];
      allowedReturnUrls: components["schemas"]["AbsoluteUrl"][];
      enabled: boolean;
    };
    IdentityProviderWrite: {
      issuer: string;
      clientId: string;
      /** @description Write-only; omitted on update keeps the stored secret and is never returned. */
      clientSecret?: string;
      callbackUrl: components["schemas"]["AbsoluteUrl"];
      allowedReturnUrls: components["schemas"]["AbsoluteUrl"][];
      enabled: boolean;
    };
    IdentityProviderAccountBinding: {
      subject: string;
    };
    IdentityProviderAccount: {
      userId: components["schemas"]["Id"];
      displayName: string;
      subject: string;
      /** Format: date-time */
      linkedAt: string;
    };
    IdentityProviderAccountList: {
      items: components["schemas"]["IdentityProviderAccount"][];
      nextCursor: null | components["schemas"]["CursorToken"];
      total?: number;
    };
    /** @description Exactly one of username or email identifies the global account. Sending both or neither is invalid (/email). The password bound is checked by the password policy at runtime. */
    PasswordLoginRequest: {
      username?: components["schemas"]["Username"];
      email?: string;
      password: string;
      organizationId?: components["schemas"]["Id"];
    };
    PasswordLoginResult: {
      /** @enum {string} */
      status: "authenticated" | "organization_selection_required";
      session?: components["schemas"]["AuthSession"];
      /** @description Single-use, five-minute Organization selection token. */
      selectionToken?: string;
      organizations?: components["schemas"]["AuthOrganization"][];
    };
    SelectLoginOrganizationRequest: {
      selectionToken: string;
      organizationId: components["schemas"]["Id"];
    };
    SwitchAuthOrganizationRequest: {
      organizationId: components["schemas"]["Id"];
    };
    ChangePasswordRequest: {
      currentPassword: string;
      newPassword: string;
    };
    OrganizationProfile: {
      organizationId: components["schemas"]["Id"];
      name: components["schemas"]["Name"];
      description: components["schemas"]["OrganizationDescription"];
      authorization: {
        principalId: components["schemas"]["Id"];
        role: components["schemas"]["PermissionRole"];
      };
    };
    /** @description Plain text. Whitespace-only input is saved as an empty string. Render as text. */
    OrganizationDescription: string;
    UpdateOrganizationProfile: {
      /** @description Trimmed by Core and must be nonblank. May be shared by multiple Organizations. */
      name?: string;
      description?: components["schemas"]["OrganizationDescription"];
    };
    AuthOrganization: {
      organizationId: components["schemas"]["Id"];
      name: string;
      /** @description Organization back-office role; never a Project role. */
      role: components["schemas"]["PermissionRole"];
      /** @description The Organization of the current session or scoped token. */
      current: boolean;
    };
    AuthOrganizationList: {
      items: components["schemas"]["AuthOrganization"][];
    };
    AuthSession: {
      principalId: components["schemas"]["Id"];
      displayName: string;
      email?: string;
      username?: components["schemas"]["Username"];
      organizationId: components["schemas"]["Id"];
      organizationName?: string;
      /** @description Organization role of the current session. */
      role?: components["schemas"]["PermissionRole"];
      /** @enum {string} */
      authMethod?: "oidc" | "password";
      mustChangePassword?: boolean;
      /** Format: date-time */
      expiresAt: string;
    };
    ResetOrganizationMemberPasswordRequest: {
      /** @description Optional administrator-supplied temporary password. When omitted the server generates one and returns it once. */
      password?: string;
    };
    ResetOrganizationMemberPasswordResult: {
      /** @description Present only when the server generated the password. */
      temporaryPassword?: string;
      mustChangePassword: boolean;
    };
    /**
     * @description Organization API token permission scope (`read_only` rejects mutations and Try-It proxy requests).
     * @enum {string}
     */
    ApiTokenAccessScope: "read_only" | "read_write";
    OrganizationApiToken: {
      tokenId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      userId: components["schemas"]["Id"];
      userDisplayName: string;
      name: string;
      prefix: string;
      accessScope: components["schemas"]["ApiTokenAccessScope"];
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      expiresAt: string;
      revokedAt?: string | null;
    };
    OrganizationApiTokenList: {
      nextCursor: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["OrganizationApiToken"][];
      total?: number;
    };
    CreateOrganizationApiToken: {
      name: string;
      userId: components["schemas"]["Id"];
      expiresInDays: number;
      accessScope?: components["schemas"]["ApiTokenAccessScope"];
    };
    OrganizationApiTokenSecret: {
      /** @description Raw Bearer token; returned only once at creation. */
      token: string;
      apiToken: components["schemas"]["OrganizationApiToken"];
    };
    RedirectNotAllowedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:redirect-uri-not-allowed";
      /** @constant */
      title: "Return address not allowed";
      /** @constant */
      status: 400;
      /** @constant */
      code: "REDIRECT_URI_NOT_ALLOWED";
      traceId: components["schemas"]["Id"];
    };
    OidcStateProblem: {
      /** @constant */
      type: "urn:docfabric:problem:oidc-state-invalid";
      /** @constant */
      title: "Login state invalid";
      /** @constant */
      status: 400;
      /** @constant */
      code: "OIDC_STATE_INVALID";
      traceId: components["schemas"]["Id"];
    };
    IdentityProviderExistsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:identity-provider-exists";
      /** @constant */
      title: "Identity provider already configured";
      /** @constant */
      status: 409;
      /** @constant */
      code: "IDENTITY_PROVIDER_EXISTS";
      traceId: components["schemas"]["Id"];
    };
    IdentityProviderHasAccountsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:identity-provider-has-accounts";
      /** @constant */
      title: "Identity provider has linked accounts";
      /** @constant */
      status: 409;
      /** @constant */
      code: "IDENTITY_PROVIDER_HAS_ACCOUNTS";
      traceId: components["schemas"]["Id"];
    };
    IdentityProviderDisabledProblem: {
      /** @constant */
      type: "urn:docfabric:problem:identity-provider-disabled";
      /** @constant */
      title: "Identity provider disabled";
      /** @constant */
      status: 409;
      /** @constant */
      code: "IDENTITY_PROVIDER_DISABLED";
      traceId: components["schemas"]["Id"];
    };
    SubjectAlreadyLinkedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:subject-already-linked";
      /** @constant */
      title: "Subject already linked";
      /** @constant */
      status: 409;
      /** @constant */
      code: "SUBJECT_ALREADY_LINKED";
      traceId: components["schemas"]["Id"];
    };
    AccountNotLinkedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:account-not-linked";
      /** @constant */
      title: "Account not linked";
      /** @constant */
      status: 403;
      /** @constant */
      code: "ACCOUNT_NOT_LINKED";
      traceId: components["schemas"]["Id"];
    };
    OrganizationAccessDeniedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:organization-access-denied";
      /** @constant */
      title: "Organization access denied";
      /** @constant */
      status: 403;
      /** @constant */
      code: "ORGANIZATION_ACCESS_DENIED";
      traceId: components["schemas"]["Id"];
    };
    OidcTokenInvalidProblem: {
      /** @constant */
      type: "urn:docfabric:problem:oidc-token-invalid";
      /** @constant */
      title: "Identity assertion rejected";
      /** @constant */
      status: 403;
      /** @constant */
      code: "OIDC_TOKEN_INVALID";
      traceId: components["schemas"]["Id"];
    };
    IdentityConflictProblem:
      | components["schemas"]["IdentityProviderExistsProblem"]
      | components["schemas"]["IdentityProviderHasAccountsProblem"]
      | components["schemas"]["IdentityProviderDisabledProblem"]
      | components["schemas"]["SubjectAlreadyLinkedProblem"];
    IdentityRejectedProblem:
      | components["schemas"]["AccountNotLinkedProblem"]
      | components["schemas"]["OrganizationAccessDeniedProblem"]
      | components["schemas"]["OidcTokenInvalidProblem"];
    /** @description Publication V1 reader route shape (location.pathname). */
    ReaderAnalyticsRoute: string;
    /** @description Anonymous reader-generated session value. Core only stores a Site+UTC-day scoped hash; this value is never logged or persisted. */
    ReaderAnalyticsSession: string;
    ReaderAnalyticsPageView: {
      route: components["schemas"]["ReaderAnalyticsRoute"];
      anonymousSessionId: components["schemas"]["ReaderAnalyticsSession"];
    };
    ReaderAnalyticsFeedback: {
      route: components["schemas"]["ReaderAnalyticsRoute"];
      /**
       * @description The reader's current helpful choice for this route and UTC day.
       * @enum {string}
       */
      vote: "helpful" | "not_helpful";
      anonymousSessionId: components["schemas"]["ReaderAnalyticsSession"];
    };
    ProjectAnalytics: {
      sites: components["schemas"]["AnalyticsSiteOption"][];
      report: components["schemas"]["AnalyticsSiteReport"] | null;
    };
    AnalyticsSiteOption: {
      siteId: components["schemas"]["Id"];
      name: string;
    };
    AnalyticsSiteReport: {
      siteId: components["schemas"]["Id"];
      /** Format: date */
      startDate: string;
      /** Format: date */
      endDate: string;
      /** @enum {string} */
      timeZone: "UTC";
      totals: components["schemas"]["AnalyticsTotals"];
      daily: components["schemas"]["AnalyticsDay"][];
      topContent: components["schemas"]["AnalyticsTopContent"][];
      failedQueries: components["schemas"]["AnalyticsFailedQuery"][];
      /**
       * Format: date-time
       * @description Exact rolling 90-day cutoff for query text. The list is also bounded by the selected date range.
       */
      queryDetailsSince: string;
    };
    AnalyticsTotals: {
      pageViews: components["schemas"]["AnalyticsCount"];
      /** @description Sum of daily UV. The same session on different UTC days contributes once per day. */
      visitorDays: components["schemas"]["AnalyticsCount"];
      searches: components["schemas"]["AnalyticsCount"];
      zeroResults: components["schemas"]["AnalyticsCount"];
      zeroResultRate: components["schemas"]["AnalyticsRate"];
      helpfulVotes: components["schemas"]["AnalyticsCount"];
      totalVotes: components["schemas"]["AnalyticsCount"];
      helpfulRate: components["schemas"]["AnalyticsRate"];
    };
    AnalyticsDay: {
      /** Format: date */
      date: string;
      pageViews: components["schemas"]["AnalyticsCount"];
      uniqueVisitors: components["schemas"]["AnalyticsCount"];
      searches: components["schemas"]["AnalyticsCount"];
      zeroResults: components["schemas"]["AnalyticsCount"];
      helpfulVotes: components["schemas"]["AnalyticsCount"];
      totalVotes: components["schemas"]["AnalyticsCount"];
    };
    AnalyticsTopContent: {
      route: components["schemas"]["ReaderAnalyticsRoute"];
      title: string;
      /** @enum {string} */
      kind: "document" | "faq" | "api";
      pageViews: components["schemas"]["AnalyticsCount"];
      helpfulVotes: components["schemas"]["AnalyticsCount"];
      totalVotes: components["schemas"]["AnalyticsCount"];
      helpfulRate: components["schemas"]["AnalyticsRate"];
    };
    AnalyticsFailedQuery: {
      query: string;
      searches: components["schemas"]["AnalyticsCount"];
      zeroResults: components["schemas"]["AnalyticsCount"];
      zeroResultRate: components["schemas"]["AnalyticsRate"];
    };
    /** Format: int64 */
    AnalyticsCount: number;
    /**
     * Format: double
     * @description Fraction between zero and one. Null when its denominator is zero.
     */
    AnalyticsRate: number | null;
    /** @description Deduplicated reader feedback for one route. helpfulRate is null when totalVotes is zero; it must never be rendered as 0%. */
    ReaderFeedbackTally: {
      route: components["schemas"]["ReaderAnalyticsRoute"];
      helpfulVotes: number;
      totalVotes: number;
      helpfulRate: number | null;
    };
    AnalyticsUnavailableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:analytics-unavailable";
      /** @constant */
      title: "Analytics service unavailable";
      /** @constant */
      status: 503;
      /** @constant */
      code: "ANALYTICS_UNAVAILABLE";
      traceId: components["schemas"]["Id"];
    };
    SiteSlug: string;
    /**
     * @description Deployment architecture of a Site runtime (`managed_multi_site` or `external_static`).
     * @enum {string}
     */
    SiteRuntimeKind: "managed_multi_site" | "external_static";
    /**
     * @description How a managed multi-site runtime routes Sites (`path` prefix or `subdomain` host).
     * @enum {string}
     */
    SiteRuntimeRoutingMode: "path" | "subdomain";
    /**
     * @description Operational state of a Site runtime (`active` or `disabled`).
     * @enum {string}
     */
    SiteRuntimeState: "active" | "disabled";
    /**
     * @description Classification of a Site entrypoint (`managed_default`, `custom_domain`, or `external`).
     * @enum {string}
     */
    SiteEntrypointKind: "managed_default" | "custom_domain" | "external";
    /**
     * @description Public URL scheme (`http` or `https`) served by a Site entrypoint.
     * @enum {string}
     */
    SiteEntrypointScheme: "http" | "https";
    /**
     * @description Lifecycle state of a Site entrypoint (`active`, `revoked`, or `released`).
     * @enum {string}
     */
    SiteEntrypointState: "active" | "revoked" | "released";
    /**
     * @description Latest health probe verdict for a Site runtime (`healthy`, `unhealthy`, or `external`).
     * @enum {string}
     */
    SiteRuntimeHealthStatus: "healthy" | "unhealthy" | "external";
    SiteEntrypointSummary: {
      entrypointId: components["schemas"]["Id"];
      url: string;
      scheme: components["schemas"]["SiteEntrypointScheme"];
      host: string;
      basePath: string;
      kind: components["schemas"]["SiteEntrypointKind"];
      runtimeId: components["schemas"]["NullableId"];
      runtimeName: string | null;
      runtimeKind: components["schemas"]["SiteRuntimeKind"] | null;
      verified: boolean;
    };
    SiteRuntime: {
      runtimeId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      name: string;
      kind: components["schemas"]["SiteRuntimeKind"];
      publicBaseUrl: components["schemas"]["AbsoluteUrl"];
      routingMode: components["schemas"]["SiteRuntimeRoutingMode"];
      internalUrl: components["schemas"]["AbsoluteUrl"] | null;
      isDefault: boolean;
      state: components["schemas"]["SiteRuntimeState"];
      siteCount: number;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    SiteRuntimeList: {
      organizationId: components["schemas"]["Id"];
      items: components["schemas"]["SiteRuntime"][];
    };
    CreateSiteRuntime: {
      name: string;
      kind: components["schemas"]["SiteRuntimeKind"];
      publicBaseUrl: components["schemas"]["AbsoluteUrl"];
      routingMode?: components["schemas"]["SiteRuntimeRoutingMode"];
      internalUrl?: components["schemas"]["AbsoluteUrl"] | null;
      isDefault?: boolean;
    };
    UpdateSiteRuntime: {
      name?: string;
      publicBaseUrl?: components["schemas"]["AbsoluteUrl"];
      routingMode?: components["schemas"]["SiteRuntimeRoutingMode"];
      internalUrl?: components["schemas"]["AbsoluteUrl"] | null;
      isDefault?: boolean;
      state?: components["schemas"]["SiteRuntimeState"];
    };
    SiteRuntimeHealthResult: {
      runtimeId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      status: components["schemas"]["SiteRuntimeHealthStatus"];
      latencyMs: number | null;
      rendererMode: string | null;
      version: string | null;
      /** Format: date-time */
      checkedAt: string;
      diagnosticCode: string | null;
    };
    SiteEntrypoint: {
      entrypointId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      kind: components["schemas"]["SiteEntrypointKind"];
      scheme: components["schemas"]["SiteEntrypointScheme"];
      host: string;
      basePath: string;
      url: string;
      runtimeId: components["schemas"]["NullableId"];
      runtimeName: string | null;
      runtimeKind: components["schemas"]["SiteRuntimeKind"] | null;
      runtimeState: components["schemas"]["SiteRuntimeState"] | null;
      priority: number;
      verified: boolean;
      isPrimary: boolean;
      state: components["schemas"]["SiteEntrypointState"];
      verificationToken: string | null;
      /** Format: date-time */
      createdAt: string;
      verifiedAt: string | null;
      revokedAt: string | null;
      releasedAt: string | null;
    };
    SiteEntrypointList: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      siteSlug: components["schemas"]["SiteSlug"];
      items: components["schemas"]["SiteEntrypoint"][];
    };
    CreateSiteEntrypoint: {
      kind: components["schemas"]["SiteEntrypointKind"];
      runtimeId?: components["schemas"]["NullableId"];
      scheme?: components["schemas"]["SiteEntrypointScheme"];
      host?: string;
      basePath?: string;
      priority?: number;
      setAsPrimary?: boolean;
    };
    VerifySiteEntrypoint: {
      /** @enum {string} */
      mode: "manual_attest" | "http_challenge";
    };
    RevokeSiteEntrypoint: {
      /** @constant */
      confirmed: true;
    };
    /** @description Empty request object; the path identifies the Site and entrypoint. `custom_domain` and `external` rows always return to the unverified state, so no client-supplied field can skip re-verification. */
    RestoreSiteEntrypoint: Record<string, never>;
    /** @description Destructive confirmation for releasing a revoked entrypoint. The typed `confirmTarget` must equal the stored `host + basePath` exactly (just the host when `basePath` is empty), so freeing an address is never a one-click action. */
    ReleaseSiteEntrypoint: {
      /** @constant */
      confirmed: true;
      confirmTarget: string;
    };
    UpdateSiteSlug: {
      slug: components["schemas"]["SiteSlug"];
      /** @description Retired since 0.75.0: the platform address always follows the slug in place. Omit the field or send true; false is rejected with 422. */
      syncDefaultEntrypoint?: boolean;
    };
    SetSiteDefaultRuntime: {
      runtimeId: components["schemas"]["Id"];
    };
    RuntimeEntrypointResolution: {
      /** @constant */
      matched: true;
      entrypointId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      mountPrefix: string;
      servingState: components["schemas"]["ServingState"];
      /** @enum {string} */
      accessMode: "public" | "restricted";
      activePublicationId: components["schemas"]["NullableId"];
      activeBuildId: components["schemas"]["NullableId"];
      canonicalBaseUrl: string;
      readerQaEnabled?: boolean;
      distribution?: components["schemas"]["RuntimeSiteDistribution"];
      redirect?: components["schemas"]["RuntimeRedirectDirective"] | null;
    };
    DefaultRuntimeRequiredProblem: {
      /** @constant */
      type: "urn:docfabric:problem:default-runtime-required";
      /** @constant */
      title: "Default site runtime required";
      /** @constant */
      status: 409;
      /** @constant */
      code: "DEFAULT_RUNTIME_REQUIRED";
      traceId: components["schemas"]["Id"];
    };
    SiteRuntimeConflictProblem:
      | components["schemas"]["DefaultRuntimeRequiredProblem"]
      | components["schemas"]["EntrypointConflictProblem"];
    EntrypointConflictProblem: {
      /** @constant */
      type: "urn:docfabric:problem:entrypoint-conflict";
      /** @constant */
      title: "Site entrypoint already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ENTRYPOINT_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    EntrypointRevokedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:entrypoint-revoked";
      /** @constant */
      title: "Site entrypoint is revoked";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ENTRYPOINT_REVOKED";
      traceId: components["schemas"]["Id"];
    };
    EntrypointNotVerifiedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:entrypoint-not-verified";
      /** @constant */
      title: "Site entrypoint is not verified";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ENTRYPOINT_NOT_VERIFIED";
      traceId: components["schemas"]["Id"];
    };
    EntrypointReleasedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:entrypoint-released";
      /** @constant */
      title: "Site entrypoint is released";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ENTRYPOINT_RELEASED";
      traceId: components["schemas"]["Id"];
    };
    EntrypointNotRevokedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:entrypoint-not-revoked";
      /** @constant */
      title: "Site entrypoint is not revoked";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ENTRYPOINT_NOT_REVOKED";
      traceId: components["schemas"]["Id"];
    };
    SiteSlugExistsProblem: {
      /** @constant */
      type: "urn:docfabric:problem:site-slug-exists";
      /** @constant */
      title: "Site slug already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "SITE_SLUG_EXISTS";
      traceId: components["schemas"]["Id"];
    };
    EntrypointManagedDerivedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:entrypoint-managed-derived";
      /** @constant */
      title: "Managed default entrypoint is derived from the Site slug";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ENTRYPOINT_MANAGED_DERIVED";
      traceId: components["schemas"]["Id"];
    };
    SiteEntrypointCreateConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"]
      | components["schemas"]["EntrypointConflictProblem"]
      | components["schemas"]["EntrypointManagedDerivedProblem"];
    SiteEntrypointVerifyConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EntrypointRevokedProblem"]
      | components["schemas"]["EntrypointReleasedProblem"]
      | components["schemas"]["EntrypointManagedDerivedProblem"];
    SiteEntrypointPrimaryConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EntrypointRevokedProblem"]
      | components["schemas"]["EntrypointReleasedProblem"]
      | components["schemas"]["EntrypointNotVerifiedProblem"];
    SiteEntrypointRevokeConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EntrypointReleasedProblem"]
      | components["schemas"]["EntrypointManagedDerivedProblem"];
    SiteEntrypointRestoreConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EntrypointReleasedProblem"]
      | components["schemas"]["EntrypointManagedDerivedProblem"];
    SiteEntrypointReleaseConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EntrypointNotRevokedProblem"]
      | components["schemas"]["EntrypointManagedDerivedProblem"];
    SetSiteDefaultRuntimeConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["EntrypointConflictProblem"];
    SiteSlugConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["SiteSlugExistsProblem"]
      | components["schemas"]["EntrypointConflictProblem"];
    /**
     * @description Supported AI provider transport adapter (`openai_compatible`).
     * @enum {string}
     */
    AiProviderType: "openai_compatible";
    AiChatConfig: {
      providerType: components["schemas"]["AiProviderType"];
      baseUrl: components["schemas"]["AbsoluteUrl"];
      model: string;
      hasApiKey: boolean;
      temperature?: number | null;
      maxOutputTokens?: number | null;
    };
    AiChatConfigWrite: {
      providerType: components["schemas"]["AiProviderType"];
      baseUrl: components["schemas"]["AbsoluteUrl"];
      model: string;
      /** @description Write-only secret; omitted on update keeps the stored key, null clears it, and responses never return plaintext. */
      apiKey?: string | null;
      temperature?: number | null;
      maxOutputTokens?: number | null;
    };
    AiEmbeddingConfig: {
      providerType: components["schemas"]["AiProviderType"];
      baseUrl: components["schemas"]["AbsoluteUrl"];
      model: string;
      dimensions: number;
      hasApiKey: boolean;
    };
    AiEmbeddingConfigWrite: {
      providerType: components["schemas"]["AiProviderType"];
      baseUrl: components["schemas"]["AbsoluteUrl"];
      model: string;
      dimensions: number;
      /** @description Write-only secret; omitted on update keeps the stored key, null clears it, and responses never return plaintext. */
      apiKey?: string | null;
    };
    /** @description Phase 2 reserved multimodal vision provider slot. */
    AiVisionConfig: {
      providerType: components["schemas"]["AiProviderType"];
      baseUrl: components["schemas"]["AbsoluteUrl"];
      model: string;
      hasApiKey: boolean;
    };
    /** @description Phase 2 reserved multimodal vision provider write slot. */
    AiVisionConfigWrite: {
      providerType: components["schemas"]["AiProviderType"];
      baseUrl: components["schemas"]["AbsoluteUrl"];
      model: string;
      /** @description Write-only secret; omitted on update keeps the stored key, null clears it, and responses never return plaintext. */
      apiKey?: string | null;
    };
    OrganizationAiSettings: {
      organizationId: components["schemas"]["Id"];
      enabled: boolean;
      chat: components["schemas"]["AiChatConfig"] | null;
      embedding: components["schemas"]["AiEmbeddingConfig"] | null;
      vision: components["schemas"]["AiVisionConfig"] | null;
      envChatConfigured?: boolean;
      envEmbeddingConfigured?: boolean;
      updatedAt: string | null;
    };
    ReplaceOrganizationAiSettings: {
      enabled: boolean;
      chat?: components["schemas"]["AiChatConfigWrite"] | null;
      embedding?: components["schemas"]["AiEmbeddingConfigWrite"] | null;
      vision?: components["schemas"]["AiVisionConfigWrite"] | null;
    };
    AiConnectionTestRequest: {
      /** @enum {string} */
      capability: "chat" | "embedding" | "vision";
      chat?: components["schemas"]["AiChatConfigWrite"] | null;
      embedding?: components["schemas"]["AiEmbeddingConfigWrite"] | null;
      vision?: components["schemas"]["AiVisionConfigWrite"] | null;
    };
    AiConnectionTestResult: {
      organizationId: components["schemas"]["Id"];
      /** @enum {string} */
      capability: "chat" | "embedding" | "vision";
      ok: boolean;
      /** @enum {string} */
      source: "organization" | "environment" | "unconfigured";
      model: string | null;
      latencyMs: number | null;
      diagnosticCode: string | null;
      errorMessage: string | null;
      /** Format: date-time */
      checkedAt: string;
    };
    ProjectAiSettings: {
      projectId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      authoringEnabled: boolean;
      knowledgeAssistantEnabled: boolean;
      organizationAiEnabled: boolean;
      updatedAt: string | null;
    };
    ReplaceProjectAiSettings: {
      authoringEnabled: boolean;
      knowledgeAssistantEnabled: boolean;
    };
    SiteAiSettings: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      hybridSearchEnabled: boolean;
      readerQaEnabled: boolean;
      rateLimitRpm: number;
      maxRateLimitRpm: number;
      organizationAiEnabled: boolean;
      updatedAt: string | null;
    };
    ReplaceSiteAiSettings: {
      hybridSearchEnabled: boolean;
      readerQaEnabled: boolean;
      rateLimitRpm: number;
    };
    /**
     * @description Closed job vocabulary. translate_variant is Phase 9 stage 1; generate_faq_drafts and generate_api_guide are Phase 9 stage 2. generate_asset_alt_text remains a reserved database value kept for backward-compatible job reads and filters; no Vision generation operation exposes it because that capability is deferred.
     * @enum {string}
     */
    AiJobType:
      | "translate_variant"
      | "generate_faq_drafts"
      | "generate_api_guide"
      | "generate_asset_alt_text";
    /**
     * @description Lifecycle status of an asynchronous AI job (`queued` -> `running` -> terminal `succeeded`, `failed`, or `cancelled`).
     * @example running
     * @enum {string}
     */
    AiJobStatus: "queued" | "running" | "succeeded" | "failed" | "cancelled";
    /** @description Asynchronous AI background job record tracking progress, retry attempts, optional staged payload, and terminal error or apply state. */
    AiJob: {
      jobId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["NullableId"];
      createdByUserId: components["schemas"]["NullableId"];
      jobType: components["schemas"]["AiJobType"];
      status: components["schemas"]["AiJobStatus"];
      targetKind: string;
      targetId: components["schemas"]["Id"];
      progressCurrent: number;
      progressTotal: number;
      attempts: number;
      maxAttempts: number;
      inputPayload?: {
        [key: string]: unknown;
      } | null;
      resultPayload?: {
        [key: string]: unknown;
      } | null;
      errorCode: string | null;
      errorMessage: string | null;
      appliedAt: string | null;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    /** @description Cursor-paginated list of Project-scoped asynchronous AI jobs. */
    AiJobList: {
      projectId: components["schemas"]["Id"];
      items: components["schemas"]["AiJob"][];
      nextCursor: null | components["schemas"]["CursorToken"];
      total?: number;
    };
    AiJobNotCancellableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:ai-job-not-cancellable";
      /** @constant */
      title: "AI job cannot be cancelled in its current state";
      /** @constant */
      status: 409;
      /** @constant */
      code: "AI_JOB_NOT_CANCELLABLE";
      traceId: components["schemas"]["Id"];
    };
    AiJobConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["AiJobNotCancellableProblem"];
    AiUsageTotals: {
      /** Format: int64 */
      requests: number;
      /** Format: int64 */
      succeededRequests: number;
      /** Format: int64 */
      failedRequests: number;
      /** Format: int64 */
      promptTokens: number;
      /** Format: int64 */
      completionTokens: number;
      /** Format: int64 */
      totalTokens: number;
      avgLatencyMs: number | null;
    };
    AiUsageByFeature: {
      feature: string;
      /** Format: int64 */
      requests: number;
      /** Format: int64 */
      failedRequests: number;
      /** Format: int64 */
      promptTokens: number;
      /** Format: int64 */
      completionTokens: number;
      /** Format: int64 */
      totalTokens: number;
    };
    AiUsageByModel: {
      model: string;
      /** Format: int64 */
      requests: number;
      /** Format: int64 */
      failedRequests: number;
      /** Format: int64 */
      promptTokens: number;
      /** Format: int64 */
      completionTokens: number;
      /** Format: int64 */
      totalTokens: number;
    };
    AiUsageSummary: {
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["NullableId"];
      /** Format: date */
      startDate: string;
      /** Format: date */
      endDate: string;
      /** @enum {string} */
      timeZone: "UTC";
      /** @constant */
      retentionDays: 90;
      totals: components["schemas"]["AiUsageTotals"];
      byFeature: components["schemas"]["AiUsageByFeature"][];
      byModel: components["schemas"]["AiUsageByModel"][];
    };
    /**
     * @description Target entity kind for inline AI authoring (`document` or `faq`).
     * @enum {string}
     */
    AiAuthoringTargetType: "document" | "faq";
    /**
     * @description Supported inline AI authoring transformation action.
     * @enum {string}
     */
    AiAuthoringAction:
      | "draft"
      | "continue"
      | "rewrite"
      | "polish"
      | "expand"
      | "shorten"
      | "tone"
      | "fix_grammar"
      | "translate_selection"
      | "structurize";
    /**
     * @description Target writing tone applied when `action=tone`.
     * @enum {string}
     */
    AiAuthoringTone: "formal" | "plain" | "technical";
    /**
     * @description Whether inline AI authoring operates on the active selection or whole document.
     * @enum {string}
     */
    AiAuthoringScope: "selection" | "document";
    AiAuthoringStreamRequest: {
      targetType: components["schemas"]["AiAuthoringTargetType"];
      entityId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      action: components["schemas"]["AiAuthoringAction"];
      scope?: components["schemas"]["AiAuthoringScope"] | null;
      instruction?: string | null;
      selectedText?: string | null;
      /** @description Optional selected KDoc V1 document fragment used to preserve compatible blockId on single-block rewrites. */
      selectedKdoc?: components["schemas"]["EditorialKDoc"] | null;
      surroundingContext?: string | null;
      targetLocale?: components["schemas"]["Locale"] | null;
      tone?: components["schemas"]["AiAuthoringTone"] | null;
      useProjectKnowledge?: boolean;
    } & (unknown & unknown);
    /**
     * @description Source content basis used when translating a Document into another Locale (`working_copy` or `approved_revision`).
     * @enum {string}
     */
    AiVariantTranslationBasis: "working_copy" | "approved_revision";
    TranslateDocumentVariantRequest: {
      sourceLocale: components["schemas"]["Locale"];
      targetLocale: components["schemas"]["Locale"];
      basis?: components["schemas"]["AiVariantTranslationBasis"];
    };
    AiVariantTranslationPreview: {
      sourceLocale: components["schemas"]["Locale"];
      targetLocale: components["schemas"]["Locale"];
      sourceBasis: components["schemas"]["AiVariantTranslationBasis"];
      sourceBaseVersion?: components["schemas"]["VersionToken"] | null;
      sourceRevision?: components["schemas"]["NullableRevisionNumber"];
      title: components["schemas"]["Name"];
      body: components["schemas"]["EditorialKDoc"];
    };
    /** @description Selects 1..5 live, readable source Documents in one Project and asks the Worker to extract candidate FAQ items into a staged AI job result. */
    GenerateFaqDraftsRequest: {
      sourceDocumentIds: components["schemas"]["Id"][];
      locale: components["schemas"]["Locale"];
      /**
       * @description Source content basis; approved_revision requires that exact Locale approval.
       * @default working_copy
       * @enum {string}
       */
      basis: "working_copy" | "approved_revision";
      /** @default 6 */
      maxItems: number;
      /** @description Optional Project-owned categories applied to every generated candidate. */
      defaultCategoryIds?: components["schemas"]["Id"][];
      /** @description Optional author guidance for audience, tone or focus. */
      guidance?: string;
    };
    /** @description One author-reviewed candidate. Exactly at least one of answerKdoc or answerParagraphs is required; answerParagraphs is converted to KDoc V1 server-side. */
    CommitAiFaqDraftItem: {
      /** @description Stable key of the staged candidate this item confirms. */
      draftKey: string;
      question: string;
      answerKdoc?: components["schemas"]["EditorialKDoc"];
      answerParagraphs?: string[];
      categoryIds?: components["schemas"]["Id"][];
      audience?: components["schemas"]["Audience"];
    } & (unknown & unknown);
    /** @description The author's confirmed FAQ candidates. linkSourceDocuments appends a controlled documentLink reference paragraph to each answer. */
    CommitAiFaqDraftsRequest: {
      items: components["schemas"]["CommitAiFaqDraftItem"][];
      /** @default true */
      linkSourceDocuments: boolean;
    };
    CommitAiFaqDraftResultItem: {
      faqId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      question: string;
      audience: components["schemas"]["Audience"];
      editorialState: components["schemas"]["EditorialState"];
      workingCopyVersion?: components["schemas"]["VersionToken"];
    };
    CommitAiFaqDraftsResult: {
      jobId: components["schemas"]["Id"];
      items: components["schemas"]["CommitAiFaqDraftResultItem"][];
    };
    /** @description Grounds generation in one exact API definition revision and a live, editable target Space. */
    GenerateApiGuideRequest: {
      targetSpaceId: components["schemas"]["Id"];
      parentNodeId?: components["schemas"]["NullableId"];
      locale: components["schemas"]["Locale"];
      /** @description Optional operation subset; every value must exist in the exact revision. */
      operationIds?: string[];
      /**
       * @default quickstart
       * @enum {string}
       */
      guideStyle: "quickstart" | "integration" | "reference_overview";
      guidance?: string;
    };
    /** @description Author confirmation of the staged guide. Omitted target fields keep the job's staged values; membership never overwrites an existing draft. */
    CommitAiApiGuideRequest: {
      title: components["schemas"]["AiGeneratedDocumentTitle"];
      slug?: components["schemas"]["ContentSlug"];
      audience?: components["schemas"]["Audience"];
      targetSpaceId?: components["schemas"]["Id"];
      parentNodeId?: components["schemas"]["NullableId"];
      body?: components["schemas"]["EditorialKDoc"];
    };
    /** @description Author-confirmed title for a newly created guide draft. */
    AiGeneratedDocumentTitle: string;
    CommitAiApiGuideResult: {
      jobId: components["schemas"]["Id"];
      documentId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      title: components["schemas"]["AiGeneratedDocumentTitle"];
      slug: components["schemas"]["ContentSlug"];
      audience: components["schemas"]["Audience"];
      parentNodeId: components["schemas"]["NullableId"];
      nodeId: components["schemas"]["Id"];
      position: number;
      workingCopyVersion: components["schemas"]["VersionToken"];
    };
    /** @description Masked rejection of a source Document, exact API revision, operation subset or commit scope. No title, count or existence of the rejected source is disclosed. */
    AiSourceScopeInvalidProblem: {
      /** @constant */
      type: "urn:docfabric:problem:ai-source-scope-invalid";
      /** @constant */
      title: "AI source scope is invalid or unavailable";
      /** @constant */
      status: 422;
      /** @constant */
      code: "AI_SOURCE_SCOPE_INVALID";
      traceId: components["schemas"]["Id"];
    };
    AiJobAlreadyAppliedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:ai-job-already-applied";
      /** @constant */
      title: "AI job result already applied";
      /** @constant */
      status: 409;
      /** @constant */
      code: "AI_JOB_ALREADY_APPLIED";
      traceId: components["schemas"]["Id"];
    };
    AiSourceScopeRejectionProblem:
      | components["schemas"]["InvalidProblem"]
      | components["schemas"]["AiSourceScopeInvalidProblem"];
    AiGenerationConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    AiCommitConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["AiJobNotApplicableProblem"]
      | components["schemas"]["AiJobAlreadyAppliedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    /** @description Applies a succeeded AI job's staged result into the target mutable draft without changing Editorial approval or Publication state. */
    ApplyAiJobRequest: {
      expectedApprovedRevision?: components["schemas"]["NullableRevisionNumber"];
    };
    AiRateLimitedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:ai-rate-limited";
      /** @constant */
      title: "AI request rate limit exceeded";
      /** @constant */
      status: 429;
      /** @constant */
      code: "AI_RATE_LIMITED";
      traceId: components["schemas"]["Id"];
    };
    AiUnavailableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:ai-unavailable";
      /** @constant */
      title: "AI provider unavailable";
      /** @constant */
      status: 503;
      /** @constant */
      code: "AI_UNAVAILABLE";
      traceId: components["schemas"]["Id"];
    };
    AiJobNotApplicableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:ai-job-not-applicable";
      /** @constant */
      title: "AI job result cannot be applied in its current state";
      /** @constant */
      status: 409;
      /** @constant */
      code: "AI_JOB_NOT_APPLICABLE";
      traceId: components["schemas"]["Id"];
    };
    TranslateDocumentVariantConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    ApplyAiJobConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["AiJobNotApplicableProblem"];
    LastActiveVariantProblem: {
      /** @constant */
      type: "urn:docfabric:problem:last-active-variant";
      /** @constant */
      title: "Cannot delete the last active locale variant";
      /** @constant */
      status: 409;
      /** @constant */
      code: "LAST_ACTIVE_VARIANT";
      traceId: components["schemas"]["Id"];
    };
    NotInTrashProblem: {
      /** @constant */
      type: "urn:docfabric:problem:not-in-trash";
      /** @constant */
      title: "Resource is not in trash";
      /** @constant */
      status: 409;
      /** @constant */
      code: "NOT_IN_TRASH";
      traceId: components["schemas"]["Id"];
    };
    AlreadyInTrashProblem: {
      /** @constant */
      type: "urn:docfabric:problem:already-in-trash";
      /** @constant */
      title: "Resource is already in trash";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ALREADY_IN_TRASH";
      traceId: components["schemas"]["Id"];
    };
    PublicationInUseProblem: {
      /** @constant */
      type: "urn:docfabric:problem:publication-in-use";
      /** @constant */
      title: "Publication or build is currently active";
      /** @constant */
      status: 409;
      /** @constant */
      code: "PUBLICATION_IN_USE";
      traceId: components["schemas"]["Id"];
    };
    PublicationBuildInProgressProblem: {
      /** @constant */
      type: "urn:docfabric:problem:publication-build-in-progress";
      /** @constant */
      title: "Publication build is in progress";
      /** @constant */
      status: 409;
      /** @constant */
      code: "PUBLICATION_BUILD_IN_PROGRESS";
      traceId: components["schemas"]["Id"];
    };
    PublicationDeletionProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["PublicationInUseProblem"]
      | components["schemas"]["PublicationBuildInProgressProblem"];
    /**
     * @description How child Space tree nodes are handled when soft-deleting a parent Document (`promote` to parent or `cascade` into trash).
     * @enum {string}
     */
    ChildrenDeletionStrategy: "promote" | "cascade";
    /**
     * @description Kind of active Site reference blocking deletion unless force-unbound.
     * @enum {string}
     */
    SiteDeletionBindingKind:
      | "site_source_space"
      | "site_source_subtree"
      | "site_navigation_subtree"
      | "site_navigation_page"
      | "site_source_api_definition";
    SiteDeletionBinding: {
      siteId: components["schemas"]["Id"];
      siteName: components["schemas"]["Name"];
      bindingKind: components["schemas"]["SiteDeletionBindingKind"];
      nodeId?: components["schemas"]["NullableId"];
      route?: string | null;
      documentId?: components["schemas"]["NullableId"];
      canUnbind: boolean;
    };
    ConfirmTrashActionRequest: {
      /** @constant */
      confirm: true;
    };
    DeletedDocumentVariantSummary: {
      locale: components["schemas"]["Locale"];
      title: components["schemas"]["Name"];
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
    };
    DeletedFaqVariantSummary: {
      locale: components["schemas"]["Locale"];
      question: components["schemas"]["Name"];
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
    };
    DocumentDeletePreflight: {
      documentId: components["schemas"]["Id"];
      childrenStrategy: components["schemas"]["ChildrenDeletionStrategy"];
      directChildCount: number;
      descendantCount: number;
      hasHiddenOrUnauthorizedDescendants: boolean;
      referencingDocumentCount: number;
      activeSiteBindings: components["schemas"]["SiteDeletionBinding"][];
      canForceUnbindSites: boolean;
    };
    DeleteDocumentRequest: {
      childrenStrategy?: components["schemas"]["ChildrenDeletionStrategy"];
      /** @default false */
      force: boolean;
    };
    DeleteDocumentResult: {
      documentId: components["schemas"]["Id"];
      trashedCount: number;
      promotedChildCount: number;
      unboundSiteIds: components["schemas"]["Id"][];
      /** Format: date-time */
      deletedAt: string;
    };
    SpaceDeletePreflight: {
      spaceId: components["schemas"]["Id"];
      documentCount: number;
      trashedDocumentCount: number;
      folderCount: number;
      referencingDocumentCount: number;
      activeSiteBindings: components["schemas"]["SiteDeletionBinding"][];
      canForceUnbindSites: boolean;
    };
    DeleteSpaceRequest: {
      /** @constant */
      confirm: true;
      /** @default false */
      force: boolean;
    };
    DeleteSpaceResult: {
      spaceId: components["schemas"]["Id"];
      deletedDocumentCount: number;
      deletedFolderCount: number;
      unboundSiteIds: components["schemas"]["Id"][];
      cancelledTransferJobCount: number;
      cancelledAiJobCount: number;
      /** Format: date-time */
      deletedAt: string;
    };
    RestoreDocumentRequest: {
      parentNodeId?: components["schemas"]["NullableId"];
    };
    TrashedDocumentItem: {
      documentId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      slug: components["schemas"]["ContentSlug"] | null;
      title: components["schemas"]["Name"];
      parentNodeId: components["schemas"]["NullableId"];
      deletedFromParentNodeId: components["schemas"]["NullableId"];
      variantCount: number;
      locales: components["schemas"]["Locale"][];
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
      etag: components["schemas"]["StrongETag"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    TrashedDocumentVariantItem: {
      documentId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      documentTitle: components["schemas"]["Name"];
      locale: components["schemas"]["Locale"];
      title: components["schemas"]["Name"];
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
      etag: components["schemas"]["StrongETag"];
    };
    SpaceTrashList: {
      spaceId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      documents: components["schemas"]["TrashedDocumentItem"][];
      variants: components["schemas"]["TrashedDocumentVariantItem"][];
    };
    EmptySpaceTrashResult: {
      spaceId: components["schemas"]["Id"];
      purgedDocuments: number;
      purgedVariants: number;
      skippedCount: number;
    };
    /** @description Add a new Locale variant to an existing FAQ, either cloned from an existing locale or created as a blank draft. */
    CreateFaqVariant: {
      locale: components["schemas"]["Locale"];
      /** @description Existing locale on this FAQ to clone initial draft fields from */
      copyFromLocale?: components["schemas"]["Locale"] | null;
      /**
       * @description Source snapshot when copyFromLocale is set (defaults to working_copy)
       * @enum {string}
       */
      copyBasis?: "working_copy" | "approved_revision";
      question?: components["schemas"]["Name"];
      audience?: components["schemas"]["Audience"];
      answer?: components["schemas"]["EditorialKDoc"];
    } & (unknown & unknown);
    DeleteFaqResult: {
      faqId: components["schemas"]["Id"];
      /** Format: date-time */
      deletedAt: string;
    };
    TrashedFaqItem: {
      faqId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      question: components["schemas"]["Name"];
      localeCount: number;
      locales: components["schemas"]["Locale"][];
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
      etag: components["schemas"]["StrongETag"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    TrashedFaqVariantItem: {
      faqId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      faqQuestion: components["schemas"]["Name"];
      locale: components["schemas"]["Locale"];
      question: components["schemas"]["Name"];
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
      etag: components["schemas"]["StrongETag"];
    };
    ProjectFaqTrashList: {
      projectId: components["schemas"]["Id"];
      faqs: components["schemas"]["TrashedFaqItem"][];
      variants: components["schemas"]["TrashedFaqVariantItem"][];
    };
    EmptyProjectFaqTrashResult: {
      projectId: components["schemas"]["Id"];
      purgedFaqs: number;
      purgedVariants: number;
    };
    /** @description Pre-deletion impact summary showing stored revisions, Document `apiRef` references, and active Site bindings. */
    ApiDefinitionDeletePreflight: {
      apiDefinitionId: components["schemas"]["Id"];
      revisionCount: number;
      referencingDocumentCount: number;
      activeSiteBindings: components["schemas"]["SiteDeletionBinding"][];
      canForceUnbindSites: boolean;
    };
    DeleteApiDefinitionRequest: {
      /** @default false */
      force: boolean;
    };
    DeleteApiDefinitionResult: {
      apiDefinitionId: components["schemas"]["Id"];
      unboundSiteIds: components["schemas"]["Id"][];
      /** Format: date-time */
      deletedAt: string;
    };
    TrashedApiDefinitionItem: {
      apiDefinitionId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      slug: components["schemas"]["ApiDefinitionSlug"] | null;
      name: components["schemas"]["Name"];
      lifecycle: components["schemas"]["ApiDefinitionLifecycle"];
      revisionCount: number;
      /** Format: date-time */
      deletedAt: string;
      deletedBy: components["schemas"]["Id"];
      deletedByName?: string | null;
      etag: components["schemas"]["StrongETag"];
      authorization: components["schemas"]["AuthorizationContext"];
    };
    ProjectApiDefinitionTrashList: {
      projectId: components["schemas"]["Id"];
      items: components["schemas"]["TrashedApiDefinitionItem"][];
    };
    EmptyProjectApiDefinitionTrashResult: {
      projectId: components["schemas"]["Id"];
      purgedCount: number;
    };
    /**
     * @description Search execution mode reported by Project and Site search results (P9-T008).
     * @enum {string}
     */
    SearchMode: "hybrid" | "keyword_fallback";
    /**
     * @description Speaker role in a multi-turn AI Q&A conversation history (`user` or `assistant`).
     * @enum {string}
     */
    AiAskHistoryRole: "user" | "assistant";
    AiAskHistoryTurn: {
      role: components["schemas"]["AiAskHistoryRole"];
      content: string;
    };
    AiAskRequest: {
      query: string;
      history?: components["schemas"]["AiAskHistoryTurn"][];
      locale?: components["schemas"]["Locale"] | null;
      anonymousSessionId?:
        components["schemas"]["ReaderAnalyticsSession"] | null;
    };
    AiCitation: {
      index: number;
      /** @enum {string} */
      kind: "document" | "faq" | "api_contract";
      id: components["schemas"]["Id"];
      title: string;
      headingPath: string[];
      blockId?: components["schemas"]["Id"] | null;
      route?: components["schemas"]["NavigationRoute"] | null;
      snippet: string;
    };
    /**
     * @description Provider format of one import upload. `archive_markdown` is a `.zip` whose entries are Markdown and images; `native_package` is a lossless DocFabric `.dfpkg` archive.
     * @enum {string}
     */
    ImportFormat: "markdown" | "docx" | "archive_markdown" | "native_package";
    /**
     * @description Which commit shape the body describes. `single_file` carries the exact previewed bytes and answers 201; `archive_preview` or `native_package_preview` carries a staged `previewJobId` and answers 202.
     * @enum {string}
     */
    ImportSource: "single_file" | "archive_preview" | "native_package_preview";
    /**
     * @description How missing Snippets are handled when imported by an Editor without Snippet approval privileges: `strict` fails with 403 SNIPPET_APPROVAL_FORBIDDEN; `inline_expand` expands missing snippetRefs inline as ordinary KDoc blocks.
     * @enum {string}
     */
    NativeSnippetFallbackMode: "strict" | "inline_expand";
    /**
     * @description `blocked` archives are fully explained but not committable: the response carries at least one `blockingErrors[]` entry and no `previewJobId`.
     * @enum {string}
     */
    ImportArchiveState: "ready" | "blocked";
    /**
     * @description Closed degradation vocabulary for import. A warning describes content that was dropped, flattened, downgraded or reused; it never silently changes the target Locale, the draft status or the image bytes.
     * @enum {string}
     */
    ImportWarningCode:
      | "html_stripped"
      | "front_matter_removed"
      | "style_ignored"
      | "comment_removed"
      | "tracked_changes_flattened"
      | "text_box_flattened"
      | "header_footer_ignored"
      | "macro_ignored"
      | "math_degraded"
      | "table_merged_cells_flattened"
      | "image_unavailable"
      | "image_deduplicated"
      | "external_image_skipped"
      | "external_image_fetch_failed"
      | "link_target_unresolved"
      | "link_target_outside_archive"
      | "path_normalized"
      | "system_file_ignored"
      | "empty_folder_skipped"
      | "dangling_document_link_flattened"
      | "unresolved_document_ref"
      | "unresolved_api_ref"
      | "unresolved_mention"
      | "unresolved_owner_cleared"
      | "slug_disambiguated"
      | "snippet_inline_expanded";
    ImportWarning: {
      code: components["schemas"]["ImportWarningCode"];
      message: string;
      /** @description Archive entry path, OOXML part name or URL this warning belongs to; null when the warning covers the whole upload. */
      path: string | null;
    };
    ImportWarningList: components["schemas"]["ImportWarning"][];
    /**
     * @description The one closed import refusal vocabulary. `IMPORT_UNSUPPORTED_FORMAT` (422), `IMPORT_ARCHIVE_UNSAFE` (422), `IMPORT_TREE_DEPTH_EXCEEDED` (422) and `IMPORT_PAYLOAD_TOO_LARGE` (413) also appear as `blockingErrors[]` codes when the archive is still enumerable; `IMPORT_PREVIEW_EXPIRED` (410) is commit-only.
     * @enum {string}
     */
    ImportBlockingCode:
      | "IMPORT_UNSUPPORTED_FORMAT"
      | "IMPORT_ARCHIVE_UNSAFE"
      | "IMPORT_TREE_DEPTH_EXCEEDED"
      | "IMPORT_PREVIEW_EXPIRED"
      | "IMPORT_PAYLOAD_TOO_LARGE"
      | "PACKAGE_INTEGRITY_FAILED"
      | "INVALID_PACKAGE_STRUCTURE"
      | "UNSUPPORTED_PACKAGE_VERSION"
      | "INVALID_PACKAGE_KIND"
      | "TRANSFER_LIMIT_EXCEEDED"
      | "SNIPPET_APPROVAL_FORBIDDEN";
    ImportBlockingError: {
      code: components["schemas"]["ImportBlockingCode"];
      message: string;
      path: string | null;
    };
    /**
     * @description `embedded` is an OOXML `word/media/*` part, `local` a same-archive relative image, `external` an `http(s)://` reference.
     * @enum {string}
     */
    ImportImageKind: "embedded" | "external" | "local";
    /** @description One image reference the preview found. KDoc V1 `image` requires an `assetId`, so a preview body carries `placeholderAssetId` in that attr: it is a deterministic, preview-only identity that never names a stored Asset. The commit replaces every placeholder with the real `assetId`. `resolvedAssetId` is known at preview time only when the exact bytes already exist in the Project; that Asset is then reused (SHA-256 deduplication) and the reference also reports `image_deduplicated`. */
    ImportImageRef: {
      kind: components["schemas"]["ImportImageKind"];
      /** @description Archive path, OOXML part name or absolute URL */
      sourceRef: string;
      altText: components["schemas"]["AltText"] | null;
      mediaType: components["schemas"]["MediaType"] | null;
      byteSize: number | null;
      placeholderAssetId: components["schemas"]["Id"];
      resolvedAssetId: components["schemas"]["Id"] | null;
    };
    /** @description Same-archive link accounting. `resolved` counts relative `.md` links that become KDoc `documentLink` marks, `unresolved` the relative links that degrade to plain text (each with a `link_target_unresolved` warning) and `external` absolute URLs left as ordinary links. */
    ImportLinkStats: {
      relativeTotal: number;
      resolved: number;
      unresolved: number;
      external: number;
    };
    /** @description One prospective Space node. `path` is the normalized archive path without a leading slash; `depth` counts from the first level below the commit target (its limit is the Space tree maximum). `directoryFolded` marks a directory that becomes a document-class node because it carries its own entry file. */
    ImportTreeNode: {
      path: string;
      kind: components["schemas"]["SpaceNodeKind"];
      title: components["schemas"]["Name"];
      depth: number;
      directoryFolded: boolean;
      entryPath: string | null;
      documentCount: number;
      byteSize: number;
      children: components["schemas"]["ImportTreeNode"][];
    };
    /** @description One import upload. `fileName` is the client's original name and decides the format jointly with the bytes: the server never trusts the part content type alone, and a mismatch with the sniffed format is `422 IMPORT_UNSUPPORTED_FORMAT`. The whole multipart body is bounded by the declared import ceiling (`413 IMPORT_PAYLOAD_TOO_LARGE`). */
    SpaceImportPreviewRequest: {
      /** Format: binary */
      file: string;
      fileName: string;
      /** @description Optional client-side digest. When present it must equal the received bytes, otherwise the upload is refused at `/contentSha256` before parsing; the response always returns the authoritative `sourceSha256`. */
      contentSha256?: components["schemas"]["Sha256"] | null;
    };
    SingleDocumentImportPreview: {
      /** @constant */
      mode: "single";
      /** @enum {string} */
      format: "markdown" | "docx";
      /** @description First heading, OOXML document title or file stem. Only a suggestion: the commit requires an explicit title and nothing is renamed implicitly. */
      suggestedTitle: string;
      /** @description The exact KDoc V1 body a commit would write, except that `image` nodes carry each reference's `placeholderAssetId`; the commit substitutes the real `assetId`. */
      body: components["schemas"]["EditorialKDoc"];
      images: components["schemas"]["ImportImageRef"][];
      warnings: components["schemas"]["ImportWarningList"];
      sourceSha256: components["schemas"]["Sha256"];
      byteSize: number;
    };
    ArchiveImportPreview: {
      /** @constant */
      mode: "archive";
      state: components["schemas"]["ImportArchiveState"];
      /** @constant */
      format: "archive_markdown";
      tree: components["schemas"]["ImportTreeNode"][];
      documentCount: number;
      folderCount: number;
      imageCount: number;
      linkStats: components["schemas"]["ImportLinkStats"];
      warnings: components["schemas"]["ImportWarningList"];
      blockingErrors: components["schemas"]["ImportBlockingError"][];
      sourceSha256: components["schemas"]["Sha256"];
      byteSize: number;
      /** @description Staged `pending_confirm` import job id. Non-null exactly when `state=ready`; it is the only value `commitSpaceImport` accepts. */
      previewJobId: components["schemas"]["Id"] | null;
      /** @description Staging deadline (one hour); non-null exactly when ready. */
      expiresAt: string | null;
    } & unknown;
    NativePackageMissingSnippet: {
      originalId: components["schemas"]["Id"];
      name: string;
      revision: components["schemas"]["RevisionNumber"];
      locales: components["schemas"]["Locale"][];
    };
    NativePackageResourceSummary: {
      assetsReused: number;
      assetsCreated: number;
      drawingsReused: number;
      drawingsCreated: number;
      snippetsReused: number;
      snippetsCreated: number;
    };
    NativePackageSlugAdjustment: {
      /** @enum {string} */
      kind: "space" | "folder" | "document";
      originalSlug: components["schemas"]["ContentSlug"];
      resolvedSlug: components["schemas"]["ContentSlug"];
    };
    NativePackageSpaceSummary: {
      name: components["schemas"]["Name"];
      requestedSlug: components["schemas"]["ContentSlug"];
      resolvedSlug: components["schemas"]["ContentSlug"];
      defaultAudience: components["schemas"]["Audience"];
      defaultLocale: components["schemas"]["Locale"] | null;
    };
    NativePackageImportPreview: {
      /** @constant */
      mode: "native_package";
      state: components["schemas"]["ImportArchiveState"];
      /** @constant */
      format: "native_package";
      /** @enum {string} */
      kind: "space" | "document";
      /** @enum {string} */
      scope: "full" | "subtree" | "document";
      /** @enum {string} */
      contentMode: "working_copy" | "approved";
      locales: components["schemas"]["Locale"][];
      spaceSummary: components["schemas"]["NativePackageSpaceSummary"] | null;
      documentCount: number;
      variantCount: number;
      folderCount: number;
      resources: components["schemas"]["NativePackageResourceSummary"];
      missingSnippets: components["schemas"]["NativePackageMissingSnippet"][];
      requiresReviewerForSnippets: boolean;
      slugAdjustments: components["schemas"]["NativePackageSlugAdjustment"][];
      warnings: components["schemas"]["ImportWarningList"];
      blockingErrors: components["schemas"]["ImportBlockingError"][];
      sourceSha256: components["schemas"]["Sha256"];
      byteSize: number;
      previewJobId: components["schemas"]["Id"] | null;
      expiresAt: string | null;
    } & unknown;
    /** @description `mode` selects the shape. A single file never returns a tree or a staging id; an archive or native package returns a staged `previewJobId`. */
    SpaceImportPreview:
      | components["schemas"]["SingleDocumentImportPreview"]
      | components["schemas"]["ArchiveImportPreview"]
      | components["schemas"]["NativePackageImportPreview"];
    /** @description The exact draft Document one synchronous import created. `ETag` quotes `workingCopyVersion`, exactly like `createDocument` and `saveWorkingCopy`; no Revision exists yet and no editorial state advanced. */
    ImportedDocument: {
      documentId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      title: components["schemas"]["Name"];
      slug: components["schemas"]["ContentSlug"];
      parentNodeId: components["schemas"]["Id"] | null;
      position: number;
      workingCopyVersion: components["schemas"]["VersionToken"];
      warnings: components["schemas"]["ImportWarningList"];
    };
    /** @description Three shapes in one multipart body. `source=single_file` re-sends the previewed bytes (`file`, `fileName`, `sourceSha256`) with `locale`, `audience`, the accepted `title`, optional `slug` and optional `position`. `source=archive_preview` sends `locale`, `audience` and `previewJobId`. `source=native_package_preview` sends `previewJobId` and optional `snippetFallbackMode` (`strict` | `inline_expand`). */
    SpaceImportCommitRequest: {
      source: components["schemas"]["ImportSource"];
      locale?: components["schemas"]["Locale"] | null;
      audience?: components["schemas"]["Audience"] | null;
      /** @description Target parent folder or document in the owning Space; null means the Space root. For an archive/native package this is the parent of its first level. */
      parentNodeId: components["schemas"]["Id"] | null;
      /** @description Single-file sibling slot; archives append their levels. */
      position?: number | null;
      /** @description Optional Project Asset folder for every uploaded/deduplicated image; null keeps them at the library root. */
      assetFolderId?: components["schemas"]["Id"] | null;
      /**
       * @description Transfer `http(s)://` images into the Project Asset library; false keeps them as ordinary links with an `external_image_skipped` warning. Omitted means true.
       * @default true
       */
      importExternalImages: boolean;
      snippetFallbackMode?:
        components["schemas"]["NativeSnippetFallbackMode"] | null;
      previewJobId?: components["schemas"]["Id"] | null;
      /** Format: binary */
      file?: string;
      fileName?: string;
      sourceSha256?: components["schemas"]["Sha256"];
      title?: components["schemas"]["Name"];
      slug?: components["schemas"]["ContentSlug"];
    } & (unknown & unknown & unknown);
    /** @description JSON commit payload for Project-level new-Space creation from a staged `.dfpkg` preview (`previewProjectSpaceImport`). */
    ProjectSpaceImportCommitRequest: {
      previewJobId: components["schemas"]["Id"];
      name?: components["schemas"]["Name"] | null;
      slug?: components["schemas"]["ContentSlug"] | null;
      snippetFallbackMode?:
        components["schemas"]["NativeSnippetFallbackMode"] | null;
    };
    DocumentNativeImportVariantPreview: {
      locale: components["schemas"]["Locale"];
      title: string;
      audience: components["schemas"]["Audience"];
      body: components["schemas"]["EditorialKDoc"];
      existsInTarget: boolean;
    };
    DocumentImportPreviewRequest: {
      /** Format: binary */
      file: string;
      fileName: string;
    };
    /** @description Overwrite assessment for one Document draft. For `format=native_package`, `nativeVariants` carries all locale variants in the `.dfpkg` so the caller can overwrite or add multiple locales in one atomic apply. */
    DocumentImportPreview: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      /** @enum {string} */
      format: "markdown" | "docx" | "native_package";
      suggestedTitle: string;
      /** @description The exact KDoc V1 body an apply would write, with each `image` node carrying its reference's `placeholderAssetId`; the apply substitutes the real `assetId`. */
      body: components["schemas"]["EditorialKDoc"];
      images: components["schemas"]["ImportImageRef"][];
      warnings: components["schemas"]["ImportWarningList"];
      sourceSha256: components["schemas"]["Sha256"];
      byteSize: number;
      workingCopyVersion: components["schemas"]["VersionToken"];
      nativeVariants?:
        components["schemas"]["DocumentNativeImportVariantPreview"][] | null;
      nativeResources?:
        components["schemas"]["NativePackageResourceSummary"] | null;
      requiresReviewerForSnippets?: boolean;
    };
    /** @description The exact bytes the preview assessed plus optional destination, multi-locale selection (`selectedLocales` for `.dfpkg`) and `snippetFallbackMode`. */
    DocumentImportApplyRequest: {
      /** Format: binary */
      file: string;
      fileName: string;
      sourceSha256: components["schemas"]["Sha256"];
      assetFolderId?: components["schemas"]["Id"] | null;
      /** @default true */
      importExternalImages: boolean;
      selectedLocales?: components["schemas"]["Locale"][] | null;
      snippetFallbackMode?:
        components["schemas"]["NativeSnippetFallbackMode"] | null;
    };
    /** @description The replaced draft and its rotated version. `revisionCreated` is always false: an import apply is a WorkingCopy write, so the approved Revision, review state and every Publication stay untouched. */
    DocumentImportApplyResult: {
      workingCopy: components["schemas"]["WorkingCopy"];
      warnings: components["schemas"]["ImportWarningList"];
      /** @constant */
      revisionCreated: false;
      appliedLocales?: components["schemas"]["Locale"][] | null;
    };
    /** @description Final statistics of an import job (`import_markdown_zip`, `import_space_native`, or `import_new_space_native`). */
    ImportJobResult: {
      foldersCreated: number;
      documentsCreated: number;
      assetsUploaded: number;
      assetsReused: number;
      linksResolved: number;
      linksUnresolved: number;
      warnings: components["schemas"]["ImportWarningList"];
      createdSpaceId?: components["schemas"]["Id"] | null;
      variantsCreated?: number;
      drawingsCreated?: number;
      drawingsReused?: number;
      snippetsCreated?: number;
      snippetsReused?: number;
    };
    ImportUnsupportedFormatProblem: {
      /** @constant */
      type: "urn:docfabric:problem:import-unsupported-format";
      /** @constant */
      title: "Unsupported import format";
      /** @constant */
      status: 422;
      /** @constant */
      code: "IMPORT_UNSUPPORTED_FORMAT";
      traceId: components["schemas"]["Id"];
      acceptedFormats: components["schemas"]["ImportFormat"][];
    };
    ImportArchiveUnsafeProblem: {
      /** @constant */
      type: "urn:docfabric:problem:import-archive-unsafe";
      /** @constant */
      title: "Archive cannot be imported";
      /** @constant */
      status: 422;
      /** @constant */
      code: "IMPORT_ARCHIVE_UNSAFE";
      traceId: components["schemas"]["Id"];
    };
    ImportTreeDepthExceededProblem: {
      /** @constant */
      type: "urn:docfabric:problem:import-tree-depth-exceeded";
      /** @constant */
      title: "Archive tree is too deep";
      /** @constant */
      status: 422;
      /** @constant */
      code: "IMPORT_TREE_DEPTH_EXCEEDED";
      traceId: components["schemas"]["Id"];
      /** @constant */
      maxDepth: 10;
      depth: number;
    };
    ImportPreviewExpiredProblem: {
      /** @constant */
      type: "urn:docfabric:problem:import-preview-expired";
      /** @constant */
      title: "Import preview expired";
      /** @constant */
      status: 410;
      /** @constant */
      code: "IMPORT_PREVIEW_EXPIRED";
      traceId: components["schemas"]["Id"];
    };
    ImportPayloadTooLargeProblem: {
      /** @constant */
      type: "urn:docfabric:problem:import-payload-too-large";
      /** @constant */
      title: "Import payload too large";
      /** @constant */
      status: 413;
      /** @constant */
      code: "IMPORT_PAYLOAD_TOO_LARGE";
      traceId: components["schemas"]["Id"];
      /** @enum {string} */
      scope: "single_file" | "archive_upload" | "archive_expanded";
      limitBytes: number;
    };
    PackageIntegrityFailedProblem: {
      /** @constant */
      type: "urn:docfabric:problem:package-integrity-failed";
      /** @constant */
      title: "Package integrity check failed";
      /** @constant */
      status: 422;
      /** @constant */
      code: "PACKAGE_INTEGRITY_FAILED";
      traceId: components["schemas"]["Id"];
    };
    InvalidPackageStructureProblem: {
      /** @constant */
      type: "urn:docfabric:problem:invalid-package-structure";
      /** @constant */
      title: "Invalid native package structure";
      /** @constant */
      status: 422;
      /** @constant */
      code: "INVALID_PACKAGE_STRUCTURE";
      traceId: components["schemas"]["Id"];
    };
    UnsupportedPackageVersionProblem: {
      /** @constant */
      type: "urn:docfabric:problem:unsupported-package-version";
      /** @constant */
      title: "Unsupported native package version";
      /** @constant */
      status: 422;
      /** @constant */
      code: "UNSUPPORTED_PACKAGE_VERSION";
      traceId: components["schemas"]["Id"];
    };
    InvalidPackageKindProblem: {
      /** @constant */
      type: "urn:docfabric:problem:invalid-package-kind";
      /** @constant */
      title: "Invalid native package kind for target";
      /** @constant */
      status: 422;
      /** @constant */
      code: "INVALID_PACKAGE_KIND";
      traceId: components["schemas"]["Id"];
    };
    TransferLimitExceededProblem: {
      /** @constant */
      type: "urn:docfabric:problem:transfer-limit-exceeded";
      /** @constant */
      title: "Transfer limit exceeded";
      /** @constant */
      status: 422;
      /** @constant */
      code: "TRANSFER_LIMIT_EXCEEDED";
      traceId: components["schemas"]["Id"];
    };
    SnippetApprovalForbiddenProblem: {
      /** @constant */
      type: "urn:docfabric:problem:snippet-approval-forbidden";
      /** @constant */
      title: "Snippet approval requires Reviewer or Administrator role";
      /** @constant */
      status: 403;
      /** @constant */
      code: "SNIPPET_APPROVAL_FORBIDDEN";
      traceId: components["schemas"]["Id"];
      missingSnippets: components["schemas"]["NativePackageMissingSnippet"][];
    };
    ImportCommitForbiddenProblem:
      | components["schemas"]["ForbiddenProblem"]
      | components["schemas"]["SnippetApprovalForbiddenProblem"];
    ImportRejectedProblem:
      | components["schemas"]["ImportUnsupportedFormatProblem"]
      | components["schemas"]["ImportArchiveUnsafeProblem"]
      | components["schemas"]["ImportTreeDepthExceededProblem"]
      | components["schemas"]["PackageIntegrityFailedProblem"]
      | components["schemas"]["InvalidPackageStructureProblem"]
      | components["schemas"]["UnsupportedPackageVersionProblem"]
      | components["schemas"]["InvalidPackageKindProblem"]
      | components["schemas"]["TransferLimitExceededProblem"]
      | components["schemas"]["InvalidProblem"];
    ImportCommitProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    /**
     * @description Lifecycle state of a Document annotation thread (`open` or `resolved`).
     * @enum {string}
     */
    DocumentAnnotationThreadStatus: "open" | "resolved";
    /**
     * @description Query filter for listing Document annotation threads (`open`, `resolved`, or `all`).
     * @enum {string}
     */
    DocumentAnnotationThreadStatusFilter: "open" | "resolved" | "all";
    /**
     * @description Dual-factor anchor kind attaching an annotation thread to a Document (`text_range` or `block`).
     * @enum {string}
     */
    DocumentAnnotationAnchorKind: "text_range" | "block";
    DocumentAnnotationTextRangeAnchor: {
      /** @enum {string} */
      kind: "text_range";
      startBlockId: components["schemas"]["Id"];
      endBlockId: components["schemas"]["Id"];
      exactText: string;
      prefix: string;
      suffix: string;
      startOffset: number;
      endOffset: number;
    };
    DocumentAnnotationBlockAnchor: {
      /** @enum {string} */
      kind: "block";
      blockId: components["schemas"]["Id"];
      blockType: string;
      excerpt: string;
    };
    DocumentAnnotationAnchor:
      | components["schemas"]["DocumentAnnotationTextRangeAnchor"]
      | components["schemas"]["DocumentAnnotationBlockAnchor"];
    /**
     * @description Content snapshot source (`working_copy` or `revision`) against which an annotation anchor was resolved.
     * @enum {string}
     */
    DocumentAnnotationAnchorContextSource: "working_copy" | "revision";
    DocumentAnnotationAnchorContext: {
      source: components["schemas"]["DocumentAnnotationAnchorContextSource"];
      revisionNumber?: components["schemas"]["NullableRevisionNumber"];
    };
    DocumentAnnotationUserSummary: {
      userId: components["schemas"]["Id"];
      displayName: components["schemas"]["Name"];
      username: components["schemas"]["Username"] | null;
    };
    DocumentAnnotationMentionSummary: {
      userId: components["schemas"]["Id"];
      displayName: components["schemas"]["Name"];
      username: components["schemas"]["Username"] | null;
      readAt: string | null;
    };
    DocumentAnnotationComment: {
      commentId: components["schemas"]["Id"];
      threadId: components["schemas"]["Id"];
      isRoot: boolean;
      body: string;
      author: components["schemas"]["DocumentAnnotationUserSummary"] | null;
      mentions: components["schemas"]["DocumentAnnotationMentionSummary"][];
      editedAt: string | null;
      deletedAt: string | null;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
      etag: components["schemas"]["StrongETag"];
      canEdit: boolean;
      canDelete: boolean;
    };
    DocumentAnnotationThread: {
      threadId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      status: components["schemas"]["DocumentAnnotationThreadStatus"];
      anchor: components["schemas"]["DocumentAnnotationAnchor"];
      anchorContext:
        components["schemas"]["DocumentAnnotationAnchorContext"] | null;
      createdBy: components["schemas"]["DocumentAnnotationUserSummary"] | null;
      resolvedBy: components["schemas"]["DocumentAnnotationUserSummary"] | null;
      resolvedAt: string | null;
      commentCount: number;
      /** Format: date-time */
      lastActivityAt: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
      comments: components["schemas"]["DocumentAnnotationComment"][];
      etag: components["schemas"]["StrongETag"];
      canResolve: boolean;
      canReopen: boolean;
      canDelete: boolean;
    };
    DocumentAnnotationThreadList: {
      documentId: components["schemas"]["Id"];
      locale: components["schemas"]["Locale"];
      openCount: number;
      resolvedCount: number;
      items: components["schemas"]["DocumentAnnotationThread"][];
    };
    CreateDocumentAnnotationThreadRequest: {
      locale: components["schemas"]["Locale"];
      anchor: components["schemas"]["DocumentAnnotationAnchor"];
      anchorContext?:
        components["schemas"]["DocumentAnnotationAnchorContext"] | null;
      body: string;
      mentionedUserIds?: components["schemas"]["Id"][];
    };
    CreateDocumentAnnotationCommentRequest: {
      body: string;
      mentionedUserIds?: components["schemas"]["Id"][];
    };
    UpdateDocumentAnnotationCommentRequest: {
      body: string;
      mentionedUserIds?: components["schemas"]["Id"][];
    };
    DocumentAnnotationMentionCandidate: {
      userId: components["schemas"]["Id"];
      displayName: components["schemas"]["Name"];
      username: components["schemas"]["Username"] | null;
    };
    DocumentAnnotationMentionCandidateList: {
      items: components["schemas"]["DocumentAnnotationMentionCandidate"][];
    };
    /**
     * @description Scope filter for the Project annotation inbox (`mentioned`, `participating`, or `all_open`).
     * @enum {string}
     */
    AnnotationInboxScope: "mentioned" | "participating" | "all_open";
    AnnotationInboxItem: {
      threadId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["Id"];
      spaceName: components["schemas"]["Name"];
      documentId: components["schemas"]["Id"];
      documentTitle: string;
      locale: components["schemas"]["Locale"];
      status: components["schemas"]["DocumentAnnotationThreadStatus"];
      anchor: components["schemas"]["DocumentAnnotationAnchor"];
      latestCommentId: components["schemas"]["Id"];
      latestCommentExcerpt: string;
      latestCommentAuthor:
        components["schemas"]["DocumentAnnotationUserSummary"] | null;
      /** Format: date-time */
      latestActivityAt: string;
      unread: boolean;
      unreadMentionCount: number;
    };
    AnnotationInboxList: {
      items: components["schemas"]["AnnotationInboxItem"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      unreadMentionCount: number;
      total?: number;
    };
    MarkProjectAnnotationInboxReadRequest: {
      threadIds?: components["schemas"]["Id"][];
      markAll?: boolean;
    };
    MarkProjectAnnotationInboxReadResponse: {
      markedCount: number;
      unreadMentionCount: number;
    };
    AnnotationRootCommentUndeletableProblem: {
      /** @constant */
      type: "urn:docfabric:problem:annotation-root-comment-undeletable";
      /** @constant */
      title: "Root annotation comment cannot be deleted directly";
      /** @constant */
      status: 409;
      /** @constant */
      code: "ANNOTATION_ROOT_COMMENT_UNDELETABLE";
      traceId: components["schemas"]["Id"];
    };
    AnnotationMentionForbiddenProblem: {
      /** @constant */
      type: "urn:docfabric:problem:annotation-mention-forbidden";
      /** @constant */
      title: "One or more mentioned users cannot access this document";
      /** @constant */
      status: 422;
      /** @constant */
      code: "ANNOTATION_MENTION_FORBIDDEN";
      traceId: components["schemas"]["Id"];
      forbiddenUserIds: components["schemas"]["Id"][];
    };
    AnnotationCreateConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    AnnotationCommentDeleteProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["AnnotationRootCommentUndeletableProblem"];
    AnnotationMentionInvalidProblem:
      | components["schemas"]["InvalidProblem"]
      | components["schemas"]["AnnotationMentionForbiddenProblem"];
    CreateProjectDrawingRequest: {
      title?: string;
      schemaJson: string;
      svgContent: string;
      pngBase64?: string | null;
      widthPx: number;
      heightPx: number;
    };
    CreateDrawingRevisionRequest: {
      title?: string;
      schemaJson: string;
      svgContent: string;
      pngBase64?: string | null;
      widthPx: number;
      heightPx: number;
    };
    DrawingRevision: {
      drawingId: components["schemas"]["Id"];
      version: components["schemas"]["RevisionNumber"];
      title: string;
      widthPx: number;
      heightPx: number;
      svgSha256: components["schemas"]["Sha256"];
      hasPng: boolean;
      /** Format: date-time */
      createdAt: string;
    };
    DrawingRevisionSchema: {
      drawingId: components["schemas"]["Id"];
      version: components["schemas"]["RevisionNumber"];
      title: string;
      schemaJson: string;
      schemaSha256: components["schemas"]["Sha256"];
    };
    DrawingSchemaInvalidProblem: {
      /** @constant */
      type: "urn:docfabric:problem:drawing-schema-invalid";
      /** @constant */
      title: "Drawing schema is invalid";
      /** @constant */
      status: 422;
      /** @constant */
      code: "DRAWING_SCHEMA_INVALID";
      traceId: components["schemas"]["Id"];
    };
    DrawingSvgUnsafeProblem: {
      /** @constant */
      type: "urn:docfabric:problem:drawing-svg-unsafe";
      /** @constant */
      title: "Drawing SVG failed safety validation";
      /** @constant */
      status: 422;
      /** @constant */
      code: "DRAWING_SVG_UNSAFE";
      traceId: components["schemas"]["Id"];
    };
    DrawingPayloadTooLargeProblem: {
      /** @constant */
      type: "urn:docfabric:problem:drawing-payload-too-large";
      /** @constant */
      title: "Drawing payload too large";
      /** @constant */
      status: 413;
      /** @constant */
      code: "DRAWING_PAYLOAD_TOO_LARGE";
      traceId: components["schemas"]["Id"];
      /** @enum {string} */
      part: "schema_json" | "svg_content" | "png_base64";
      limitBytes: number;
    };
    DrawingWriteConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"];
    DrawingRejectedProblem:
      | components["schemas"]["DrawingSchemaInvalidProblem"]
      | components["schemas"]["DrawingSvgUnsafeProblem"]
      | components["schemas"]["InvalidProblem"];
    SiteDistributionSettings: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      robotsDisallowAll: boolean;
      robotsExtraRules: string;
      llmsTxtEnabled: boolean;
      llmsFullTxtEnabled: boolean;
      llmsFullMaxBytes: number;
      markdownEndpointsEnabled: boolean;
      mcpEnabled: boolean;
      updatedAt: string | null;
    };
    ReplaceSiteDistributionSettings: {
      robotsDisallowAll: boolean;
      robotsExtraRules: string;
      llmsTxtEnabled: boolean;
      llmsFullTxtEnabled: boolean;
      llmsFullMaxBytes: number;
      markdownEndpointsEnabled: boolean;
      mcpEnabled: boolean;
    };
    /**
     * @description HTTP redirect status code (`301`, `302`, `307`, or `308`) emitted for a matched Site path redirect rule.
     * @enum {integer}
     */
    SiteRedirectStatusCode: 301 | 302 | 307 | 308;
    SiteRedirect: {
      redirectId: components["schemas"]["Id"];
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      sourcePath: string;
      targetPath: string;
      statusCode: components["schemas"]["SiteRedirectStatusCode"];
      note: string;
      etag: components["schemas"]["StrongETag"];
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    SiteRedirectList: {
      siteId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      total: number;
      items: components["schemas"]["SiteRedirect"][];
      nextCursor: null | components["schemas"]["CursorToken"];
    };
    CreateSiteRedirect: {
      sourcePath: string;
      targetPath: string;
      statusCode?: components["schemas"]["SiteRedirectStatusCode"];
      note?: string;
    };
    UpdateSiteRedirect: {
      sourcePath?: string;
      targetPath?: string;
      statusCode?: components["schemas"]["SiteRedirectStatusCode"];
      note?: string;
    };
    RuntimeSiteDistribution: {
      robotsDisallowAll: boolean;
      robotsExtraRules: string;
      llmsTxtEnabled: boolean;
      llmsFullTxtEnabled: boolean;
      llmsFullMaxBytes: number;
      markdownEndpointsEnabled: boolean;
      mcpEnabled: boolean;
    };
    RuntimeRedirectDirective: {
      statusCode: components["schemas"]["SiteRedirectStatusCode"];
      location: string;
    };
    SiteRedirectConflictProblem: {
      /** @constant */
      type: "urn:docfabric:problem:site-redirect-conflict";
      /** @constant */
      title: "Site redirect source path already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "SITE_REDIRECT_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    SiteRedirectCycleProblem: {
      /** @constant */
      type: "urn:docfabric:problem:site-redirect-cycle";
      /** @constant */
      title: "Site redirect forms a cycle";
      /** @constant */
      status: 422;
      /** @constant */
      code: "SITE_REDIRECT_CYCLE";
      traceId: components["schemas"]["Id"];
      errors?: components["schemas"]["InputIssue"][];
    };
    SiteRedirectLimitExceededProblem: {
      /** @constant */
      type: "urn:docfabric:problem:site-redirect-limit-exceeded";
      /** @constant */
      title: "Site redirect rule limit exceeded";
      /** @constant */
      status: 422;
      /** @constant */
      code: "SITE_REDIRECT_LIMIT_EXCEEDED";
      traceId: components["schemas"]["Id"];
    };
    SiteRedirectCreateConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["KeyReusedProblem"]
      | components["schemas"]["KeyPendingProblem"]
      | components["schemas"]["SiteRedirectConflictProblem"];
    SiteRedirectUpdateConflictProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["SiteRedirectConflictProblem"];
    SiteRedirectRejectedProblem:
      | components["schemas"]["InvalidProblem"]
      | components["schemas"]["SiteRedirectCycleProblem"]
      | components["schemas"]["SiteRedirectLimitExceededProblem"];
    SiteRedirectUpdateRejectedProblem:
      | components["schemas"]["InvalidProblem"]
      | components["schemas"]["SiteRedirectCycleProblem"];
    /**
     * @description Outbound notification delivery channel (`webhook`, `feishu`, `wecom`, `dingtalk`, `slack`, or `smtp`).
     * @enum {string}
     */
    WebhookSubscriptionChannel:
      "webhook" | "feishu" | "wecom" | "dingtalk" | "slack" | "smtp";
    /**
     * @description Asynchronous webhook delivery attempt state (`pending`, `succeeded`, or `dead`).
     * @enum {string}
     */
    WebhookDeliveryState: "pending" | "succeeded" | "dead";
    /**
     * @description Transport security mode (`starttls`, `tls`, or `none`) for Organization SMTP notification settings.
     * @enum {string}
     */
    NotificationSmtpSecurity: "starttls" | "tls" | "none";
    /**
     * @description Closed catalogue of user-subscribable business notification events (`ADR-071`).
     * @enum {string}
     */
    WebhookBusinessEventKind:
      | "revision.submitted"
      | "revision.returned"
      | "revision.approved"
      | "annotation.mentioned"
      | "site.activated"
      | "site.build_failed"
      | "document.expiring"
      | "document.expired";
    /**
     * @description Business kind of a delivery, or `subscription.test` for the synthetic event that `POST .../tests` enqueues. The test kind is never produced by a business event source and cannot be selected in `eventFilters.business`.
     * @enum {string}
     */
    WebhookDeliveryEventKind:
      | "revision.submitted"
      | "revision.returned"
      | "revision.approved"
      | "annotation.mentioned"
      | "site.activated"
      | "site.build_failed"
      | "document.expiring"
      | "document.expired"
      | "subscription.test";
    WebhookEventFilters: {
      /** @description Closed subset of business event kinds this subscription accepts; an empty array accepts no business event. */
      business: components["schemas"]["WebhookBusinessEventKind"][];
      /** @description Also subscribe to every raw `core.change.v1` outbox event, which carries metadata and version numbers but no content snapshot. */
      raw: boolean;
    };
    WebhookSubscription: {
      subscriptionId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      /** @description Owning Project of a Project-scoped subscription; null for an Organization-scoped subscription, which observes every Project. */
      projectId?: components["schemas"]["Id"] | null;
      name: string;
      channel: components["schemas"]["WebhookSubscriptionChannel"];
      /** @description Delivery endpoint of every non-`smtp` channel; null for `smtp`, which renders to `recipients`. Never carries userinfo and is shown only to an administrator of this scope. */
      targetUrl?: string | null;
      /** @description SMTP recipients of a `smtp` subscription; null otherwise. */
      recipients?: string[] | null;
      eventFilters: components["schemas"]["WebhookEventFilters"];
      enabled: boolean;
      /** @description Masked leading characters of the stored signing secret, or null when the channel has no secret. The secret itself and its ciphertext are never returned by any read. */
      secretPrefix?: string | null;
      hasSecret: boolean;
      /** @description Opaque subscription metadata basis, returned as the strong ETag. Resend the exact value in `If-Match` to update; a concurrent change rotates it and turns the write into `412 RESOURCE_CONFLICT`. */
      metadataVersion: string;
      createdByUserId: components["schemas"]["Id"];
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    WebhookSubscriptionCreateRequest: {
      name: string;
      channel: components["schemas"]["WebhookSubscriptionChannel"];
      /** @description Required for every non-`smtp` channel and rejected for `smtp`. Absolute `http(s)` only, without userinfo or fragment; a query string is allowed because IM bot URLs carry their credential there and is never repeated in an error summary. Rejected at write time when the host is a loopback or metadata name or a literal loopback, private, link-local or metadata address, and again at delivery time when it resolves to such an address. */
      targetUrl?: string;
      /** @description Required for `smtp` and rejected for every other channel. */
      recipients?: string[];
      eventFilters?: components["schemas"]["WebhookEventFilters"];
      /** @description Write-only signing secret supplied once at creation and used only to sign channel requests (required for `webhook`, optional for `feishu`/`wecom`/`dingtalk`, rejected for `slack`/`smtp`). It is stored as ciphertext, returned once by this response and never returned by any later read. */
      secret?: string;
      /**
       * @description New subscriptions start enabled unless this is false.
       * @default true
       */
      enabled: boolean;
    };
    WebhookSubscriptionUpdateRequest: {
      name?: string;
      enabled?: boolean;
      /** @description Replaces the stored endpoint under the same SSRF rules; only valid for the current channel and rejected for `smtp`. */
      targetUrl?: string;
      /** @description Replaces the SMTP recipient list; only valid for `smtp`. */
      recipients?: string[];
      eventFilters?: components["schemas"]["WebhookEventFilters"];
    };
    WebhookSubscriptionCreated: {
      subscription: components["schemas"]["WebhookSubscription"];
      /** @description Plaintext signing secret returned only in this creation response; null when the channel stores no secret. No later read can retrieve it and only its ciphertext is persisted. */
      secret?: string | null;
    };
    WebhookSubscriptionSecret: {
      subscriptionId: components["schemas"]["Id"];
      /** @description Plaintext replacement secret returned only in this rotation response; the previous secret stops signing immediately. */
      secret: string;
      /** @description Masked leading characters shown by every later read. */
      secretPrefix: string;
      /** @description New subscription metadata basis returned as the strong ETag. */
      metadataVersion: string;
    };
    WebhookTestDelivery: {
      deliveryId: components["schemas"]["Id"];
      state: components["schemas"]["WebhookDeliveryState"];
    };
    WebhookDelivery: {
      deliveryId: components["schemas"]["Id"];
      subscriptionId: components["schemas"]["Id"];
      organizationId: components["schemas"]["Id"];
      /** @description Owning Project of the event; null for an Organization event. */
      projectId?: components["schemas"]["Id"] | null;
      /** @description `notification.event.v1` for a business event, `core.change.v1` for a raw subscription. */
      eventType: string;
      /** @description Business kind, `subscription.test` for a synthetic test delivery, or null for a raw `core.change.v1` event. */
      eventKind?: components["schemas"]["WebhookDeliveryEventKind"] | null;
      state: components["schemas"]["WebhookDeliveryState"];
      attempts: number;
      maxAttempts: number;
      /** Format: date-time */
      availableAt: string;
      lastAttemptAt?: string | null;
      completedAt?: string | null;
      /** @description Channel HTTP status of the last attempt, when there was one. */
      responseStatus?: number | null;
      /** @description Closed adapter code (`CHANNEL_CONFIG_INVALID`, `CHANNEL_AUTH_FAILED`, `CHANNEL_RATE_LIMITED`, `CHANNEL_UNAVAILABLE`, `CHANNEL_RESPONSE_INVALID`, `SSRF_BLOCKED`, `PAYLOAD_TOO_LARGE`, `INTERNAL_ERROR`), never the channel response. */
      errorCode?: string | null;
      /** @description Redacted failure summary; never a body, secret or token. */
      errorMessage?: string | null;
      durationMs?: number | null;
      /** @description True for a synthetic test delivery; it is never retried. */
      isTest: boolean;
      /** Format: date-time */
      createdAt: string;
    };
    WebhookSubscriptionList: {
      nextCursor?: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["WebhookSubscription"][];
      total?: number;
    };
    WebhookDeliveryList: {
      nextCursor?: components["schemas"]["CursorToken"] | null;
      items: components["schemas"]["WebhookDelivery"][];
      total?: number;
    };
    NotificationSmtpSettings: {
      organizationId: components["schemas"]["Id"];
      /** @description SMTP host; empty until the first successful write. */
      host: string;
      port: number;
      username?: string | null;
      hasPassword: boolean;
      /** @description Envelope sender; empty until the first successful write. */
      fromAddress: string;
      fromName?: string | null;
      security: components["schemas"]["NotificationSmtpSecurity"];
      enabled: boolean;
      /** @description Opaque settings basis returned as the strong ETag; a concurrent administrator write rotates it. */
      metadataVersion: string;
      /** Format: date-time */
      updatedAt: string;
    };
    NotificationSmtpSettingsUpdateRequest: {
      host: string;
      port: number;
      /** @description Authentication user; null clears the stored credential pair and must be accompanied by a null or omitted `password`. */
      username?: string | null;
      /** @description Write-only SMTP password; omitted keeps the stored one, null clears it, and responses only ever return `hasPassword`. */
      password?: string | null;
      fromAddress: string;
      fromName?: string | null;
      security: components["schemas"]["NotificationSmtpSecurity"];
      enabled: boolean;
    };
    ProjectCounts: {
      projectId: components["schemas"]["Id"];
      spaces: number;
      documents: number;
      pendingReviewDocuments: number;
      faqs: number;
      snippets: number;
      assets: number;
      apiDefinitions: number;
      sites: number;
      members: number;
      assignedToMeDocuments?: number;
      ownedByMeDocuments?: number;
    };
    OrganizationCounts: {
      organizationId: components["schemas"]["Id"];
      projects: number;
      teams: number;
      members: number;
      oidcConfigured: boolean;
      oidcEnabled: boolean;
    };
    CliDownloadFileName: string;
    CliDownload: {
      fileName: components["schemas"]["CliDownloadFileName"];
      /** @enum {string} */
      os: "linux" | "darwin" | "windows";
      /** @enum {string} */
      arch: "amd64" | "arm64";
      size: number;
      /** @description Lowercase hex SHA-256 of the exact downloadable bytes */
      sha256: string;
    };
    CliDownloadList: {
      /** @description False when this deployment carries no CLI builds (DOCFABRIC_CLI_DIST_DIR unset or absent); `files` is then empty. */
      available: boolean;
      /** @description Version stamped into the bundled builds; null when unavailable. */
      version: string | null;
      files: components["schemas"]["CliDownload"][];
    };
    /** @description Built-in template category key (prd, sop, postmortem, release_notes, custom) or Project custom category identifier (tcat_*). */
    DocumentTemplateCategory: string;
    /**
     * @description Origin of a template category; built-in entries are read-only.
     * @enum {string}
     */
    DocumentTemplateCategorySource: "builtin" | "project";
    DocumentTemplateCategoryItem: {
      categoryId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      name: string;
      source: components["schemas"]["DocumentTemplateCategorySource"];
      sortOrder: number;
      templateCount: number;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    DocumentTemplateCategoryList: {
      items: components["schemas"]["DocumentTemplateCategoryItem"][];
    };
    CreateDocumentTemplateCategory: {
      name: string;
      sortOrder?: number;
    };
    UpdateDocumentTemplateCategory: {
      name: string;
      sortOrder?: number;
    };
    TemplateCategoryNameConflictProblem: {
      /** @constant */
      type: "urn:docfabric:problem:template-category-name-conflict";
      /** @constant */
      title: "Template category name already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "TEMPLATE_CATEGORY_NAME_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    BuiltinTemplateCategoryReadOnlyProblem: {
      /** @constant */
      type: "urn:docfabric:problem:builtin-template-category-read-only";
      /** @constant */
      title: "Builtin template category is read-only";
      /** @constant */
      status: 409;
      /** @constant */
      code: "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY";
      traceId: components["schemas"]["Id"];
    };
    TemplateCategoryOperationProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["BuiltinTemplateCategoryReadOnlyProblem"]
      | components["schemas"]["TemplateCategoryNameConflictProblem"];
    /**
     * @description List scope filter for project-level, space-scoped and built-in templates.
     * @enum {string}
     */
    DocumentTemplateScope: "all" | "project" | "space";
    /**
     * @description Origin of a template; builtin seeds use reserved builtin_* identifiers and are read-only.
     * @enum {string}
     */
    DocumentTemplateSource: "builtin" | "project" | "space";
    DocumentTemplateWarning: {
      /** @enum {string} */
      code:
        | "document_link_unavailable"
        | "missing_snippet_inlined"
        | "template_meta_fallback";
      message: string;
      targetId?: components["schemas"]["NullableId"];
    };
    DocumentTemplateSummary: {
      templateId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["NullableId"];
      /** @description Trimmed template name; case-insensitively unique within its scope. */
      name: string;
      description: string;
      category: components["schemas"]["DocumentTemplateCategory"];
      /** @description Display label of the built-in or Project custom category. */
      categoryName?: string;
      locale: components["schemas"]["Locale"];
      defaultAudience: components["schemas"]["Audience"];
      titlePattern: string;
      source: components["schemas"]["DocumentTemplateSource"];
      createdByUserId: components["schemas"]["NullableId"];
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    DocumentTemplate: {
      templateId: components["schemas"]["Id"];
      projectId: components["schemas"]["Id"];
      spaceId: components["schemas"]["NullableId"];
      /** @description Trimmed template name; case-insensitively unique within its scope. */
      name: string;
      description: string;
      category: components["schemas"]["DocumentTemplateCategory"];
      /** @description Display label of the built-in or Project custom category. */
      categoryName?: string;
      locale: components["schemas"]["Locale"];
      defaultAudience: components["schemas"]["Audience"];
      titlePattern: string;
      source: components["schemas"]["DocumentTemplateSource"];
      body: components["schemas"]["EditorialKDoc"];
      createdByUserId: components["schemas"]["NullableId"];
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
      /** @description Optional degradation warnings returned by save-as-template or import. */
      warnings?: components["schemas"]["DocumentTemplateWarning"][];
    };
    DocumentTemplateList: {
      items: components["schemas"]["DocumentTemplateSummary"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
      total?: number;
    };
    CreateDocumentTemplate: {
      /** @description Omit or null for a Project-shared template; otherwise the target Space in the path Project. */
      spaceId?: components["schemas"]["NullableId"];
      name: string;
      description?: string;
      category?: components["schemas"]["DocumentTemplateCategory"];
      locale: components["schemas"]["Locale"];
      defaultAudience?: components["schemas"]["Audience"];
      titlePattern?: string;
      body: components["schemas"]["EditorialKDoc"];
    };
    ReplaceDocumentTemplate: {
      name: string;
      description: string;
      category: components["schemas"]["DocumentTemplateCategory"];
      locale: components["schemas"]["Locale"];
      defaultAudience: components["schemas"]["Audience"];
      titlePattern: string;
      body: components["schemas"]["EditorialKDoc"];
    };
    CreateDocumentFromTemplate: {
      /** @description Unarchived Space in the path Project where the draft Document is created. */
      targetSpaceId: components["schemas"]["Id"];
      title: components["schemas"]["Name"];
      /** @description Optional override; defaults to the template locale. */
      locale?: components["schemas"]["Locale"];
      /** @description Optional override; defaults to the template defaultAudience. */
      audience?: components["schemas"]["Audience"];
      slug?: components["schemas"]["ContentSlug"];
      ownerUserId?: components["schemas"]["NullableId"];
      parentNodeId?: components["schemas"]["NullableId"];
      position?: number;
    };
    SaveDocumentAsTemplate: {
      name: string;
      description?: string;
      category?: components["schemas"]["DocumentTemplateCategory"];
      /** @description Source Document Locale WorkingCopy saved into the template. */
      locale: components["schemas"]["Locale"];
      /** @description Omit or null for a Project-shared template; otherwise a Space in the source Document Project. */
      spaceId?: components["schemas"]["NullableId"];
      defaultAudience?: components["schemas"]["Audience"];
      titlePattern?: string;
    };
    /** @description Multipart .dfpkg V1 upload for template import. Explicit metadata fields override manifest.templateMeta; multi-locale packages require locale. */
    ImportDocumentTemplatePackage: {
      /** Format: binary */
      file: string;
      fileName: string;
      /** @description Required when the package contains multiple Locales. */
      locale?: components["schemas"]["Locale"];
      /** @description Omit for a Project-shared template; otherwise the target Space in the path Project. */
      spaceId?: components["schemas"]["Id"];
      name?: string;
      description?: string;
      category?: components["schemas"]["DocumentTemplateCategory"];
      defaultAudience?: components["schemas"]["Audience"];
      titlePattern?: string;
      /**
       * @description Explicitly inline-expand missing snippet references for an Editor (ADR-078 D6); omitted or false rejects Editor auto-approval with 422.
       * @default false
       */
      inlineMissingSnippets: boolean;
    };
    TemplateNameConflictProblem: {
      /** @constant */
      type: "urn:docfabric:problem:template-name-conflict";
      /** @constant */
      title: "Template name already exists";
      /** @constant */
      status: 409;
      /** @constant */
      code: "TEMPLATE_NAME_CONFLICT";
      traceId: components["schemas"]["Id"];
    };
    BuiltinTemplateReadOnlyProblem: {
      /** @constant */
      type: "urn:docfabric:problem:builtin-template-read-only";
      /** @constant */
      title: "Builtin template is read-only";
      /** @constant */
      status: 409;
      /** @constant */
      code: "BUILTIN_TEMPLATE_READ_ONLY";
      traceId: components["schemas"]["Id"];
    };
    TemplateOperationProblem:
      | components["schemas"]["ArchivedProblem"]
      | components["schemas"]["BuiltinTemplateReadOnlyProblem"]
      | components["schemas"]["TemplateNameConflictProblem"];
    /**
     * @description Closed bulk action vocabulary. Batch approve and batch publish are deliberately absent and must be rejected as invalid input.
     * @enum {string}
     */
    BulkDocumentAction:
      | "assign_owner"
      | "set_governance_dates"
      | "set_audience"
      | "move_to_node"
      | "submit_review"
      | "move_to_trash";
    /**
     * @description Optional explicit clear instruction for a nullable governance field in a bulk action.
     * @enum {string}
     */
    BulkClearField: "owner_user_id" | "review_date" | "expiration_date";
    BulkDocumentOperation: {
      action: components["schemas"]["BulkDocumentAction"];
      documentIds: components["schemas"]["Id"][];
      /** @description Target Locale for variant-scoped actions (set_audience, submit_review). */
      locale?: components["schemas"]["Locale"];
      targetParentNodeId?: components["schemas"]["NullableId"];
      ownerUserId?: components["schemas"]["NullableId"];
      reviewDate?: components["schemas"]["NullableBusinessDate"];
      expirationDate?: components["schemas"]["NullableBusinessDate"];
      audience?: components["schemas"]["Audience"];
      /** @description For set_audience, apply atomically to all live Locale variants or fail the item. */
      applyAllVariants?: boolean;
      reviewerUserId?: components["schemas"]["NullableId"];
      clearFields?: components["schemas"]["BulkClearField"][];
    };
    BulkDocumentOperationItem: {
      documentId: components["schemas"]["Id"];
      locale?: components["schemas"]["Locale"];
      ok: boolean;
      /** @description Per-item HTTP-equivalent outcome status (200/201 success, 400/404/409/422 failure). */
      status: number;
      /** @description Stable problem code when ok=false. */
      code?: string;
      /** @description Safe per-item explanation without leaking hidden identities. */
      detail?: string;
    };
    BulkDocumentOperationResult: {
      action: components["schemas"]["BulkDocumentAction"];
      total: number;
      succeeded: number;
      failed: number;
      items: components["schemas"]["BulkDocumentOperationItem"][];
    };
    /**
     * @description Project policy for open annotations during approval: off ignores them, warn reports unresolvedAnnotationCount but allows approval, block rejects approval with 409 UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL. Default is warn for zero behavior change on existing Projects.
     * @default warn
     * @enum {string}
     */
    UnresolvedAnnotationPolicy: "off" | "warn" | "block";
    RejectionTemplate: {
      id: components["schemas"]["Id"];
      title: string;
      body: string;
    };
    ProjectEditorialSettings: {
      projectId: components["schemas"]["Id"];
      /** @default warn */
      unresolvedAnnotationPolicy: components["schemas"]["UnresolvedAnnotationPolicy"];
      rejectionTemplates: components["schemas"]["RejectionTemplate"][];
      updatedAt: string | null;
    };
    ReplaceProjectEditorialSettings: {
      unresolvedAnnotationPolicy: components["schemas"]["UnresolvedAnnotationPolicy"];
      rejectionTemplates: components["schemas"]["RejectionTemplate"][];
    };
    EditorialReviewerCandidate: {
      userId: components["schemas"]["Id"];
      displayName: components["schemas"]["Name"];
      username: components["schemas"]["Username"] | null;
    };
    EditorialReviewerCandidateList: {
      items: components["schemas"]["EditorialReviewerCandidate"][];
      nextCursor: components["schemas"]["CursorToken"] | null;
    };
    AssignEditorialReviewer: {
      /** @description Active Project member with live approve permission for the Document; null clears the assignment. */
      reviewerUserId: components["schemas"]["NullableId"];
    };
    UnresolvedAnnotationsBlockApprovalProblem: {
      /** @constant */
      type: "urn:docfabric:problem:unresolved-annotations-block-approval";
      /** @constant */
      title: "Unresolved annotations block approval";
      /** @constant */
      status: 409;
      /** @constant */
      code: "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL";
      traceId: components["schemas"]["Id"];
      unresolvedCount: number;
    };
    /** @description Opaque ID; preserve on edits and conversions. Whole-document uniqueness and cross-save stability require semantic validation. */
    KDoc_id: string;
    KDoc_block:
      | components["schemas"]["KDoc_heading"]
      | components["schemas"]["KDoc_paragraph"]
      | components["schemas"]["KDoc_blockquote"]
      | components["schemas"]["KDoc_codeBlock"]
      | components["schemas"]["KDoc_divider"]
      | components["schemas"]["KDoc_bulletList"]
      | components["schemas"]["KDoc_orderedList"]
      | components["schemas"]["KDoc_taskList"]
      | components["schemas"]["KDoc_image"]
      | components["schemas"]["KDoc_attachment"]
      | components["schemas"]["KDoc_table"]
      | components["schemas"]["KDoc_callout"]
      | components["schemas"]["KDoc_steps"]
      | components["schemas"]["KDoc_tabs"]
      | components["schemas"]["KDoc_details"]
      | components["schemas"]["KDoc_snippetRef"]
      | components["schemas"]["KDoc_documentRef"]
      | components["schemas"]["KDoc_apiRef"]
      | components["schemas"]["KDoc_embed"]
      | components["schemas"]["KDoc_mathBlock"]
      | components["schemas"]["KDoc_mermaidBlock"]
      | components["schemas"]["KDoc_drawingBlock"]
      | components["schemas"]["KDoc_columns"];
    KDoc_inline:
      | components["schemas"]["KDoc_text"]
      | components["schemas"]["KDoc_hardBreak"]
      | components["schemas"]["KDoc_mention"]
      | components["schemas"]["KDoc_inlineMath"];
    KDoc_heading: {
      /** @constant */
      type: "heading";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        level: number;
        /** @enum {unknown} */
        align?: "left" | "center" | "right" | "justify";
        indent?: number;
        /** @description Whether multi-level automatic heading numbering is enabled. */
        numbering?: boolean;
        /** @description Optional custom starting number at this heading's level. */
        numberingStart?: number;
      };
      content: components["schemas"]["KDoc_inline"][];
    };
    KDoc_paragraph: {
      /** @constant */
      type: "paragraph";
      id: components["schemas"]["KDoc_id"];
      attrs?: {
        /** @enum {unknown} */
        align?: "left" | "center" | "right" | "justify";
        indent?: number;
      };
      content: components["schemas"]["KDoc_inline"][];
    };
    KDoc_blockquote: {
      /** @constant */
      type: "blockquote";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_codeBlock: {
      /** @constant */
      type: "codeBlock";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        language?: string;
        wrap?: boolean;
      };
      content: components["schemas"]["KDoc_codeText"][];
    };
    KDoc_codeText: {
      /** @constant */
      type: "text";
      text: string;
    };
    KDoc_divider: {
      /** @constant */
      type: "divider";
      id: components["schemas"]["KDoc_id"];
    };
    KDoc_bulletList: {
      /** @constant */
      type: "bulletList";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_listItem"][];
    };
    KDoc_orderedList: {
      /** @constant */
      type: "orderedList";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        start: number;
      };
      content: components["schemas"]["KDoc_listItem"][];
    };
    KDoc_listItem: {
      /** @constant */
      type: "listItem";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_taskList: {
      /** @constant */
      type: "taskList";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_taskItem"][];
    };
    KDoc_taskItem: {
      /** @constant */
      type: "taskItem";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        checked: boolean;
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_image: {
      /** @constant */
      type: "image";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        assetId: components["schemas"]["KDoc_id"];
        altText?: string;
        /** @description Display width in whole CSS px (1..2000); presentation-only. */
        width?: number;
        /** @description Display height in whole CSS px (1..2000); presentation-only. */
        height?: number;
        /**
         * @description Horizontal placement inside the image block; absent means left.
         * @enum {unknown}
         */
        align?: "left" | "center" | "right";
      };
    };
    KDoc_attachment: {
      /** @constant */
      type: "attachment";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        assetId: components["schemas"]["KDoc_id"];
      };
    };
    KDoc_table: {
      /** @constant */
      type: "table";
      id: components["schemas"]["KDoc_id"];
      attrs?: {
        /**
         * @description Outer table frame style; omitted means the renderer default.
         * @enum {unknown}
         */
        borderStyle?: "none" | "solid" | "dashed" | "dotted";
        /** @description Outer table frame width in whole CSS px. */
        borderWidth?: number;
        /** @description Outer table frame color as 6-digit hex. */
        borderColor?: string;
        /** @description Outer table frame opacity percentage; omitted means 100. */
        borderOpacity?: number;
      };
      content: components["schemas"]["KDoc_tableRow"][];
    };
    KDoc_tableRow: {
      /** @constant */
      type: "tableRow";
      id: components["schemas"]["KDoc_id"];
      content: (
        | components["schemas"]["KDoc_tableCell"]
        | components["schemas"]["KDoc_tableHeader"]
      )[];
    };
    KDoc_tableCell: {
      /** @constant */
      type: "tableCell";
      id: components["schemas"]["KDoc_id"];
      attrs?: {
        /** @description Number of grid columns the cell spans (merge width). */
        colspan?: number;
        /** @description Number of grid rows the cell spans (merge height). */
        rowspan?: number;
        /** @description Display width in whole CSS px for each column the cell spans, one resolved entry per spanned column (no null entries). */
        colwidth?: number[];
        /** @description Cell background color as 6-digit hex. */
        backgroundColor?: string;
        /** @description Cell background opacity percentage; omitted means 100. */
        backgroundOpacity?: number;
        /**
         * @description Cell border style on all four sides; omitted means the renderer default.
         * @enum {unknown}
         */
        borderStyle?: "none" | "solid" | "dashed" | "dotted";
        /** @description Cell border width in whole CSS px on all four sides. */
        borderWidth?: number;
        /** @description Cell border color as 6-digit hex. */
        borderColor?: string;
        /** @description Cell border opacity percentage; omitted means 100. */
        borderOpacity?: number;
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_tableHeader: {
      /** @constant */
      type: "tableHeader";
      id: components["schemas"]["KDoc_id"];
      attrs?: {
        /** @description Number of grid columns the cell spans (merge width). */
        colspan?: number;
        /** @description Number of grid rows the cell spans (merge height). */
        rowspan?: number;
        /** @description Display width in whole CSS px for each column the cell spans, one resolved entry per spanned column (no null entries). */
        colwidth?: number[];
        /** @description Cell background color as 6-digit hex. */
        backgroundColor?: string;
        /** @description Cell background opacity percentage; omitted means 100. */
        backgroundOpacity?: number;
        /**
         * @description Cell border style on all four sides; omitted means the renderer default.
         * @enum {unknown}
         */
        borderStyle?: "none" | "solid" | "dashed" | "dotted";
        /** @description Cell border width in whole CSS px on all four sides. */
        borderWidth?: number;
        /** @description Cell border color as 6-digit hex. */
        borderColor?: string;
        /** @description Cell border opacity percentage; omitted means 100. */
        borderOpacity?: number;
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_callout: {
      /** @constant */
      type: "callout";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        /** @enum {unknown} */
        kind: "info" | "tip" | "warning" | "danger";
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_steps: {
      /** @constant */
      type: "steps";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_step"][];
    };
    KDoc_step: {
      /** @constant */
      type: "step";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_tabs: {
      /** @constant */
      type: "tabs";
      id: components["schemas"]["KDoc_id"];
      content: components["schemas"]["KDoc_tab"][];
    };
    KDoc_tab: {
      /** @constant */
      type: "tab";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        label: string;
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_details: {
      /** @constant */
      type: "details";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        summary: string;
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_columns: {
      /** @constant */
      type: "columns";
      id: components["schemas"]["KDoc_id"];
      attrs?: {
        /** @description Gap between columns in whole CSS px (0..64); omitted means renderer default. */
        gap?: number;
      };
      content: components["schemas"]["KDoc_column"][];
    };
    KDoc_column: {
      /** @constant */
      type: "column";
      id: components["schemas"]["KDoc_id"];
      attrs?: {
        /** @description Relative column width percentage (10..90); omitted means equal width. */
        width?: number;
      };
      content: components["schemas"]["KDoc_block"][];
    };
    KDoc_snippetRef: {
      /** @constant */
      type: "snippetRef";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        snippetId: components["schemas"]["KDoc_id"];
        /** @description Exact revision number; approved state and ownership must be checked by the service. */
        revision: number;
      };
    };
    KDoc_documentRef: {
      /** @constant */
      type: "documentRef";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        documentId: components["schemas"]["KDoc_id"];
        blockId?: components["schemas"]["KDoc_id"];
      };
    };
    KDoc_apiRef: {
      /** @constant */
      type: "apiRef";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        apiDefinitionId: components["schemas"]["KDoc_id"];
        operationId?: string;
      };
    };
    KDoc_embed: {
      /** @constant */
      type: "embed";
      id: components["schemas"]["KDoc_id"];
      attrs:
        | {
            /** @constant */
            provider: "youtube";
            resourceId: string;
          }
        | {
            /** @constant */
            provider: "vimeo";
            resourceId: string;
          };
    };
    KDoc_mathBlock: {
      /** @constant */
      type: "mathBlock";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        /** @description LaTeX formula source for display-mode math block. */
        latex: string;
        /**
         * @description Horizontal placement inside the math block; omitted means center.
         * @enum {unknown}
         */
        align?: "left" | "center" | "right";
      };
    };
    KDoc_mermaidBlock: {
      /** @constant */
      type: "mermaidBlock";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        /** @description Mermaid diagram source code. */
        code: string;
        /**
         * @description Horizontal placement inside the mermaid block; omitted means center.
         * @enum {unknown}
         */
        align?: "left" | "center" | "right";
      };
    };
    KDoc_drawingBlock: {
      /** @constant */
      type: "drawingBlock";
      id: components["schemas"]["KDoc_id"];
      attrs: {
        drawingId: components["schemas"]["KDoc_id"];
        version: number;
        title?: string;
        /** @description Display width in whole CSS px (1..2000); presentation-only. */
        width?: number;
        /**
         * @description Horizontal placement inside the drawing block; omitted means center.
         * @enum {unknown}
         */
        align?: "left" | "center" | "right";
      };
    };
    KDoc_text: {
      /** @constant */
      type: "text";
      text: string;
      marks?: components["schemas"]["KDoc_mark"][];
    };
    KDoc_hardBreak: {
      /** @constant */
      type: "hardBreak";
    };
    KDoc_mention: {
      /** @constant */
      type: "mention";
      attrs: {
        userId: components["schemas"]["KDoc_id"];
      };
    };
    KDoc_inlineMath: {
      /** @constant */
      type: "inlineMath";
      attrs: {
        /** @description Non-empty LaTeX formula source for inline math. */
        latex: string;
      };
    };
    KDoc_mark:
      | components["schemas"]["KDoc_bold"]
      | components["schemas"]["KDoc_italic"]
      | components["schemas"]["KDoc_underline"]
      | components["schemas"]["KDoc_strike"]
      | components["schemas"]["KDoc_code"]
      | components["schemas"]["KDoc_highlight"]
      | components["schemas"]["KDoc_link"]
      | components["schemas"]["KDoc_documentLink"]
      | components["schemas"]["KDoc_textStyle"];
    KDoc_documentLink: {
      /** @constant */
      type: "documentLink";
      attrs: {
        occurrenceId: components["schemas"]["KDoc_id"];
        documentId: components["schemas"]["KDoc_id"];
        blockId?: components["schemas"]["KDoc_id"];
      };
    };
    KDoc_bold: {
      /** @constant */
      type: "bold";
    };
    KDoc_italic: {
      /** @constant */
      type: "italic";
    };
    KDoc_underline: {
      /** @constant */
      type: "underline";
    };
    KDoc_strike: {
      /** @constant */
      type: "strike";
    };
    KDoc_code: {
      /** @constant */
      type: "code";
    };
    KDoc_highlight: {
      /** @constant */
      type: "highlight";
      attrs?: {
        /** @description Text highlight background color as 6-digit hex; omitted means the reader default. */
        color?: string;
        /** @description Text highlight background opacity percentage; omitted means 100. */
        opacity?: number;
      };
    };
    KDoc_link: {
      /** @constant */
      type: "link";
      attrs: {
        href: string;
      };
    };
    KDoc_textStyle: {
      /** @constant */
      type: "textStyle";
      attrs: {
        color?: string;
        fontSize?: number;
      };
    };
  };
  responses: {
    /** @description Organization profile and its current representation validator */
    OrganizationProfileResult: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        ETag: components["headers"]["ETag"];
        [name: string]: unknown;
      };
      content: {
        "application/json": components["schemas"]["OrganizationProfile"];
      };
    };
    /** @description Cleanup status and candidate page. During scanning the candidate page is empty. */
    AssetCleanupStatus: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/json": components["schemas"]["AssetCleanupJob"];
      };
    };
    /** @description Authorized Snippet rejection; no mutation */
    SnippetRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SnippetProblem"];
      };
    };
    /** @description Authentication missing or invalid; no object information. */
    Unauthenticated: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        "WWW-Authenticate": components["headers"]["Authenticate"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["UnauthenticatedProblem"];
      };
    };
    /** @description Login throttled; retry after the indicated number of seconds. */
    TooManyRequests: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        "Retry-After": components["headers"]["RetryAfter"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["TooManyAttemptsProblem"];
      };
    };
    /** @description Visible resource but action denied. No content or conflict context. */
    Forbidden: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ForbiddenProblem"];
      };
    };
    /** @description Identity provider configuration or binding conflict; no mutation. */
    IdentityConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["IdentityConflictProblem"];
      };
    };
    /** @description Login assertion or account binding rejected; no session created. */
    IdentityRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["IdentityRejectedProblem"];
      };
    };
    /** @description Absent or invisible resource/Locale; identical masked response. */
    NotFound: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["NotFoundProblem"];
      };
    };
    /** @description Semantically invalid input; diagnostics contain no rejected values or hidden references. */
    Invalid: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["InvalidProblem"];
      };
    };
    /** @description Candidate validation failed. Reference diagnostics are derived for the caller and cover only this Site's selected publication closure. */
    InvalidPublicationCandidate: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["PublicationCandidateProblem"];
      };
    };
    /** @description Malformed request, unsupported condition syntax, missing key, or invalid/expired/cross-scope cursor. */
    BadRequest: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["BadRequestProblem"];
      };
    };
    /** @description Required If-Match absent; no write. */
    PreconditionRequired: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["PreconditionRequiredProblem"];
      };
    };
    /** @description The If-None-Match tag is the current ETag; no body. The representation is not cached. */
    NotModified: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        ETag: components["headers"]["ETag"];
        [name: string]: unknown;
      };
      content?: never;
    };
    /** @description The If-None-Match tag is the current strong ETag of content-addressed bytes; no body. */
    NotModifiedImmutable: {
      headers: {
        "Cache-Control": components["headers"]["ImmutableContentCacheControl"];
        ETag: components["headers"]["ETag"];
        [name: string]: unknown;
      };
      content?: never;
    };
    /** @description Operation-specific authorized rejection; no mutation */
    IdempotencyRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["IdempotencyProblem"];
      };
    };
    /** @description Operation-specific authorized rejection; no mutation */
    CreationRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["CreationProblem"];
      };
    };
    /** @description Operation-specific authorized rejection; no mutation */
    RevisionRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["RevisionProblem"];
      };
    };
    /** @description Operation-specific authorized rejection; no mutation */
    ArchiveRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ArchivedProblem"];
      };
    };
    /** @description Folder deletion conflict (archived, non-empty, or referenced by a Site); no mutation */
    SpaceFolderDeleteRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SpaceFolderDeleteProblem"];
      };
    };
    /** @description Locale variant creation conflict (archived, idempotency, or variant already exists); no mutation */
    DocumentVariantCreateRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["DocumentVariantCreateProblem"];
      };
    };
    /** @description Operation-specific authorized rejection; no mutation */
    DocumentRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["DocumentWriteProblem"];
      };
    };
    /** @description Operation-specific authorized rejection; no mutation */
    DraftPreconditionFailed: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["DocumentPrecondition"];
      };
    };
    /** @description Operation-specific authorized rejection; no mutation */
    MetadataPreconditionFailed: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ResourcePreconditionProblem"];
      };
    };
    /** @description Analytics data is unavailable */
    AnalyticsUnavailable: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AnalyticsUnavailableProblem"];
      };
    };
    /** @description Object storage write/read failed after authorization; no metadata was committed and the same Idempotency-Key may be retried */
    StorageUnavailable: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["StorageUnavailableProblem"];
      };
    };
    /** @description Missing or invalid internal renderer token; no object information. */
    RendererUnauthenticated: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["UnauthenticatedProblem"];
      };
    };
    /** @description SiteRuntime state or derived-address conflict; no mutation. */
    SiteRuntimeConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteRuntimeConflictProblem"];
      };
    };
    /** @description Archive, idempotency or domain-conflict rejection; no mutation. */
    SiteEntrypointCreateConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteEntrypointCreateConflictProblem"];
      };
    };
    /** @description Archive, revoked or released entrypoint rejection; no mutation. */
    SiteEntrypointVerifyConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteEntrypointVerifyConflictProblem"];
      };
    };
    /** @description Archive, revoked, released or unverified entrypoint rejection; no mutation. */
    SiteEntrypointPrimaryConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteEntrypointPrimaryConflictProblem"];
      };
    };
    /** @description Archive or terminal released entrypoint rejection; no mutation. */
    SiteEntrypointRevokeConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteEntrypointRevokeConflictProblem"];
      };
    };
    /** @description Archive or terminal released entrypoint rejection; no mutation. */
    SiteEntrypointRestoreConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteEntrypointRestoreConflictProblem"];
      };
    };
    /** @description Archive or not-revoked entrypoint rejection; no mutation. */
    SiteEntrypointReleaseConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteEntrypointReleaseConflictProblem"];
      };
    };
    /** @description Archive or derived-address conflict rejection; no mutation. */
    SetSiteDefaultRuntimeConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SetSiteDefaultRuntimeConflictProblem"];
      };
    };
    /** @description Archive, duplicate Organization slug or entrypoint takeover conflict; no mutation. */
    SiteSlugConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteSlugConflictProblem"];
      };
    };
    /** @description Project archived or AI job already in terminal state; no mutation. */
    AiJobConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AiJobConflictProblem"];
      };
    };
    /** @description AI rate limit exceeded; retry after Retry-After seconds. */
    AiTooManyRequests: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        "Retry-After": components["headers"]["RetryAfter"];
        "X-RateLimit-Limit": components["headers"]["XRateLimitLimit"];
        "X-RateLimit-Remaining": components["headers"]["XRateLimitRemaining"];
        "X-RateLimit-Reset": components["headers"]["XRateLimitReset"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AiRateLimitedProblem"];
      };
    };
    /** @description AI capability unconfigured, SSRF-blocked, or upstream provider unavailable. */
    AiUnavailable: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AiUnavailableProblem"];
      };
    };
    /** @description Archived scope or idempotency replay conflict; no mutation. */
    TranslateDocumentVariantConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["TranslateDocumentVariantConflictProblem"];
      };
    };
    /** @description Archived scope or job cannot be applied; no mutation. */
    ApplyAiJobConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ApplyAiJobConflictProblem"];
      };
    };
    /** @description Shape-invalid input, or an unauthorized/missing source Document, exact API revision, operation subset or commit scope. Scope failures are masked and never disclose a title, count or existence. */
    AiSourceScopeRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AiSourceScopeRejectionProblem"];
      };
    };
    /** @description Archived Project or target Space (`ARCHIVED`) or an Idempotency-Key reused for another payload or still in progress. Nothing was queued. */
    AiGenerationConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AiGenerationConflictProblem"];
      };
    };
    /** @description Archived scope, a job of the wrong type or state, an already applied result (`AI_JOB_ALREADY_APPLIED`), or an Idempotency-Key conflict. No FAQ, Document or tree node was created or changed. */
    AiCommitConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AiCommitConflictProblem"];
      };
    };
    /** @description The offline Typst PDF toolchain is not deployed for this Worker, so the job cannot run. Nothing was queued and the same Idempotency-Key may be retried after the deployment is fixed; Markdown and Word export stay fully available. */
    ExportRendererUnavailable: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ExportRendererUnavailableProblem"];
      };
    };
    /** @description Export scope rejected after authorization: the trimmed scope contains no exportable Document, or the requested revision/source combination is impossible. No artifact was produced and no job was queued. */
    ExportScopeRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ExportScopeProblem"];
      };
    };
    /** @description The artifact retention window elapsed and the object was reclaimed, so the bytes no longer exist. Re-running the export is the only recovery; no capability or signed link can revive it. */
    TransferArtifactExpired: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["TransferArtifactExpiredProblem"];
      };
    };
    /** @description The job has not produced downloadable bytes yet (queued, running or failed) or its artifact belongs to another direction. Nothing was streamed. */
    TransferArtifactUnavailable: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["TransferArtifactUnavailableProblem"];
      };
    };
    /** @description Transfer job cannot change state: it is already terminal (`TRANSFER_JOB_NOT_CANCELLABLE`), not yet terminal so the record cannot be deleted (`TRANSFER_JOB_NOT_DELETABLE`), or the owning Project/Space is archived (`ARCHIVED`). No mutation happened. */
    TransferJobConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["TransferJobConflictProblem"];
      };
    };
    /** @description Import refused before any write: unsupported format, an archive that cannot be enumerated safely, a tree deeper than the Space limit, or a hand-rolled request that violates the declared shape. `blockingErrors[]` inside a successful archive preview uses the same closed vocabulary. */
    ImportRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ImportRejectedProblem"];
      };
    };
    /** @description Declared import size ceiling exceeded: one `.md`/`.docx` upload, the archive upload, or the archive's total expanded bytes. `scope` names which ceiling and `limitBytes` the configured value; nothing was parsed or written. */
    ImportPayloadTooLarge: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ImportPayloadTooLargeProblem"];
      };
    };
    /** @description The staged archive preview is unknown, belongs to another caller/scope, was already committed or its one-hour staging window elapsed. Re-upload is the only recovery; no Document, Folder or Asset was created. */
    ImportPreviewExpired: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ImportPreviewExpiredProblem"];
      };
    };
    /** @description Import commit cannot proceed: the owning Project/Space is archived (`ARCHIVED`) or the `Idempotency-Key` was already used for another request (`IDEMPOTENCY_KEY_REUSED`/`IDEMPOTENCY_IN_PROGRESS`). No mutation happened. */
    ImportCommitConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ImportCommitProblem"];
      };
    };
    /** @description Import commit denied: either missing Space/Project/Document write permission (`FORBIDDEN`) or an Editor attempted to auto-approve missing Snippets (`SNIPPET_APPROVAL_FORBIDDEN`). */
    ImportCommitForbidden: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["ImportCommitForbiddenProblem"];
      };
    };
    /** @description Annotation thread or comment creation conflict: the owning Project/Space is archived (`ARCHIVED`) or the `Idempotency-Key` was already used for a different payload or is still in progress. */
    AnnotationCreateConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AnnotationCreateConflictProblem"];
      };
    };
    /** @description Annotation comment deletion conflict: the owning Project/Space is archived (`ARCHIVED`) or the target comment is the thread's root comment (`ANNOTATION_ROOT_COMMENT_UNDELETABLE`). */
    AnnotationCommentDeleteConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AnnotationCommentDeleteProblem"];
      };
    };
    /** @description Annotation validation failure or one or more `@mentioned` users are inactive or lack live `read` permission on the Document. */
    AnnotationMentionRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["AnnotationMentionInvalidProblem"];
      };
    };
    /** @description Drawing write conflict: owning Project is archived (`ARCHIVED`) or the `Idempotency-Key` was already used with a different payload or is still in progress. */
    DrawingWriteConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["DrawingWriteConflictProblem"];
      };
    };
    /** @description Submitted drawing `schemaJson` (> 4 MiB), `svgContent` (> 4 MiB), or decoded `pngBase64` (> 8 MiB) exceeds the declared size ceiling. */
    DrawingPayloadTooLarge: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["DrawingPayloadTooLargeProblem"];
      };
    };
    /** @description Drawing validation failure: invalid `ViewSchema` JSON (`DRAWING_SCHEMA_INVALID`), unsafe/malformed SVG (`DRAWING_SVG_UNSAFE`), or invalid semantic fields (`VALIDATION_FAILED`). */
    DrawingRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["DrawingRejectedProblem"];
      };
    };
    /** @description Site redirect creation conflict: owning Project is archived (`ARCHIVED`), `sourcePath` already exists on this Site (`SITE_REDIRECT_CONFLICT`), or `Idempotency-Key` was reused/in-progress. */
    SiteRedirectCreateConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteRedirectCreateConflictProblem"];
      };
    };
    /** @description Site redirect update conflict: owning Project is archived (`ARCHIVED`) or the updated `sourcePath` already exists on this Site (`SITE_REDIRECT_CONFLICT`). */
    SiteRedirectUpdateConflict: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteRedirectUpdateConflictProblem"];
      };
    };
    /** @description Site redirect validation failure: invalid fields (`VALIDATION_FAILED`), cycle detected (`SITE_REDIRECT_CYCLE`), or per-Site 500-rule limit reached (`SITE_REDIRECT_LIMIT_EXCEEDED`). */
    SiteRedirectRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteRedirectRejectedProblem"];
      };
    };
    /** @description Site redirect update validation failure: invalid fields (`VALIDATION_FAILED`) or cycle detected (`SITE_REDIRECT_CYCLE`). */
    SiteRedirectUpdateRejected: {
      headers: {
        "Cache-Control": components["headers"]["CacheControl"];
        [name: string]: unknown;
      };
      content: {
        "application/problem+json": components["schemas"]["SiteRedirectUpdateRejectedProblem"];
      };
    };
  };
  parameters: {
    SnippetId: components["schemas"]["Id"];
    SnippetRevisionPath: components["schemas"]["RevisionNumber"];
    /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
    Cursor: components["schemas"]["CursorToken"];
    Limit: number;
    /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
    IfMatch: components["schemas"]["StrongETag"];
    /** @description Current ETag for an update. Required unless If-None-Match is `*`; neither precondition is 428, a stale tag is 412. */
    IfMatchOptional: components["schemas"]["StrongETag"];
    /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
    IfNoneMatchETag: components["schemas"]["StrongETag"];
    /** @description Send exactly `*` to create the Organization identity provider when it does not exist; an existing provider is 409. */
    IfNoneMatch: "*";
    /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
    IdempotencyKey: string;
    ProjectId: components["schemas"]["Id"];
    SubscriptionId: components["schemas"]["Id"];
    OrganizationId: components["schemas"]["Id"];
    JobId: components["schemas"]["Id"];
    RuntimeId: components["schemas"]["Id"];
    EntrypointId: components["schemas"]["Id"];
    UserId: components["schemas"]["Id"];
    ApiTokenId: components["schemas"]["Id"];
    TeamId: components["schemas"]["Id"];
    SpaceId: components["schemas"]["Id"];
    NodeId: components["schemas"]["Id"];
    DocumentId: components["schemas"]["Id"];
    AssetId: components["schemas"]["Id"];
    /** @description Exact immutable Asset version number; not a product version or content Revision */
    AssetVersionPath: components["schemas"]["AssetVersionNumber"];
    /** @description Exact Locale variant; never silently fall back to a different variant */
    Locale: components["schemas"]["Locale"];
    /** @description Exact Locale variant; never silently fall back to a different variant */
    LocalePath: components["schemas"]["Locale"];
    FaqId: components["schemas"]["Id"];
    ApiDefinitionId: components["schemas"]["Id"];
    /** @description Document transfer job identity, distinct from an AI job */
    TransferJobId: components["schemas"]["Id"];
    /** @description Document annotation thread identity (`at_...`) */
    AnnotationThreadId: components["schemas"]["Id"];
    /** @description Document annotation comment identity (`ac_...`) */
    AnnotationCommentId: components["schemas"]["Id"];
    /** @description Optional strong ETag from the target annotation thread or comment representation. No wildcard, weak tag or list. Malformed syntax is 400; a stale tag is 412. */
    IfMatchOptionalAnnotation: components["schemas"]["StrongETag"];
    /** @description Project-scoped drawing identity (`drw_...`) */
    DrawingId: components["schemas"]["Id"];
    /** @description Exact immutable drawing revision number (>= 1) */
    DrawingVersion: components["schemas"]["RevisionNumber"];
    /** @description Site redirect rule identity (`red_...`) */
    RedirectId: components["schemas"]["Id"];
    /** @description One of the names returned by `listCliDownloads`; `.exe` appears only for Windows builds. */
    CliDownloadFileName: components["schemas"]["CliDownloadFileName"];
  };
  requestBodies: never;
  headers: {
    /** @description Never cache authorized content, errors or replay results */
    CacheControl: "no-store";
    /** @description Required on tagged success responses. Strong, opaque, representation-specific; draft ETag quotes workingCopyVersion exactly. */
    ETag: components["schemas"]["StrongETag"];
    /** @description Current strong ETag of the owning Document representation after a WorkingCopy replacement, matching GET /documents/{documentId}. */
    DocumentETag: components["schemas"]["StrongETag"];
    /** @description Current strong ETag of the owning Document governance metadata after a WorkingCopy replacement, matching GET /documents/{documentId}/governance. */
    DocumentGovernanceETag: components["schemas"]["StrongETag"];
    /** @description Bearer challenge without object information */
    Authenticate: "Bearer";
    /** @description Exact redirect target produced from configured values, never the request Host */
    Location: string;
    /** @description Session cookie set on callback or cleared on logout; HttpOnly, SameSite=Lax */
    SetCookie: string;
    /** @description Seconds the client should wait before retrying a throttled login or AI request */
    RetryAfter: string;
    /** @description Maximum requests permitted within the active AI sliding-window budget */
    XRateLimitLimit: string;
    /** @description Remaining AI requests in the active sliding-window budget */
    XRateLimitRemaining: string;
    /** @description Unix epoch seconds when the active AI sliding-window budget resets */
    XRateLimitReset: string;
    /** @description Attachment download filename. Always an RFC 6266 `attachment` with a quoted ASCII-safe filename; non-ASCII names are additionally provided via `filename*=UTF-8''…` by the producer, never by header injection. */
    ContentDisposition: string;
    /** @description JSON array of export degradation codes; `[]` means the export was lossless. Always present on a synchronous export because a binary body cannot carry a warning summary of its own. It stays a header string rather than a second body format so the download remains one byte stream. */
    ExportWarnings: string;
    /** @description Immutable private cache directive for exact drawing revision SVGs */
    DrawingSvgCacheControl: "private, max-age=31536000, immutable";
    /** @description Cache directive for immutable versioned private resources */
    ImmutablePrivateCacheControl:
      "no-store" | "private, max-age=31536000, immutable";
    /** @description Content-addressed bytes of one immutable version; the caller's cache may keep them without revalidation */
    ImmutableContentCacheControl: "private, max-age=31536000, immutable";
    /** @description Cache directive for pinned publication resources (public may cache briefly; restricted stays no-store) */
    PublicResourceCacheControl: "public, max-age=60" | "no-store";
    /** @description Prevent browser MIME sniffing on SVG streams */
    XContentTypeOptionsNosniff: "nosniff";
    /** @description Sandbox CSP applied to streamed SVG documents */
    ContentSecurityPolicySandbox: "sandbox";
  };
  pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
  listSitePublicationHistory: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description PublicationHistory */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationHistory"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Rollback admission or baseline conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  deactivateSite: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmDeactivation"];
      };
    };
    responses: {
      /** @description Already deactivated: the authorized no-op returns the existing record without a new row or event. */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteDeactivation"];
        };
      };
      /** @description SiteDeactivation */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteDeactivation"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Idempotency conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["CreationProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getSiteRollbackComparison: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description RollbackComparison */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["RollbackComparison"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Rollback admission or baseline conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  rollbackSitePublication: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmRollback"];
      };
    };
    responses: {
      /** @description PublicationRollback */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationRollback"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Rollback admission or baseline conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  createSiteActivationBuild: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateActivationBuild"];
      };
    };
    responses: {
      /** @description createSiteActivationBuild */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationBuild"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Activation admission rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getSiteActivationComparison: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description getSiteActivationComparison */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ActivationComparison"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Activation admission rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  activateSitePublication: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmActivation"];
      };
    };
    responses: {
      /** @description activateSitePublication */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationActivation"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Activation admission rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  resolveSiteThemeV2: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description resolveSiteThemeV2 */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteThemeResolutionV2"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Activation admission rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["BuildNotReadyProblem"]
            | components["schemas"]["ActivationConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  listSites: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        q?: string;
        lifecycle?: "active" | "archived" | "all";
        summary?: boolean;
      };
      header?: never;
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSite: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSite"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Site"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getSite: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Site"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateSite: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateSite"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Site"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  saveSiteDraft: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SiteDraft"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Site"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getSiteSources: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteSources"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceSiteSources: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceSiteSources"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteSources"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  resolveSiteSources: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteSourceResolution"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getSiteAudienceRisk: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Derived public-exposure classification and the stored administrator confirmation; reads stay available after archive */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteAudienceRisk"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  confirmSiteAudienceRisk: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmSiteAudienceRisk"];
      };
    };
    responses: {
      /** @description Administrator risk confirmation stored; it never publishes or activates by itself */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteAudienceConfirmationRecord"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getSiteNavigation: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteNavigation"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceSiteNavigation: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceSiteNavigation"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteNavigation"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  resolveSiteNavigation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteNavigationResolution"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getSiteTheme: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteTheme"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceSiteTheme: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceSiteTheme"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteTheme"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  resolveSiteTheme: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteThemeResolution"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listSitePublications: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable Publication snapshots of one Site; ordering and activation are later concerns */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSitePublication: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSitePublication"];
      };
    };
    responses: {
      /** @description Immutable snapshot generated from exact approved revisions; does not activate */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationSnapshot"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["InvalidPublicationCandidate"];
    };
  };
  getSitePublication: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable snapshot detail; the manifest is validated by the formal Publication schema, not duplicated here */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationSnapshotDetail"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteSitePublication: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Publication snapshot deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ARCHIVED, PUBLICATION_IN_USE, or PUBLICATION_BUILD_IN_PROGRESS */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["PublicationDeletionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getPublicationHealth: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Frozen snapshot closure health */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationHealth"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getSitePins: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SitePins"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceSitePins: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceSitePins"];
      };
    };
    responses: {
      /** @description Saved Site draft or governance configuration; does not publish */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SitePins"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listProjects: {
    parameters: {
      query: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        organizationId: components["schemas"]["Id"];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Projects only */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createProject: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateProject"];
      };
    };
    responses: {
      /** @description Project created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Project"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getProject: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project and effective authorization context */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Project"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateProject: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateProject"];
      };
    };
    responses: {
      /** @description Updated settings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Project"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getProjectCounts: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Permission-filtered Project entity counts */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectCounts"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listSpaces: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        q?: string;
        lifecycle?: "active" | "archived" | "all";
        ownerUserId?: components["schemas"]["Id"];
        includeCounts?: boolean;
        sort?: "id" | "name";
        order?: "asc" | "desc";
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description No unauthorized titles or counts */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSpace: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSpace"];
      };
    };
    responses: {
      /** @description Space created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Space"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  previewProjectSpaceImport: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "multipart/form-data": components["schemas"]["SpaceImportPreviewRequest"];
      };
    };
    responses: {
      /** @description Structured native package new-Space preview; nothing was written */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["NativePackageImportPreview"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      413: components["responses"]["ImportPayloadTooLarge"];
      422: components["responses"]["ImportRejected"];
    };
  };
  commitProjectSpaceImport: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ProjectSpaceImportCommitRequest"];
      };
    };
    responses: {
      /** @description Staged native new-Space import queued for the Worker */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["ImportCommitForbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ImportCommitConflict"];
      410: components["responses"]["ImportPreviewExpired"];
      422: components["responses"]["ImportRejected"];
    };
  };
  listSpaceOwnerCandidates: {
    parameters: {
      query: {
        kind: "user" | "team";
        spaceId?: components["schemas"]["Id"];
        candidateId?: components["schemas"]["Id"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Eligible maintenance choices ordered by identity */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceOwnerCandidateList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listProjectDocuments: {
    parameters: {
      query?: {
        /** @description Case-insensitive literal substring of a Document ID or any of its Locale titles. Trimmed whitespace is ignored. Bound to the cursor along with the other filters and current permissions. */
        q?: string;
        /** @description Optional owner Space in this Project; required when filtering by subtreeRootNodeId */
        spaceId?: components["schemas"]["Id"];
        /** @description Same-Space subtree root node filter (folder or document); requires spaceId */
        subtreeRootNodeId?: components["schemas"]["Id"];
        editorialState?: "draft" | "in_review" | "approved";
        audience?: components["schemas"]["Audience"];
        locale?: components["schemas"]["Locale"];
        ownerUserId?: string;
        /** @description Match the active assigned reviewer: `me`, `unassigned`, or a concrete userId. `unassigned` strictly matches editorial_state=in_review, deleted_at IS NULL and assigned_reviewer_user_id IS NULL. Combined with `locale` or `hasOpenAnnotations` all conditions match the same live (documentId, locale) variant and are bound into the Keyset filter digest. */
        assignedReviewerUserId?: string;
        /** @description Match variants with (true) or without (false) open undeleted annotation threads on the same active variant selected by any locale/assignedReviewerUserId filter. */
        hasOpenAnnotations?: boolean;
        sort?: "id" | "updated_at" | "created_at";
        order?: "asc" | "desc";
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Document identities and Locale summaries */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getProjectAnalytics: {
    parameters: {
      query?: {
        /** @description Select a Site in this Project. Defaults to the first Site ordered by name then ID. */
        siteId?: components["schemas"]["Id"];
        /** @description Inclusive UTC start date. Specify both dates or omit both for the latest 30 UTC days. */
        startDate?: string;
        /** @description Inclusive UTC end date. No future dates. The inclusive range is at most 366 days. */
        endDate?: string;
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Site options and selected report, or a null report if the Project has no Sites */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectAnalytics"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["AnalyticsUnavailable"];
    };
  };
  listProjectGovernance: {
    parameters: {
      query?: {
        /** @description Optional marker filter. Accept one value or a comma-separated list among needs_review, expired, broken and unassigned; multiple values are a union. */
        issueType?: string;
        /** @description Restrict to one visible Space owned by this Project */
        spaceId?: components["schemas"]["Id"];
        /** @description Restrict to one owner ID, or the literal unassigned. Unknown but well-formed IDs match nothing; malformed values are invalid. */
        ownerUserId?: string;
        /** @description Match Documents with at least one Locale variant in this editorial state */
        editorialState?: "draft" | "in_review" | "approved" | "archived";
        sort?: components["schemas"]["GovernanceSort"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Complete visible summary and one filtered page of Documents */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectGovernance"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listSpaceDocuments: {
    parameters: {
      query?: {
        q?: string;
        /** @description Same-Space subtree root node filter (folder or document); never grants access */
        subtreeRootNodeId?: components["schemas"]["Id"];
        editorialState?: "draft" | "in_review" | "approved";
        audience?: components["schemas"]["Audience"];
        locale?: components["schemas"]["Locale"];
        ownerUserId?: string;
        sort?: "id" | "updated_at" | "created_at";
        order?: "asc" | "desc";
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized identities only */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createDocument: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocument"];
      };
    };
    responses: {
      /** @description Identity created; read /draft for its mutable content and concurrency basis */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getSpaceTree: {
    parameters: {
      query?: {
        /** @description Optional requested Locale for projecting displayTitle, missingRequestedLocale and editorialState */
        locale?: components["schemas"]["Locale"];
      };
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Visible Space tree projection */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceTreeResponse"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSpaceFolder: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSpaceFolder"];
      };
    };
    responses: {
      /** @description Folder node created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceNode"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteSpaceFolder: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
        nodeId: components["parameters"]["NodeId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Folder deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SpaceFolderDeleteRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  updateSpaceNode: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
        nodeId: components["parameters"]["NodeId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateSpaceNode"];
      };
    };
    responses: {
      /** @description Updated Space tree node */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceNode"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listSpaceTrash: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Space trash items visible to the caller */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceTrashList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  emptySpaceTrash: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Purge summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["EmptySpaceTrashResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getLatestAssetCleanup: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      200: components["responses"]["AssetCleanupStatus"];
      /** @description The Project has no cleanup history. */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  startAssetCleanup: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      202: components["responses"]["AssetCleanupStatus"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getAssetCleanup: {
    parameters: {
      query?: {
        after?: components["schemas"]["Id"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        jobId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      200: components["responses"]["AssetCleanupStatus"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  actOnAssetCleanup: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        jobId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["AssetCleanupCommand"];
      };
    };
    responses: {
      200: components["responses"]["AssetCleanupStatus"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ARCHIVED or ASSET_CLEANUP_STATE when the action is unavailable for this job. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  queryAssets: {
    parameters: {
      query?: {
        /** @description Literal case-insensitive substring of name or defaultAltText. Surrounding Unicode whitespace is trimmed; a blank value means no filter. Case matching follows the database locale. */
        q?: string;
        /** @description Exact declared media type of the current version. */
        mediaType?: components["schemas"]["MediaType"];
        /** @description Filter by the current version's server-verified image insertion capability. Pending inspection has capability false. */
        canInsertImage?: boolean;
        /** @description Restrict the page to exactly one folder of this Project. Absent means every folder; an absent or cross-Project folder is a masked 404 and a malformed id is 400. Mutually exclusive with scope=ungrouped (422). A continuation keeps the original folder. */
        folderId?: components["schemas"]["Id"];
        /** @description Library system view. `all` covers the whole Project and is the default; `ungrouped` covers only Assets without a folder ("未分组"). Mutually exclusive with folderId (422). "最近添加" needs no separate scope: it is sort=addedAt with direction=desc. */
        scope?: "all" | "ungrouped";
        /** @description Primary sort key. Names use bytewise order. Ties always use assetId in ascending bytewise order. */
        sort?: components["schemas"]["AssetQuerySort"];
        /** @description Direction of the primary sort. Defaults to ascending for name and descending for the other keys. */
        direction?: components["schemas"]["AssetQueryDirection"];
        limit?: components["parameters"]["Limit"];
        /** @description Opaque keyset continuation bound to the Project, principal, permission generation, normalized query and page size. */
        cursor?: components["schemas"]["CursorToken"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of Asset metadata with current version summaries */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetQueryPage"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listAssetFolders: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Folder navigation of the authorized Project */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetFolderList"];
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  createAssetFolder: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateAssetFolder"];
      };
    };
    responses: {
      /** @description Folder created; ETag is the If-Match basis for renameAssetFolder */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetFolder"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ASSET_FOLDER_NAME_CONFLICT, ARCHIVED or IDEMPOTENCY_KEY_REUSED. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["AssetFolderConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getAssetFolder: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        folderId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Folder representation; ETag is the If-Match basis for renameAssetFolder */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetFolder"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteAssetFolder: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        folderId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Folder deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ASSET_FOLDER_NOT_EMPTY or ARCHIVED. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["AssetFolderDeletionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  renameAssetFolder: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        folderId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["RenameAssetFolder"];
      };
    };
    responses: {
      /** @description Folder renamed; ETag is the new If-Match basis */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetFolder"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ASSET_FOLDER_NAME_CONFLICT or ARCHIVED. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["AssetFolderConflictProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  moveAssets: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["MoveAssets"];
      };
    };
    responses: {
      /** @description Every named Asset now has the requested primary location */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["MoveAssetsResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ARCHIVED or IDEMPOTENCY_KEY_REUSED. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["AssetMoveProblem"];
        };
      };
      /** @description RESOURCE_CONFLICT with one pointer per Asset whose library metadata basis changed; nothing moved. */
      412: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["AssetMoveConflictProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  listAssets: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Asset library of the authorized Project */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createAsset: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateAsset"];
      };
    };
    responses: {
      /** @description Asset created with currentVersion 1; ETag is the If-Match basis for updateAsset */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Asset"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  importAssetFromUrl: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ImportAssetFromUrl"];
      };
    };
    responses: {
      /** @description Asset created with currentVersion 1; ETag is the If-Match basis for updateAsset */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Asset"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getAsset: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        assetId: components["parameters"]["AssetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Asset identity, library default AltText and current version number */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Asset"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateAsset: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        assetId: components["parameters"]["AssetId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateAsset"];
      };
    };
    responses: {
      /** @description Updated Asset representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Asset"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listAssetVersions: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable version metadata in ascending order */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetVersionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceAsset: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        assetId: components["parameters"]["AssetId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceAsset"];
      };
    };
    responses: {
      /** @description Appended immutable version; read /assets/{assetId} for the rotated Asset ETag */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetVersion"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getAssetVersion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        assetId: components["parameters"]["AssetId"];
        /** @description Exact immutable Asset version number; not a product version or content Revision */
        version: components["parameters"]["AssetVersionPath"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable source metadata and current image inspection and preview state */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetVersionDetails"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getAssetVersionPreview: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        assetId: components["parameters"]["AssetId"];
        /** @description Exact immutable Asset version number; not a product version or content Revision */
        version: components["parameters"]["AssetVersionPath"];
        variant: components["schemas"]["AssetPreviewVariant"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Exact preview state and, when ready, verified standard base64 PNG */
      200: {
        headers: {
          "Cache-Control": components["headers"]["ImmutablePrivateCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetPreviewResponse"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getAssetVersionContent: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        assetId: components["parameters"]["AssetId"];
        /** @description Exact immutable Asset version number; not a product version or content Revision */
        version: components["parameters"]["AssetVersionPath"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Exact version bytes and verified digest */
      200: {
        headers: {
          "Cache-Control": components["headers"]["ImmutablePrivateCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetVersionContent"];
        };
      };
      304: components["responses"]["NotModifiedImmutable"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getDocument: {
    parameters: {
      query?: {
        /** @description Optional expected owning Project. If specified, a Document outside that Project is indistinguishable from a missing or unreadable target. */
        projectId?: components["schemas"]["Id"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Does not substitute latest WorkingCopy for an approved Revision */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteDocument: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        "application/json": components["schemas"]["DeleteDocumentRequest"];
      };
    };
    responses: {
      /** @description Document moved to Space trash */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DeleteDocumentResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived context, active Site binding conflict, or already in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NodeInUseProblem"]
            | components["schemas"]["AlreadyInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getDocumentDeletePreflight: {
    parameters: {
      query?: {
        childrenStrategy?: components["schemas"]["ChildrenDeletionStrategy"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deletion impact summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentDeletePreflight"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  restoreDocument: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        "application/json": components["schemas"]["RestoreDocumentRequest"];
      };
    };
    responses: {
      /** @description Document restored to Space tree */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived context or Document is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  purgeDocument: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Trashed Document permanently purged */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived context or Document is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  deleteDocumentVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Locale variant moved to trash */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived context, last active variant, or already in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["LastActiveVariantProblem"]
            | components["schemas"]["AlreadyInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  restoreDocumentVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Locale variant restored as draft */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived context or variant is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  purgeDocumentVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Trashed Locale variant permanently purged */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived context or variant is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  duplicateDocument: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["DuplicateDocument"];
      };
    };
    responses: {
      /** @description Clean draft duplicate created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  createDocumentVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocumentVariant"];
      };
    };
    responses: {
      /** @description Locale variant created as draft */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["DocumentVariantCreateRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getWorkingCopy: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Server WorkingCopy; retain its version separately from approvedRevision */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WorkingCopy"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  saveWorkingCopy: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SaveWorkingCopy"];
      };
    };
    responses: {
      /** @description Saved WorkingCopy with new version and synchronized Document / governance concurrency validators (`X-Document-ETag` and `X-Document-Governance-ETag`); no Revision or publication side effect. */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          "X-Document-ETag": components["headers"]["DocumentETag"];
          "X-Document-Governance-ETag": components["headers"]["DocumentGovernanceETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WorkingCopy"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["DocumentRejected"];
      412: components["responses"]["DraftPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listRevisions: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        revision?: components["schemas"]["RevisionNumber"];
        /** @description Defaults to true: every item carries its body. Pass false to list summaries without bodies. Any other value than true or false is 422. */
        includeBody?: boolean;
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized immutable content; missing exact revision gives an empty items array */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["RevisionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createRevision: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateRevision"];
      };
    };
    responses: {
      /** @description Immutable content snapshot; not an approval decision */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Revision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["RevisionRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getEditorial: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current editorial context; strong actor-bound ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Editorial"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  applyEditorialAction: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["EditorialAction"];
      };
    };
    responses: {
      /** @description Committed decision and resulting editorial context */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Editorial"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived, illegal transition, changed approval basis or reused/pending key */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["KeyReusedProblem"]
            | components["schemas"]["KeyPendingProblem"]
            | components["schemas"]["UnresolvedAnnotationsBlockApprovalProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listEditorialReviewerCandidates: {
    parameters: {
      query?: {
        q?: string;
        limit?: number;
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Eligible reviewer candidates for the Document */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["EditorialReviewerCandidateList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  assignEditorialReviewer: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["AssignEditorialReviewer"];
      };
    };
    responses: {
      /** @description Updated editorial context with rotated stable ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Editorial"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived, non-review state, idempotency reuse or conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["KeyReusedProblem"]
            | components["schemas"]["KeyPendingProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getDocumentGovernance: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current governance metadata and health annotations */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentGovernance"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateDocumentGovernance: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceDocumentGovernance"];
      };
    };
    responses: {
      /** @description Updated governance metadata and freshly evaluated annotations */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentGovernance"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getDocumentHealth: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current-context health; issues are sorted and capped, summary is complete */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentHealth"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getPermissions: {
    parameters: {
      query?: {
        spaceId?: components["schemas"]["Id"];
        documentId?: components["schemas"]["Id"];
        action?: components["schemas"]["PermissionAction"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Server-derived current principal permissions */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PermissionView"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updatePermissions: {
    parameters: {
      query?: {
        spaceId?: components["schemas"]["Id"];
        documentId?: components["schemas"]["Id"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["PermissionUpdate"];
      };
    };
    responses: {
      /** @description Actor's effective view after the committed mutation; may acknowledge self-removal with empty actions */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PermissionView"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived scope or last eligible administrator; no mutation or object data */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["LastAdministratorProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  explainEffectivePermissions: {
    parameters: {
      query: {
        userId: components["schemas"]["Id"];
        spaceId?: components["schemas"]["Id"];
        documentId?: components["schemas"]["Id"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Server-derived explanation for the target user */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["EffectivePermissionExplanation"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  getSpace: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Space detail data for settings/overview consumers */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Space"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteSpace: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["DeleteSpaceRequest"];
      };
    };
    responses: {
      /** @description Space and all associated data permanently deleted */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DeleteSpaceResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived parent Project or active Site binding conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NodeInUseProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  updateSpace: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateSpace"];
      };
    };
    responses: {
      /** @description Updated settings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Space"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getSpaceDeletePreflight: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Space deletion impact summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceDeletePreflight"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  archiveProject: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Archived Project representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Project"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdempotencyRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  archiveSpace: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Archived Space representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Space"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived parent scope or idempotency rejection; no mutation */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["KeyReusedProblem"]
            | components["schemas"]["KeyPendingProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  searchProject: {
    parameters: {
      query?: {
        q?: string;
        kind?: "document" | "faq" | "api_contract" | "snippet";
        /** @description Document Space filter. Rejected with 422 together with kind=api_contract; API definitions are Project-owned. */
        spaceId?: components["schemas"]["Id"];
        /** @description FAQ-only active Project category filter (P5-T005). Rejected with 422 when kind is document, api_contract or snippet; omitting kind restricts the answered results to FAQs. */
        categoryId?: components["schemas"]["Id"];
        /** @description Exact Locale filter for Document and FAQ hits. Rejected with 422 together with kind=api_contract because API definitions are locale-neutral. */
        locale?: components["schemas"]["Locale"];
        /** @description Document and FAQ editorial state filter. Rejected with 422 together with kind=api_contract; API definitions have lifecycle, not an editorial state machine. */
        editorialState?: "draft" | "in_review" | "approved" | "archived";
        offset?: number;
        limit?: number;
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Matching authorized project search results */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectSearchResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      /** @description Search service unavailable */
      503: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["SearchUnavailableProblem"];
        };
      };
    };
  };
  listSnippets: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        q?: string;
        lifecycle?: "active" | "archived" | "all";
        includeCounts?: boolean;
        sort?: "id" | "name";
        order?: "asc" | "desc";
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSnippet: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSnippet"];
      };
    };
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Snippet"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SnippetRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getSnippet: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Snippet"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getSnippetDraft: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetDraft"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  saveSnippetDraft: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SaveSnippetDraft"];
      };
    };
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetDraft"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SnippetRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listSnippetRevisions: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        revision?: components["schemas"]["RevisionNumber"];
        /** @description Defaults to true: every item carries its body. Pass false to list summaries without bodies. Any other value than true or false is 422. */
        includeBody?: boolean;
      };
      header?: never;
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetRevisionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSnippetRevision: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateRevision"];
      };
    };
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SnippetRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  approveSnippetRevision: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        snippetId: components["parameters"]["SnippetId"];
        revision: components["parameters"]["SnippetRevisionPath"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ApproveSnippetRevision"];
      };
    };
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SnippetRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  archiveSnippet: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Snippet"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SnippetRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listSnippetReferences: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        snippetId: components["parameters"]["SnippetId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized Snippet operation; see ADR-018 and PROTOCOL.md */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SnippetReferenceList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listPublicationBuilds: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        summary?: boolean;
      };
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Publication candidate build; success remains pending activation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationBuildList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createPublicationBuild: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        publicationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreatePublicationBuild"];
      };
    };
    responses: {
      /** @description Publication candidate build; success remains pending activation */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationBuild"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getPublicationBuild: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Publication candidate build; success remains pending activation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationBuild"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  deletePublicationBuild: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Publication build history entry deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ARCHIVED, PUBLICATION_IN_USE, or PUBLICATION_BUILD_IN_PROGRESS */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["PublicationDeletionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  deletePublicationRollback: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        rollbackId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Publication rollback record deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description ARCHIVED */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["ArchivedProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getPublicationBuildContent: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        buildId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Publication candidate build; success remains pending activation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["ImmutablePrivateCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationBuildContent"];
        };
      };
      304: components["responses"]["NotModifiedImmutable"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Candidate not yet available */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["BuildNotReadyProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getSitePreviews: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable draft preview summaries of one Site; never activates a Site */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SitePreviewSummaryList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSitePreview: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSitePreview"];
      };
    };
    responses: {
      /** @description Authenticated immutable draft preview; never activates a Site */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SitePreview"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["InvalidPublicationCandidate"];
    };
  };
  getSitePreview: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        previewId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authenticated immutable draft preview; never activates a Site */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SitePreview"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSitePreviewBuild: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        previewId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSitePreview"];
      };
    };
    responses: {
      /** @description Authenticated immutable draft preview; never activates a Site */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationBuild"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Authenticated immutable draft preview; never activates a Site */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["CreationProblem"]
            | components["schemas"]["PreviewStaleProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getSitePreviewAssetContent: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        previewId: components["schemas"]["Id"];
        assetId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authenticated immutable draft preview; never activates a Site */
      200: {
        headers: {
          "Cache-Control": components["headers"]["ImmutablePrivateCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AssetVersionContent"];
        };
      };
      304: components["responses"]["NotModifiedImmutable"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getPublicSitePublication: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description PublicSitePublication */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicSitePublication"];
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getPublicSitePublicationResource: {
    parameters: {
      query: {
        /** @description Artifact-relative manifest resource path */
        path: string;
      };
      header?: {
        /** @description Optional conditional tag matched against the pinned resource SHA-256 ETag */
        "If-None-Match"?: string;
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description PublicationResourceContent */
      200: {
        headers: {
          "Cache-Control": components["headers"]["PublicResourceCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PublicationResourceContent"];
        };
      };
      /** @description Not Modified */
      304: {
        headers: {
          "Cache-Control": components["headers"]["PublicResourceCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  searchSite: {
    parameters: {
      query: {
        q: string;
        /** @description Exact target-Locale filter over the reader projection */
        locale?: components["schemas"]["Locale"];
        /** @description Projection type filter: documents, FAQs or API definitions of this exact Publication. api_contract with category is invalid. */
        kind?: "document" | "faq" | "api_contract";
        /** @description FAQ-only opaque category filter key (cat-<12 lowercase hex>). Internal category identities are never accepted or echoed; supplying it with kind=api_contract is an invalid combination. */
        category?: string;
        offset?: number;
        limit?: number;
      };
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description SiteSearchResult over the current active publication */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteSearchResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Search service unavailable or serving gate integrity failure */
      503: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["SearchUnavailableProblem"];
        };
      };
    };
  };
  recordSitePageView: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReaderAnalyticsPageView"];
      };
    };
    responses: {
      /** @description Page view accepted; no body */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["AnalyticsUnavailable"];
    };
  };
  getSiteFeedback: {
    parameters: {
      query: {
        route: components["schemas"]["ReaderAnalyticsRoute"];
      };
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description ReaderFeedbackTally */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ReaderFeedbackTally"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["AnalyticsUnavailable"];
    };
  };
  submitSiteFeedback: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReaderAnalyticsFeedback"];
      };
    };
    responses: {
      /** @description ReaderFeedbackTally after the upsert */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ReaderFeedbackTally"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["AnalyticsUnavailable"];
    };
  };
  listFaqs: {
    parameters: {
      query?: {
        limit?: components["parameters"]["Limit"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        categoryId?: components["schemas"]["Id"];
        uncategorized?: true;
        q?: string;
        editorialState?: "draft" | "in_review" | "approved";
        audience?: components["schemas"]["Audience"];
        locale?: components["schemas"]["Locale"];
        sort?: "id" | "updated_at" | "created_at";
        order?: "asc" | "desc";
      };
      header?: never;
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createFaq: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateFaq"];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getFaq: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteFaq: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description FAQ moved to trash */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DeleteFaqResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or FAQ already in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["AlreadyInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listProjectFaqTrash: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project FAQ trash items */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectFaqTrashList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  emptyProjectFaqTrash: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Project FAQ trash purge summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["EmptyProjectFaqTrashResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  restoreFaq: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description FAQ restored */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or FAQ is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  purgeFaq: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Trashed FAQ permanently purged */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or FAQ is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  createFaqVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateFaqVariant"];
      };
    };
    responses: {
      /** @description FAQ Locale variant created or reopened as clean draft */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["DocumentVariantCreateRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  deleteFaqVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description FAQ Locale variant moved to trash */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project, last active variant, or already in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["LastActiveVariantProblem"]
            | components["schemas"]["AlreadyInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  restoreFaqVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description FAQ Locale variant restored as draft */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or variant is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  purgeFaqVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["parameters"]["FaqId"];
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["LocalePath"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Trashed FAQ Locale variant permanently purged */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or variant is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  createFaqLocale: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateFaqLocale"];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Faq"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getFaqWorkingCopy: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqWorkingCopy"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  saveFaqWorkingCopy: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["FaqSaveWorkingCopy"];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqWorkingCopy"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["FaqConflict"]
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      412: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["FaqPrecondition"]
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listFaqRevisions: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
        limit?: components["parameters"]["Limit"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        revision?: components["schemas"]["RevisionNumber"];
        /** @description Defaults to true: every item carries its body. Pass false to list summaries without bodies. Any other value than true or false is 422. */
        includeBody?: boolean;
      };
      header?: never;
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqRevisionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createFaqRevision: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateRevision"];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["FaqConflict"]
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getFaqEditorial: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqEditorial"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  applyFaqEditorialAction: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["EditorialAction"];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqEditorial"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      /** @description FAQ concurrency, lifecycle or idempotency rejection */
      412: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["EditorialProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listFaqCategories: {
    parameters: {
      query?: {
        limit?: components["parameters"]["Limit"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        includeArchived?: boolean;
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project FAQ categories */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategoryList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createFaqCategory: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateFaqCategory"];
      };
    };
    responses: {
      /** @description Created category; ETag is the If-Match basis for updateFaqCategory */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategory"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or idempotency rejection; no mutation */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["IdempotencyProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getFaqCategory: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description FAQ category */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategory"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateFaqCategory: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateFaqCategory"];
      };
    };
    responses: {
      /** @description Updated category */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategory"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or archived category; no mutation */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["ArchivedProblem"];
        };
      };
      /** @description Stale If-Match; no mutation */
      412: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  archiveFaqCategory: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Archived category representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategory"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or idempotency rejection; no mutation */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["IdempotencyProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getFaqCategoryAssignments: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current category memberships */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategoryAssignments"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceFaqCategoryAssignments: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceFaqCategoryAssignments"];
      };
    };
    responses: {
      /** @description Replaced memberships */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqCategoryAssignments"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project, archived FAQ or idempotency rejection; no mutation */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["IdempotencyProblem"];
        };
      };
      /** @description Stale If-Match; no mutation */
      412: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["ResourcePreconditionProblem"];
        };
      };
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getFaqRelatedDocuments: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
        revision?: components["schemas"]["RevisionNumber"];
      };
      header?: never;
      path: {
        faqId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Resolved related Document occurrences */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["FaqRelatedDocuments"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listApiDefinitions: {
    parameters: {
      query?: {
        limit?: components["parameters"]["Limit"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        lifecycle?: "active" | "archived" | "all";
      };
      header?: never;
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  createApiDefinition: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateApiDefinition"];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinition"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project, idempotency or duplicate slug rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["IdempotencyProblem"]
            | components["schemas"]["ApiDefinitionSlugProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getApiDefinition: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        apiDefinitionId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinition"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  deleteApiDefinition: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        "application/json": components["schemas"]["DeleteApiDefinitionRequest"];
      };
    };
    responses: {
      /** @description API definition moved to Project API trash */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DeleteApiDefinitionResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project, active Site source binding conflict, or already in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NodeInUseProblem"]
            | components["schemas"]["AlreadyInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  updateApiDefinition: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        apiDefinitionId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateApiDefinition"];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinition"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived definition rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["ArchivedProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listProjectApiDefinitionTrash: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project API definition trash items */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectApiDefinitionTrashList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  emptyProjectApiDefinitionTrash: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Project API definition trash purge summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["EmptyProjectApiDefinitionTrashResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getApiDefinitionDeletePreflight: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description API definition deletion impact summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionDeletePreflight"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  restoreApiDefinition: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description API definition restored */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinition"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or API definition is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  purgeApiDefinition: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        apiDefinitionId: components["parameters"]["ApiDefinitionId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ConfirmTrashActionRequest"];
      };
    };
    responses: {
      /** @description Trashed API definition permanently purged */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or API definition is not in trash */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["NotInTrashProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  archiveApiDefinition: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        apiDefinitionId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinition"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["IdempotencyProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  listApiDefinitionRevisions: {
    parameters: {
      query?: {
        limit?: components["parameters"]["Limit"];
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
      };
      header?: never;
      path: {
        apiDefinitionId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionRevisionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  importApiDefinitionRevision: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        apiDefinitionId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ImportApiDefinitionRevision"];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived target or idempotency rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["ArchivedProblem"]
            | components["schemas"]["IdempotencyProblem"];
        };
      };
      /** @description Blocking import or request validation failure */
      422: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json":
            | components["schemas"]["InvalidProblem"]
            | components["schemas"]["ApiDefinitionImportBlockedProblem"];
        };
      };
    };
  };
  preflightApiDefinitionRevision: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["PreflightApiDefinitionRevision"];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionImportPreflight"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived target rejection */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["ArchivedProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getApiDefinitionRevision: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["schemas"]["Id"];
        revision: components["schemas"]["RevisionNumber"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  generateApiDefinitionGuide: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        apiDefinitionId: components["schemas"]["Id"];
        revision: components["schemas"]["RevisionNumber"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["GenerateApiGuideRequest"];
      };
    };
    responses: {
      /** @description Queued AI getting-started guide generation job */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AiGenerationConflict"];
      422: components["responses"]["AiSourceScopeRejected"];
    };
  };
  getApiDefinitionContract: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["schemas"]["Id"];
        revision: components["schemas"]["RevisionNumber"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiDefinitionContract"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  executeApiDefinitionTryIt: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        apiDefinitionId: components["schemas"]["Id"];
        revision: components["schemas"]["RevisionNumber"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        /**
         * @example {
         *       "method": "GET",
         *       "url": "https://api.example.invalid/v1/projects",
         *       "headers": [
         *         {
         *           "name": "Accept",
         *           "value": "application/json"
         *         }
         *       ],
         *       "body": null
         *     }
         */
        "application/json": components["schemas"]["ApiTryItRequest"];
      };
    };
    responses: {
      /** @description Try-It execution result (upstream HTTP response or structured proxy diagnostic) */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ApiTryItResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getOrganizationProfile: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      200: components["responses"]["OrganizationProfileResult"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateOrganizationProfile: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        organizationId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateOrganizationProfile"];
      };
    };
    responses: {
      200: components["responses"]["OrganizationProfileResult"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getOrganizationCounts: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organization entity counts */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationCounts"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listOrganizationMembers: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        q?: string;
        role?: components["schemas"]["PermissionRole"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organization members */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationMemberList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createOrganizationMember: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateOrganizationMember"];
      };
    };
    responses: {
      /** @description Membership created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationMember"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description The identity already holds an Organization membership, the email already belongs to an account (EMAIL_EXISTS), or the explicit username is taken (USERNAME_EXISTS). */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  updateOrganizationMember: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateOrganizationMember"];
      };
    };
    responses: {
      /** @description Updated membership */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationMember"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description LAST_ADMINISTRATOR, USER_HAS_OTHER_ORGANIZATIONS, CANNOT_DISABLE_SELF, EMAIL_EXISTS or USERNAME_EXISTS. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  removeOrganizationMember: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Membership and in-Organization grants removed */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Last administrator would be removed */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["LastAdministratorProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  resetOrganizationMemberPassword: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ResetOrganizationMemberPasswordRequest"];
      };
    };
    responses: {
      /** @description Password reset; temporary password returned only when generated */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ResetOrganizationMemberPasswordResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description USER_HAS_OTHER_ORGANIZATIONS, SELF_PASSWORD_RESET or another state conflict. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  listTeams: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Teams in the Organization */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TeamList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createTeam: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateTeam"];
      };
    };
    responses: {
      /** @description Team created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Team"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getTeam: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        teamId: components["parameters"]["TeamId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Team and its current members */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Team"];
        };
      };
      304: components["responses"]["NotModified"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  updateTeam: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        teamId: components["parameters"]["TeamId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateTeam"];
      };
    };
    responses: {
      /** @description Updated Team */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Team"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  replaceTeamMembers: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        teamId: components["parameters"]["TeamId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceTeamMembers"];
      };
    };
    responses: {
      /** @description Updated Team and members */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Team"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Last effective Project administrator would be removed */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["LastAdministratorProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listProjectMembers: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        q?: string;
        role?: components["schemas"]["PermissionRole"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Effective Project members */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectMemberList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getOrganizationIdentityProvider: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organization identity provider */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationIdentityProvider"];
        };
      };
      304: components["responses"]["NotModified"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  putOrganizationIdentityProvider: {
    parameters: {
      query?: never;
      header?: {
        /** @description Current ETag for an update. Required unless If-None-Match is `*`; neither precondition is 428, a stale tag is 412. */
        "If-Match"?: components["parameters"]["IfMatchOptional"];
        /** @description Send exactly `*` to create the Organization identity provider when it does not exist; an existing provider is 409. */
        "If-None-Match"?: components["parameters"]["IfNoneMatch"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["IdentityProviderWrite"];
      };
    };
    responses: {
      /** @description Updated identity provider */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationIdentityProvider"];
        };
      };
      /** @description Created identity provider */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationIdentityProvider"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdentityConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  deleteOrganizationIdentityProvider: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Identity provider deleted; no content */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdentityConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listIdentityProviderAccounts: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Provider account bindings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["IdentityProviderAccountList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  bindIdentityProviderAccount: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["IdentityProviderAccountBinding"];
      };
    };
    responses: {
      /** @description Account binding stored */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["IdentityProviderAccount"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdentityConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  unbindIdentityProviderAccount: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        userId: components["parameters"]["UserId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Binding removed; no content */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listOrganizationApiTokens: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description API tokens issued by this Organization */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationApiTokenList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createOrganizationApiToken: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateOrganizationApiToken"];
      };
    };
    responses: {
      /** @description Token issued; raw value returned once */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationApiTokenSecret"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description The owner is not a current member of this Organization */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  revokeOrganizationApiToken: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        tokenId: components["parameters"]["ApiTokenId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Token revoked; no content */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  startOidcLogin: {
    parameters: {
      query?: {
        /** @description Exact browser destination from the configured allowlist */
        returnTo?: components["schemas"]["AbsoluteUrl"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Redirect to the identity provider authorization endpoint */
      303: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          Location: components["headers"]["Location"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdentityConflict"];
    };
  };
  completeOidcLogin: {
    parameters: {
      query: {
        code: string;
        state: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Redirect to the allowlisted return URL with the session cookie */
      303: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          Location: components["headers"]["Location"];
          "Set-Cookie": components["headers"]["SetCookie"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      403: components["responses"]["IdentityRejected"];
    };
  };
  getAuthSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current browser session */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AuthSession"];
        };
      };
      401: components["responses"]["Unauthenticated"];
    };
  };
  logoutAuthSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Session revoked; no content */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Set-Cookie": components["headers"]["SetCookie"];
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components["responses"]["Unauthenticated"];
      422: components["responses"]["Invalid"];
    };
  };
  loginWithPassword: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["PasswordLoginRequest"];
      };
    };
    responses: {
      /** @description Authenticated session (docfabric_session is set) or Organization selection required (no cookie). */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Set-Cookie": components["headers"]["SetCookie"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["PasswordLoginResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      422: components["responses"]["Invalid"];
      429: components["responses"]["TooManyRequests"];
    };
  };
  selectLoginOrganization: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SelectLoginOrganizationRequest"];
      };
    };
    responses: {
      /** @description Organization-scoped session created */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Set-Cookie": components["headers"]["SetCookie"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AuthSession"];
        };
      };
      400: components["responses"]["BadRequest"];
      /** @description Selection token missing, expired, consumed or not bound to this user. */
      401: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "WWW-Authenticate": components["headers"]["Authenticate"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      403: components["responses"]["Forbidden"];
      422: components["responses"]["Invalid"];
    };
  };
  listAuthOrganizations: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organizations available to the credential */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AuthOrganizationList"];
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
    };
  };
  switchAuthOrganization: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SwitchAuthOrganizationRequest"];
      };
    };
    responses: {
      /** @description Session moved to the target Organization */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Set-Cookie": components["headers"]["SetCookie"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AuthSession"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      /** @description OIDC session cannot switch in place; or the target Organization is not a current membership. */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  changeAuthPassword: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ChangePasswordRequest"];
      };
    };
    responses: {
      /** @description Password changed; session rotated */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Set-Cookie": components["headers"]["SetCookie"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AuthSession"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      /** @description PASSWORD_NOT_SET or the new password is unchanged */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["Problem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  listOrganizationSiteRuntimes: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description SiteRuntimes for this Organization */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRuntimeList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createOrganizationSiteRuntime: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSiteRuntime"];
      };
    };
    responses: {
      /** @description SiteRuntime created or replayed */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRuntime"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdempotencyRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getOrganizationSiteRuntime: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        runtimeId: components["parameters"]["RuntimeId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description SiteRuntime representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRuntime"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateOrganizationSiteRuntime: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        runtimeId: components["parameters"]["RuntimeId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateSiteRuntime"];
      };
    };
    responses: {
      /** @description SiteRuntime updated */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRuntime"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteRuntimeConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  checkOrganizationSiteRuntimeHealth: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        runtimeId: components["parameters"]["RuntimeId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Health probe result */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRuntimeHealthResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  listSiteEntrypoints: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Site entrypoints */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypointList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSiteEntrypoint: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSiteEntrypoint"];
      };
    };
    responses: {
      /** @description Entrypoint created or replayed */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypoint"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteEntrypointCreateConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  verifySiteEntrypoint: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["VerifySiteEntrypoint"];
      };
    };
    responses: {
      /** @description Entrypoint verification result */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypoint"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteEntrypointVerifyConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  setSitePrimaryEntrypoint: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Updated primary entrypoint */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypoint"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteEntrypointPrimaryConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  revokeSiteEntrypoint: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["RevokeSiteEntrypoint"];
      };
    };
    responses: {
      /** @description Revoked entrypoint */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypoint"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteEntrypointRevokeConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  restoreSiteEntrypoint: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["RestoreSiteEntrypoint"];
      };
    };
    responses: {
      /** @description Restored or already active entrypoint */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypoint"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteEntrypointRestoreConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  releaseSiteEntrypoint: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
        entrypointId: components["parameters"]["EntrypointId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReleaseSiteEntrypoint"];
      };
    };
    responses: {
      /** @description Released or already released entrypoint */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteEntrypoint"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteEntrypointReleaseConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  updateSiteSlug: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateSiteSlug"];
      };
    };
    responses: {
      /** @description Updated Site representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Site"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteSlugConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  setSiteDefaultRuntime: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SetSiteDefaultRuntime"];
      };
    };
    responses: {
      /** @description Updated Site representation with the new defaultEntrypoint */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Site"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SetSiteDefaultRuntimeConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  resolveRuntimeEntrypoint: {
    parameters: {
      query: {
        host: string;
        path: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Matched entrypoint routing and active head pointers */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["RuntimeEntrypointResolution"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["RendererUnauthenticated"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getOrganizationAiSettings: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organization AI settings and current strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationAiSettings"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceOrganizationAiSettings: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceOrganizationAiSettings"];
      };
    };
    responses: {
      /** @description Updated Organization AI settings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["OrganizationAiSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  testOrganizationAiConnection: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["AiConnectionTestRequest"];
      };
    };
    responses: {
      /** @description Non-persisted connection probe result */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiConnectionTestResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getOrganizationAiUsage: {
    parameters: {
      query?: {
        /** @description Inclusive UTC start date. Specify both dates or omit both for the latest 30 UTC days. */
        startDate?: string;
        /** @description Inclusive UTC end date. No future dates; inclusive span is at most 90 days. */
        endDate?: string;
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organization AI usage summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiUsageSummary"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getProjectAiSettings: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project AI settings and current strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectAiSettings"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceProjectAiSettings: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceProjectAiSettings"];
      };
    };
    responses: {
      /** @description Updated Project AI settings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectAiSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listProjectAiJobs: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        /**
         * @description Filter jobs by current lifecycle status (`queued`, `running`, `succeeded`, `failed`, or `cancelled`).
         * @example running
         */
        status?: components["schemas"]["AiJobStatus"];
        /** @description Filter jobs by closed AI job type vocabulary. */
        jobType?: components["schemas"]["AiJobType"];
        /** @description When `true`, includes `inputPayload` and `resultPayload` JSON objects in returned job items. */
        includePayload?: boolean;
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cursor page of Project AI jobs */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiJobList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getProjectAiUsage: {
    parameters: {
      query?: {
        /** @description Inclusive UTC start date. Specify both dates or omit both for the latest 30 UTC days. */
        startDate?: string;
        /** @description Inclusive UTC end date. No future dates; inclusive span is at most 90 days. */
        endDate?: string;
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project AI usage summary */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiUsageSummary"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  generateProjectFaqDrafts: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["GenerateFaqDraftsRequest"];
      };
    };
    responses: {
      /** @description Queued AI FAQ draft generation job */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AiGenerationConflict"];
      422: components["responses"]["AiSourceScopeRejected"];
    };
  };
  getSiteAiSettings: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Site AI settings and current strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteAiSettings"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceSiteAiSettings: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceSiteAiSettings"];
      };
    };
    responses: {
      /** @description Updated Site AI settings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteAiSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  getAiJob: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description AI job state and optional staged result payload */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  cancelAiJob: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cancelled AI job representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AiJobConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  streamProjectAiAuthoring: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["AiAuthoringStreamRequest"];
      };
    };
    responses: {
      /** @description Controlled Server-Sent Events AI authoring stream */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "text/event-stream": string;
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
      429: components["responses"]["AiTooManyRequests"];
      503: components["responses"]["AiUnavailable"];
    };
  };
  askProjectAi: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["AiAskRequest"];
      };
    };
    responses: {
      /** @description Grounded Server-Sent Events Project Q&A stream */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "text/event-stream": string;
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      429: components["responses"]["AiTooManyRequests"];
      503: components["responses"]["AiUnavailable"];
    };
  };
  askPublicSiteAi: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["AiAskRequest"];
      };
    };
    responses: {
      /** @description Grounded Server-Sent Events Site reader Q&A stream */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "text/event-stream": string;
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
      429: components["responses"]["AiTooManyRequests"];
      503: components["responses"]["AiUnavailable"];
    };
  };
  translateDocumentVariant: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["TranslateDocumentVariantRequest"];
      };
    };
    responses: {
      /** @description Queued asynchronous variant translation AI job */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AiJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["TranslateDocumentVariantConflict"];
      422: components["responses"]["Invalid"];
      429: components["responses"]["AiTooManyRequests"];
    };
  };
  streamTranslateDocumentVariant: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["TranslateDocumentVariantRequest"];
      };
    };
    responses: {
      /** @description Controlled Server-Sent Events variant translation stream */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "text/event-stream": string;
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
      429: components["responses"]["AiTooManyRequests"];
      503: components["responses"]["AiUnavailable"];
    };
  };
  applyAiJob: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ApplyAiJobRequest"];
      };
    };
    responses: {
      /** @description Updated WorkingCopy draft containing the applied AI translation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WorkingCopy"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ApplyAiJobConflict"];
      412: components["responses"]["DraftPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  commitAiFaqDraftsJob: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CommitAiFaqDraftsRequest"];
      };
    };
    responses: {
      /** @description FAQ drafts created; the same Idempotency-Key replays this result */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["CommitAiFaqDraftsResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AiCommitConflict"];
      422: components["responses"]["AiSourceScopeRejected"];
    };
  };
  commitAiApiGuideJob: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        jobId: components["parameters"]["JobId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CommitAiApiGuideRequest"];
      };
    };
    responses: {
      /** @description New draft Document created; the same Idempotency-Key replays this result */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["CommitAiApiGuideResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AiCommitConflict"];
      422: components["responses"]["AiSourceScopeRejected"];
    };
  };
  exportDocument: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["DocumentExportRequest"];
      };
    };
    responses: {
      /** @description Exact exported bytes. The media type selects the packaging rule and `Content-Disposition` names the download. */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Content-Disposition": components["headers"]["ContentDisposition"];
          "X-DocFabric-Export-Warnings": components["headers"]["ExportWarnings"];
          [name: string]: unknown;
        };
        content: {
          "text/markdown": string;
          "application/zip": string;
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document": string;
          "application/vnd.docfabric.package+zip": string;
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["ExportScopeRejected"];
    };
  };
  createDocumentExportJob: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["DocumentPdfExportRequest"];
      };
    };
    responses: {
      /** @description Queued single-Document PDF export job */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdempotencyRejected"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["ExportRendererUnavailable"];
    };
  };
  createSpaceExportJob: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SpaceExportRequest"];
      };
    };
    responses: {
      /** @description Queued whole-Space or subtree export job */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["IdempotencyRejected"];
      422: components["responses"]["ExportScopeRejected"];
      503: components["responses"]["ExportRendererUnavailable"];
    };
  };
  listProjectTransferJobs: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        direction?: components["schemas"]["TransferJobDirection"];
        status?: components["schemas"]["TransferJobStatus"];
        jobType?: components["schemas"]["TransferJobType"];
        includePayload?: boolean;
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cursor page of Project transfer jobs, newest first */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJobList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  getTransferJob: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Transfer job state, warnings and artifact metadata */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJob"];
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  deleteTransferJob: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Transfer record deleted together with its stored bytes */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["TransferJobConflict"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  cancelTransferJob: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cancelled transfer job */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["TransferJobConflict"];
      422: components["responses"]["Invalid"];
    };
  };
  getTransferJobArtifact: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Document transfer job identity, distinct from an AI job */
        jobId: components["parameters"]["TransferJobId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Exact artifact bytes under Core authorization */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Content-Disposition": components["headers"]["ContentDisposition"];
          [name: string]: unknown;
        };
        content: {
          "application/pdf": string;
          "application/zip": string;
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document": string;
          "application/vnd.docfabric.package+zip": string;
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["TransferArtifactUnavailable"];
      410: components["responses"]["TransferArtifactExpired"];
    };
  };
  findMissingMermaidRenders: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["MermaidRenderMissingRequest"];
      };
    };
    responses: {
      /** @description Distinct uncached Mermaid diagrams within the caller's readable scope */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["MermaidRenderMissingResponse"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  putMermaidRenderCache: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["PutMermaidRenderCacheRequest"];
      };
    };
    responses: {
      /** @description Cached Mermaid PNG counts */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["MermaidRenderCachePutResponse"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  previewSpaceImport: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "multipart/form-data": components["schemas"]["SpaceImportPreviewRequest"];
      };
    };
    responses: {
      /** @description Structured import preview; nothing was written */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SpaceImportPreview"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      413: components["responses"]["ImportPayloadTooLarge"];
      422: components["responses"]["ImportRejected"];
    };
  };
  commitSpaceImport: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        spaceId: components["parameters"]["SpaceId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "multipart/form-data": components["schemas"]["SpaceImportCommitRequest"];
      };
    };
    responses: {
      /** @description Imported draft Document created synchronously */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ImportedDocument"];
        };
      };
      /** @description Staged archive import queued for the Worker */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["TransferJob"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["ImportCommitForbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ImportCommitConflict"];
      410: components["responses"]["ImportPreviewExpired"];
      413: components["responses"]["ImportPayloadTooLarge"];
      422: components["responses"]["ImportRejected"];
    };
  };
  previewDocumentImport: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "multipart/form-data": components["schemas"]["DocumentImportPreviewRequest"];
      };
    };
    responses: {
      /** @description Overwrite preview; `ETag` quotes the current draft `workingCopyVersion`, the exact value apply must send back. */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentImportPreview"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      413: components["responses"]["ImportPayloadTooLarge"];
      422: components["responses"]["ImportRejected"];
    };
  };
  applyDocumentImport: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
      };
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "multipart/form-data": components["schemas"]["DocumentImportApplyRequest"];
      };
    };
    responses: {
      /** @description Replaced draft body with its rotated concurrency basis */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentImportApplyResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["ImportCommitForbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ImportCommitConflict"];
      412: components["responses"]["DraftPreconditionFailed"];
      413: components["responses"]["ImportPayloadTooLarge"];
      422: components["responses"]["ImportRejected"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listDocumentAnnotationThreads: {
    parameters: {
      query: {
        /** @description Exact Locale variant; never silently fall back to a different variant */
        locale: components["parameters"]["Locale"];
        status?: components["schemas"]["DocumentAnnotationThreadStatusFilter"];
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Annotation threads for the requested Document locale */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationThreadList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  createDocumentAnnotationThread: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocumentAnnotationThreadRequest"];
      };
    };
    responses: {
      /** @description Created annotation thread with its root comment */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationThread"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AnnotationCreateConflict"];
      422: components["responses"]["AnnotationMentionRejected"];
    };
  };
  getDocumentAnnotationThread: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Annotation thread detail */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationThread"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  deleteDocumentAnnotationThread: {
    parameters: {
      query?: never;
      header?: {
        /** @description Optional strong ETag from the target annotation thread or comment representation. No wildcard, weak tag or list. Malformed syntax is 400; a stale tag is 412. */
        "If-Match"?: components["parameters"]["IfMatchOptionalAnnotation"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Annotation thread soft-deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
    };
  };
  createDocumentAnnotationComment: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocumentAnnotationCommentRequest"];
      };
    };
    responses: {
      /** @description Created annotation reply comment */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationComment"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AnnotationCreateConflict"];
      422: components["responses"]["AnnotationMentionRejected"];
    };
  };
  deleteDocumentAnnotationComment: {
    parameters: {
      query?: never;
      header?: {
        /** @description Optional strong ETag from the target annotation thread or comment representation. No wildcard, weak tag or list. Malformed syntax is 400; a stale tag is 412. */
        "If-Match"?: components["parameters"]["IfMatchOptionalAnnotation"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
        /** @description Document annotation comment identity (`ac_...`) */
        commentId: components["parameters"]["AnnotationCommentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Reply comment soft-deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["AnnotationCommentDeleteConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
    };
  };
  updateDocumentAnnotationComment: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
        /** @description Document annotation comment identity (`ac_...`) */
        commentId: components["parameters"]["AnnotationCommentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateDocumentAnnotationCommentRequest"];
      };
    };
    responses: {
      /** @description Updated annotation comment with rotated ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationComment"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["AnnotationMentionRejected"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  resolveDocumentAnnotationThread: {
    parameters: {
      query?: never;
      header?: {
        /** @description Optional strong ETag from the target annotation thread or comment representation. No wildcard, weak tag or list. Malformed syntax is 400; a stale tag is 412. */
        "If-Match"?: components["parameters"]["IfMatchOptionalAnnotation"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Resolved annotation thread */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationThread"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
    };
  };
  reopenDocumentAnnotationThread: {
    parameters: {
      query?: never;
      header?: {
        /** @description Optional strong ETag from the target annotation thread or comment representation. No wildcard, weak tag or list. Malformed syntax is 400; a stale tag is 412. */
        "If-Match"?: components["parameters"]["IfMatchOptionalAnnotation"];
      };
      path: {
        documentId: components["parameters"]["DocumentId"];
        /** @description Document annotation thread identity (`at_...`) */
        threadId: components["parameters"]["AnnotationThreadId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Reopened annotation thread */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationThread"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
    };
  };
  listDocumentAnnotationMentionCandidates: {
    parameters: {
      query?: {
        q?: string;
        limit?: number;
      };
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Eligible mention candidates for the Document */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentAnnotationMentionCandidateList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  listProjectAnnotationInbox: {
    parameters: {
      query?: {
        scope?: components["schemas"]["AnnotationInboxScope"];
        status?: components["schemas"]["DocumentAnnotationThreadStatusFilter"];
        unreadOnly?: boolean;
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Paginated annotation inbox and live unread mention count */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["AnnotationInboxList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  markProjectAnnotationInboxRead: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["MarkProjectAnnotationInboxReadRequest"];
      };
    };
    responses: {
      /** @description Updated personal unread mention count */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["MarkProjectAnnotationInboxReadResponse"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createProjectDrawing: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateProjectDrawingRequest"];
      };
    };
    responses: {
      /** @description Drawing identity and immutable version 1 created */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DrawingRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["DrawingWriteConflict"];
      413: components["responses"]["DrawingPayloadTooLarge"];
      422: components["responses"]["DrawingRejected"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  createDrawingRevision: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDrawingRevisionRequest"];
      };
    };
    responses: {
      /** @description Immutable drawing revision appended */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DrawingRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["DrawingWriteConflict"];
      413: components["responses"]["DrawingPayloadTooLarge"];
      422: components["responses"]["DrawingRejected"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getDrawingRevision: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
        /** @description Exact immutable drawing revision number (>= 1) */
        version: components["parameters"]["DrawingVersion"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable drawing revision metadata */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DrawingRevision"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  getDrawingRevisionSvg: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
        /** @description Exact immutable drawing revision number (>= 1) */
        version: components["parameters"]["DrawingVersion"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Sanitized SVG bytes */
      200: {
        headers: {
          "Cache-Control": components["headers"]["DrawingSvgCacheControl"];
          ETag: components["headers"]["ETag"];
          "X-Content-Type-Options": components["headers"]["XContentTypeOptionsNosniff"];
          "Content-Security-Policy": components["headers"]["ContentSecurityPolicySandbox"];
          [name: string]: unknown;
        };
        content: {
          "image/svg+xml": string;
        };
      };
      304: components["responses"]["NotModifiedImmutable"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getDrawingRevisionSchema: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        /** @description Project-scoped drawing identity (`drw_...`) */
        drawingId: components["parameters"]["DrawingId"];
        /** @description Exact immutable drawing revision number (>= 1) */
        version: components["parameters"]["DrawingVersion"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Immutable drawing revision ViewSchema payload */
      200: {
        headers: {
          "Cache-Control": components["headers"]["ImmutablePrivateCacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DrawingRevisionSchema"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      503: components["responses"]["StorageUnavailable"];
    };
  };
  getSiteDistributionSettings: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Site distribution settings and current strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteDistributionSettings"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  replaceSiteDistributionSettings: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceSiteDistributionSettings"];
      };
    };
    responses: {
      /** @description Updated Site distribution settings */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteDistributionSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listSiteRedirects: {
    parameters: {
      query?: {
        /** @description Optional case-insensitive substring filter matching `sourcePath` or `targetPath`. */
        q?: string;
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cursor page of Site redirect rules */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRedirectList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createSiteRedirect: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        siteId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateSiteRedirect"];
      };
    };
    responses: {
      /** @description Site redirect rule created or replayed */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRedirect"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteRedirectCreateConflict"];
      422: components["responses"]["SiteRedirectRejected"];
    };
  };
  deleteSiteRedirect: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        /** @description Site redirect rule identity (`red_...`) */
        redirectId: components["parameters"]["RedirectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Site redirect rule deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  updateSiteRedirect: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        siteId: components["schemas"]["Id"];
        /** @description Site redirect rule identity (`red_...`) */
        redirectId: components["parameters"]["RedirectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateSiteRedirect"];
      };
    };
    responses: {
      /** @description Updated Site redirect rule */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["SiteRedirect"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["SiteRedirectUpdateConflict"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["SiteRedirectUpdateRejected"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listOrganizationWebhookSubscriptions: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Organization-scoped webhook subscriptions */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscriptionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  createOrganizationWebhookSubscription: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["WebhookSubscriptionCreateRequest"];
      };
    };
    responses: {
      /** @description Subscription created or replayed; plaintext secret returned once */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscriptionCreated"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getOrganizationWebhookSubscription: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Webhook subscription representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscription"];
        };
      };
      304: components["responses"]["NotModified"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  deleteOrganizationWebhookSubscription: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Subscription deleted; no content */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  updateOrganizationWebhookSubscription: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["WebhookSubscriptionUpdateRequest"];
      };
    };
    responses: {
      /** @description Subscription updated; new metadataVersion returned as ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscription"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  rotateOrganizationWebhookSecret: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description New secret returned once; old secret stopped signing */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscriptionSecret"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  testOrganizationWebhookSubscription: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Test delivery enqueued and not yet attempted */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookTestDelivery"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  listOrganizationWebhookDeliveries: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        /** @description Only records in this state. */
        state?: components["schemas"]["WebhookDeliveryState"];
        /** @description Only records of subscriptions on this channel. */
        channel?: components["schemas"]["WebhookSubscriptionChannel"];
        /** @description Only records of this subscription; an unknown or foreign id is an empty page, never another scope. */
        subscriptionId?: components["schemas"]["Id"];
      };
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cursor page of delivery records, newest first */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookDeliveryList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  getOrganizationNotificationSmtpSettings: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description SMTP settings or their authoritative defaults */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["NotificationSmtpSettings"];
        };
      };
      304: components["responses"]["NotModified"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  updateOrganizationNotificationSmtpSettings: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        organizationId: components["parameters"]["OrganizationId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["NotificationSmtpSettingsUpdateRequest"];
      };
    };
    responses: {
      /** @description Settings stored; new metadataVersion returned as ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["NotificationSmtpSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  listProjectWebhookSubscriptions: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Project-scoped webhook subscriptions */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscriptionList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  createProjectWebhookSubscription: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["WebhookSubscriptionCreateRequest"];
      };
    };
    responses: {
      /** @description Subscription created or replayed; plaintext secret returned once */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscriptionCreated"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getProjectWebhookSubscription: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Webhook subscription representation */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscription"];
        };
      };
      304: components["responses"]["NotModified"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  deleteProjectWebhookSubscription: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Subscription deleted; no content */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  updateProjectWebhookSubscription: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["WebhookSubscriptionUpdateRequest"];
      };
    };
    responses: {
      /** @description Subscription updated; new metadataVersion returned as ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscription"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  rotateProjectWebhookSecret: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description New secret returned once; old secret stopped signing */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookSubscriptionSecret"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  testProjectWebhookSubscription: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        subscriptionId: components["parameters"]["SubscriptionId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Test delivery enqueued and not yet attempted */
      202: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookTestDelivery"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  listProjectWebhookDeliveries: {
    parameters: {
      query?: {
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
        /** @description Only records in this state. */
        state?: components["schemas"]["WebhookDeliveryState"];
        /** @description Only records of subscriptions on this channel. */
        channel?: components["schemas"]["WebhookSubscriptionChannel"];
        /** @description Only records of this subscription; an unknown or foreign id is an empty page, never another scope. */
        subscriptionId?: components["schemas"]["Id"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Cursor page of delivery records, newest first */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["WebhookDeliveryList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  listCliDownloads: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description CLI builds bundled with this deployment */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["CliDownloadList"];
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
    };
  };
  downloadCliBuild: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description One of the names returned by `listCliDownloads`; `.exe` appears only for Windows builds. */
        fileName: components["parameters"]["CliDownloadFileName"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Exact bytes of the requested build */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Content-Disposition": components["headers"]["ContentDisposition"];
          "X-Content-Type-Options": components["headers"]["XContentTypeOptionsNosniff"];
          [name: string]: unknown;
        };
        content: {
          "application/octet-stream": string;
        };
      };
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
    };
  };
  listDocumentTemplateCategories: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Built-in and Project template categories */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplateCategoryList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createDocumentTemplateCategory: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocumentTemplateCategory"];
      };
    };
    responses: {
      /** @description Created custom template category with strong ETag */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplateCategoryItem"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived Project or template category name conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateCategoryOperationProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  getDocumentTemplateCategory: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Template category detail with strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplateCategoryItem"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateDocumentTemplateCategory: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["UpdateDocumentTemplateCategory"];
      };
    };
    responses: {
      /** @description Updated custom template category with rotated strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplateCategoryItem"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived, built-in read-only or category name conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateCategoryOperationProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  deleteDocumentTemplateCategory: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        categoryId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Custom template category deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived or built-in category cannot be deleted */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateCategoryOperationProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  listDocumentTemplates: {
    parameters: {
      query?: {
        spaceId?: components["schemas"]["Id"];
        category?: components["schemas"]["DocumentTemplateCategory"];
        scope?: components["schemas"]["DocumentTemplateScope"];
        q?: string;
        includeBuiltins?: boolean;
        /** @description Opaque Keyset continuation; bound to principal, scope, filters, limit and permission generation. Each page reads committed data at query time. Invalid/expired cursor is 400. */
        cursor?: components["parameters"]["Cursor"];
        limit?: components["parameters"]["Limit"];
      };
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized template summaries */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplateList"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  createDocumentTemplate: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocumentTemplate"];
      };
    };
    responses: {
      /** @description Created template with strong ETag */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplate"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived scope or case-insensitive template name conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateOperationProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  importDocumentTemplatePackage: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "multipart/form-data": components["schemas"]["ImportDocumentTemplatePackage"];
      };
    };
    responses: {
      /** @description Imported template with strong ETag and optional warnings */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplate"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived scope, name conflict or package refusal */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateOperationProblem"];
        };
      };
      413: components["responses"]["ImportPayloadTooLarge"];
      422: components["responses"]["ImportRejected"];
    };
  };
  getDocumentTemplate: {
    parameters: {
      query?: never;
      header?: {
        /** @description One strong ETag of a representation the caller already holds. An exact match answers 304 Not Modified without a body; anything else, including a list, a weak tag or a wildcard, answers the full representation. The request is authorized again before either answer. */
        "If-None-Match"?: components["parameters"]["IfNoneMatchETag"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Template detail and strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplate"];
        };
      };
      304: components["responses"]["NotModified"];
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateDocumentTemplate: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceDocumentTemplate"];
      };
    };
    responses: {
      /** @description Updated template with rotated strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplate"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived, built-in read-only or template name conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateOperationProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  deleteDocumentTemplate: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Custom template deleted */
      204: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived or built-in template cannot be deleted */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateOperationProblem"];
        };
      };
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
  createDocumentFromTemplate: {
    parameters: {
      query?: never;
      header: {
        /** @description Required for every POST; client-generated key for one intent, scoped to principal/method/path/query. Success retained 24 hours. See PROTOCOL.md. */
        "Idempotency-Key": components["parameters"]["IdempotencyKey"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["CreateDocumentFromTemplate"];
      };
    };
    responses: {
      /** @description New draft Document created; same Idempotency-Key replays this result */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["Document"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["CreationRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  exportDocumentTemplatePackage: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
        templateId: components["schemas"]["Id"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description .dfpkg V1 archive bytes with attachment filename */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          "Content-Disposition": components["headers"]["ContentDisposition"];
          [name: string]: unknown;
        };
        content: {
          "application/vnd.docfabric.package+zip": string;
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  saveDocumentAsTemplate: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        documentId: components["parameters"]["DocumentId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["SaveDocumentAsTemplate"];
      };
    };
    responses: {
      /** @description New custom template with optional degradation warnings */
      201: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["DocumentTemplate"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      /** @description Archived scope or template name conflict */
      409: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/problem+json": components["schemas"]["TemplateOperationProblem"];
        };
      };
      422: components["responses"]["Invalid"];
    };
  };
  bulkOperateDocuments: {
    parameters: {
      query?: never;
      header?: {
        /** @description Required when action is submit_review; client-generated key for one intent, retained 24 hours per document child key. Ignored for non-idempotent per-document actions except for logging context. */
        "Idempotency-Key"?: string;
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["BulkDocumentOperation"];
      };
    };
    responses: {
      /** @description Per-document outcome details; some items may have failed */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["BulkDocumentOperationResult"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      422: components["responses"]["Invalid"];
    };
  };
  getProjectEditorialSettings: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Effective Project editorial settings and strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectEditorialSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      422: components["responses"]["Invalid"];
    };
  };
  updateProjectEditorialSettings: {
    parameters: {
      query?: never;
      header: {
        /** @description One strong ETag from the same target representation. No wildcard, weak tag or list. Missing is 428; false is 412. */
        "If-Match": components["parameters"]["IfMatch"];
      };
      path: {
        projectId: components["parameters"]["ProjectId"];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        "application/json": components["schemas"]["ReplaceProjectEditorialSettings"];
      };
    };
    responses: {
      /** @description Updated Project editorial settings with rotated strong ETag */
      200: {
        headers: {
          "Cache-Control": components["headers"]["CacheControl"];
          ETag: components["headers"]["ETag"];
          [name: string]: unknown;
        };
        content: {
          "application/json": components["schemas"]["ProjectEditorialSettings"];
        };
      };
      400: components["responses"]["BadRequest"];
      401: components["responses"]["Unauthenticated"];
      403: components["responses"]["Forbidden"];
      404: components["responses"]["NotFound"];
      409: components["responses"]["ArchiveRejected"];
      412: components["responses"]["MetadataPreconditionFailed"];
      422: components["responses"]["Invalid"];
      428: components["responses"]["PreconditionRequired"];
    };
  };
}
