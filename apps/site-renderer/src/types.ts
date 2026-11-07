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

export interface SnippetBinding {
  blockId: string;
  snippetId: string;
  revision: number;
  locale: string;
}

export interface DocumentBinding {
  blockId: string;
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

/** Closed Publication FAQ payload V1 (P5-T004). */
export interface FaqPayload {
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

export interface PublicationAsset {
  assetId: string;
  version: number;
  resource: {
    path: string;
    sha256: string;
    mediaType: string;
  };
  defaultAltText: string;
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

export interface PublicationManifest {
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
    tokens: Record<string, string>;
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
