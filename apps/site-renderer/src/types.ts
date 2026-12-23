import type { ApiDefinitionContract } from "@docfabric/api-contract-model";

export interface KDocNode {
  type: string;
  id?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: KDocNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

export interface KDocDocument {
  schema: "kdoc";
  version: 1;
  type: "document";
  content: KDocNode[];
}

export interface AssetBinding {
  blockId: string;
  assetId: string;
  version: number;
  altText?: string;
}

export interface DrawingBinding {
  blockId: string;
  drawingId: string;
  version: number;
  title?: string;
}

export interface SnippetBinding {
  blockId: string;
  snippetId: string;
  revision: number;
  locale: string;
}

export interface DocumentBinding {
  blockId: string;
  occurrenceId?: string;
  documentId: string;
  targetLocale: string;
}

export interface ApiBinding {
  blockId: string;
  apiDefinitionId: string;
  definitionRevision: number;
  targetLocale: string;
}

export interface Bindings {
  assets: AssetBinding[];
  drawings?: DrawingBinding[];
  snippets: SnippetBinding[];
  documents: DocumentBinding[];
  apis: ApiBinding[];
}

export interface PublicationDocument {
  documentId: string;
  spaceId: string;
  revision: number;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  audience: string;
  title: string;
  route: string;
  body: KDocDocument;
  bindings: Bindings;
}

export interface PublicationSnippet {
  snippetId: string;
  revision: number;
  locale: string;
  title?: string;
  body: KDocDocument;
  bindings: Bindings;
}

export interface PublicationApi {
  scope: string;
  projectId: string;
  apiDefinitionId: string;
  definitionRevision: number;
  apiVersion: string;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  audience: string;
  title: string;
  route: string;
  payload: {
    path: string;
    sha256: string;
    mediaType: string;
  };
}

export interface FaqCategoryRef {
  categoryId: string;
  name: string;
  sortOrder: number;
}

export interface PublicationFaq {
  scope: "project";
  projectId: string;
  faqId: string;
  revision: number;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  audience: string;
  title: string;
  route: string;
  payload: {
    path: string;
    sha256: string;
    mediaType: string;
  };
}

/** Closed Publication FAQ payload V1 (historical read-only, P5-T004). */
export interface FaqPayloadV1 {
  schema: "faq-payload";
  version: 1;
  projectId: string;
  faqId: string;
  revision: number;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  question: string;
  audience: string;
  applicableProductVersionIds: string[];
  answer: KDocDocument;
  bindings: Bindings;
  categories: FaqCategoryRef[];
}

/** Closed Publication FAQ payload V3 (retires applicableProductVersionIds, ADR-057). */
export interface FaqPayloadV3 extends Omit<
  FaqPayloadV1,
  "version" | "applicableProductVersionIds"
> {
  version: 3;
}

export type FaqPayload = FaqPayloadV1 | FaqPayloadV3;

/** Closed normalized contract carried by one fixed api-payload (P6-T004/T005). */
export type {
  ApiContractConstraints,
  ApiContractHeader,
  ApiContractMediaType,
  ApiContractNamedExample,
  ApiContractOperation,
  ApiContractParameter,
  ApiContractRequestBody,
  ApiContractResponse,
  ApiContractSchema,
  ApiContractSchemaProperty,
  ApiContractSecurityFlow,
  ApiContractSecurityRequirement,
  ApiContractSecurityScheme,
  ApiContractSecurityScope,
  ApiContractServer,
  ApiContractTag,
  ApiContractTypeRef,
  ApiContractUnresolvedReference,
  ApiContractVariantKind,
  ApiDefinitionContract,
} from "@docfabric/api-contract-model";

/** Closed Publication API payload V1 (P6-T005). */
export interface ApiPayload {
  schema: "api-payload";
  version: 1;
  projectId: string;
  apiDefinitionId: string;
  definitionRevision: number;
  apiVersion: string;
  openapiVersion: string;
  sourceFormat: "yaml" | "json";
  title: string;
  description: string;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  validationState: "valid" | "warning";
  document: string;
  documentSha256: string;
  documentByteSize: number;
  contract: ApiDefinitionContract;
}

export interface PublicationAsset {
  assetId: string;
  version: number;
  resource: {
    path: string;
    sha256: string;
    mediaType: string;
  };
  defaultAltText: string;
  name?: string;
  byteSize?: number;
}

export interface NavigationPage {
  kind: "page";
  id: string;
  label: string;
  target: {
    kind: string;
    documentId?: string;
    faqId?: string;
    apiDefinitionId?: string;
  };
  /** Optional wiki children below this document link. */
  children?: NavNode[];
}

export interface NavigationGroup {
  kind: "group";
  id: string;
  label: string;
  children: NavNode[];
}

export type NavNode = NavigationGroup | NavigationPage;

export interface NavigationTree {
  targetLocale: string;
  items: NavNode[];
}

/** Full eight-token theme carried by the publication row (remote mode). */
export interface ThemeTokens {
  brandPrimary: string;
  pageBackground: string;
  bodyText: string;
  bodyLink: string;
  sidebarBackground: string;
  mutedText: string;
  borderDivider: string;
  containerBackground: string;
  fontFamily?: string;
}

export type SiteTemplateKey =
  | "help-center"
  | "developer-portal"
  | "internal-knowledge"
  | "partner-portal"
  | "blank";

export type SiteColorMode = "light" | "dark" | "system";
export type SiteHomeMode = "portal" | "first-doc";
export type SiteContentWidth = "standard" | "wide";

export interface ThemeAppearanceAsset {
  assetId: string;
  version: number;
  resourcePath: string;
}

export interface ThemeAppearanceLink {
  label: string;
  url: string;
}

export interface ThemeAppearanceAnnouncement {
  enabled: boolean;
  text: string;
  linkLabel?: string | null;
  linkUrl?: string | null;
}

export interface ThemeAppearanceHero {
  title?: string | null;
  subtitle?: string | null;
  cliCommand?: string | null;
  quickTopics?: ThemeAppearanceLink[];
}

export interface ThemeAppearanceFooterColumn {
  title: string;
  links: ThemeAppearanceLink[];
}

export interface ThemeAppearanceFooter {
  copyright?: string | null;
  columns?: ThemeAppearanceFooterColumn[];
}

export interface ThemeAppearance {
  colorMode: SiteColorMode;
  homeMode: SiteHomeMode;
  contentWidth: SiteContentWidth;
  brandSubtitle?: string | null;
  logo?: ThemeAppearanceAsset | null;
  darkLogo?: ThemeAppearanceAsset | null;
  favicon?: ThemeAppearanceAsset | null;
  announcement?: ThemeAppearanceAnnouncement | null;
  hero?: ThemeAppearanceHero | null;
  headerLinks?: ThemeAppearanceLink[];
  footer?: ThemeAppearanceFooter | null;
}

/** One frozen documentRef excerpt target (Publication V2, ADR-055 §4/§7). */
export interface PublicationExcerptTarget {
  documentId: string;
  revision: number;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  title: string;
  blockId: string;
  content: KDocNode[];
}

/**
 * Publication V2 excerpt entry. `(sourceBlockId, sourceLocale)` is unique; an
 * unavailable entry never carries target identity, title, revision or counts.
 */
export interface PublicationExcerpt {
  sourceBlockId: string;
  sourceLocale?: string;
  available: boolean;
  target?: PublicationExcerptTarget;
}

export interface PublicationManifestV1 {
  schema: "publication";
  version: 1;
  publicationId: string;
  site: {
    siteId: string;
    projectId: string;
    name: string;
    access: {
      mode: string;
      policyId?: string;
      policyRevision?: number;
    };
  };
  theme: {
    name: string;
    presetKey?: string;
    tokens: Record<string, string>;
    darkTokens?: Partial<ThemeTokens>;
    appearance?: ThemeAppearance;
  };
  fontFamily?: string;
  locales: {
    default: string;
    targets: string[];
    missingTranslation: "hide" | "fallback-to-default";
  };
  productVersion: {
    productVersionId: string;
    label: string;
  } | null;
  navigation: NavigationTree[];
  documents: PublicationDocument[];
  snippets: PublicationSnippet[];
  faqs: PublicationFaq[];
  apis: PublicationApi[];
  assets: PublicationAsset[];
  resolution: {
    hidden: Array<{
      kind: string;
      documentId?: string;
      faqId?: string;
      spaceId?: string;
      targetLocale: string;
      reason: string;
    }>;
    archivedSpaces: Array<{
      spaceId: string;
      reason: string;
    }>;
  };
}

export interface PublicationManifestV2 extends Omit<
  PublicationManifestV1,
  "version"
> {
  version: 2;
  excerpts: PublicationExcerpt[];
}

export type FilePreviewKind = "pdf" | "image" | "text" | "download";

export interface PublicationResourceRef {
  path: string;
  sha256: string;
  mediaType: string;
}

export interface PublicationDrawing {
  drawingId: string;
  version: number;
  resource: PublicationResourceRef;
}

export interface PublicationFileDocument {
  documentId: string;
  spaceId: string;
  version: number;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  audience: string;
  title: string;
  description: string;
  route: string;
  originalFilename: string;
  extension: string;
  mediaType: string;
  byteSize: number;
  previewKind: FilePreviewKind;
  resource: PublicationResourceRef;
}

export interface PublicationBoardDocument {
  documentId: string;
  spaceId: string;
  version: number;
  drawingId: string;
  drawingVersion: number;
  locale: {
    target: string;
    actual: string;
    fallback: boolean;
  };
  audience: string;
  title: string;
  description: string;
  route: string;
  extractedText?: string;
  svg: PublicationResourceRef;
  png?: PublicationResourceRef;
}

export interface PublicationManifestV3 extends Omit<
  PublicationManifestV1,
  "version" | "productVersion"
> {
  version: 3;
  excerpts: PublicationExcerpt[];
  drawings?: PublicationDrawing[];
  files?: PublicationFileDocument[];
  boards?: PublicationBoardDocument[];
}

/** Publication V1/V2 stay readable; new snapshots are V3 without productVersion (ADR-057). */
export type PublicationManifest =
  PublicationManifestV1 | PublicationManifestV2 | PublicationManifestV3;

/** Optional site distribution settings carried on internal runtime resolve (OpenAPI 0.97.0). */
export interface RuntimeSiteDistribution {
  robotsDisallowAll: boolean;
  robotsExtraRules: string;
  llmsTxtEnabled: boolean;
  llmsFullTxtEnabled: boolean;
  llmsFullMaxBytes: number;
  markdownEndpointsEnabled: boolean;
  mcpEnabled: boolean;
}

/** Optional runtime 301/302/307/308 redirect directive (OpenAPI 0.96.0). */
export interface RuntimeRedirectDirective {
  statusCode: 301 | 302 | 307 | 308;
  location: string;
}
