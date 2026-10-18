-- P0-T012: storage foundation. No service, publication or approval side effects.
CREATE DOMAIN core_id AS text CHECK (VALUE ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$');
CREATE DOMAIN core_locale AS text CHECK (VALUE ~ '^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$');
CREATE DOMAIN core_token AS text CHECK (VALUE ~ '^[A-Za-z0-9_-]{1,128}$');
CREATE DOMAIN core_revision AS bigint CHECK (VALUE BETWEEN 1 AND 9007199254740991);
CREATE TYPE core_role AS ENUM ('administrator', 'editor', 'reviewer', 'viewer');
CREATE TYPE core_lifecycle AS ENUM ('active', 'archived');
CREATE TYPE core_editorial_state AS ENUM ('draft', 'in_review', 'approved', 'archived');
CREATE TYPE core_audience AS ENUM ('Public', 'Customer', 'Partner', 'Internal', 'Private');

CREATE TABLE organizations (
  id core_id PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id core_id PRIMARY KEY,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE projects (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  lifecycle core_lifecycle NOT NULL DEFAULT 'active',
  default_locale core_locale NOT NULL,
  default_product_version_id core_id,
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE project_versions (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, id)
);
ALTER TABLE projects ADD FOREIGN KEY (id, default_product_version_id)
  REFERENCES project_versions(project_id, id);
CREATE TABLE spaces (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  lifecycle core_lifecycle NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, id)
);
CREATE TABLE collections (
  id core_id PRIMARY KEY,
  space_id core_id NOT NULL REFERENCES spaces(id),
  name text NOT NULL,
  UNIQUE (space_id, id)
);
CREATE TABLE documents (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL,
  space_id core_id NOT NULL,
  owner_user_id core_id REFERENCES users(id),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, space_id) REFERENCES spaces(project_id, id),
  UNIQUE (space_id, id)
);
CREATE TABLE collection_documents (
  space_id core_id NOT NULL,
  collection_id core_id NOT NULL,
  document_id core_id NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  PRIMARY KEY (collection_id, document_id),
  FOREIGN KEY (space_id, collection_id) REFERENCES collections(space_id, id),
  FOREIGN KEY (space_id, document_id) REFERENCES documents(space_id, id)
);
CREATE UNIQUE INDEX collection_documents_one_primary ON collection_documents(document_id) WHERE is_primary;
CREATE TABLE document_variants (
  document_id core_id NOT NULL REFERENCES documents(id),
  locale core_locale NOT NULL,
  editorial_state core_editorial_state NOT NULL DEFAULT 'draft',
  approved_revision core_revision,
  review_revision core_revision,
  PRIMARY KEY (document_id, locale)
);
CREATE TABLE document_working_copies (
  document_id core_id NOT NULL,
  locale core_locale NOT NULL,
  version core_token NOT NULL,
  title text NOT NULL,
  audience core_audience NOT NULL,
  applicable_product_version_ids jsonb NOT NULL,
  body jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, locale),
  FOREIGN KEY (document_id, locale) REFERENCES document_variants(document_id, locale),
  CHECK (jsonb_typeof(applicable_product_version_ids) = 'array'),
  CHECK (jsonb_typeof(body) = 'object')
);
CREATE TABLE document_revisions (
  document_id core_id NOT NULL,
  locale core_locale NOT NULL,
  revision_no core_revision NOT NULL,
  source_working_copy_version core_token NOT NULL,
  title text NOT NULL,
  audience core_audience NOT NULL,
  applicable_product_version_ids jsonb NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, locale, revision_no),
  FOREIGN KEY (document_id, locale) REFERENCES document_variants(document_id, locale),
  CHECK (jsonb_typeof(applicable_product_version_ids) = 'array'),
  CHECK (jsonb_typeof(body) = 'object')
);
ALTER TABLE document_variants ADD FOREIGN KEY (document_id, locale, approved_revision)
  REFERENCES document_revisions(document_id, locale, revision_no);
ALTER TABLE document_variants ADD FOREIGN KEY (document_id, locale, review_revision)
  REFERENCES document_revisions(document_id, locale, revision_no);

CREATE TABLE assets (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  default_alt_text text NOT NULL DEFAULT ''
);
CREATE TABLE asset_versions (
  asset_id core_id NOT NULL REFERENCES assets(id),
  version core_revision NOT NULL,
  object_key text NOT NULL UNIQUE,
  media_type text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (asset_id, version)
);
CREATE TABLE snippets (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  name text NOT NULL
);
CREATE TABLE snippet_revisions (
  snippet_id core_id NOT NULL REFERENCES snippets(id),
  revision_no core_revision NOT NULL,
  locale core_locale NOT NULL,
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  approved_at timestamptz,
  approved_by core_id REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (snippet_id, revision_no, locale),
  CHECK ((approved_at IS NULL) = (approved_by IS NULL))
);
CREATE TABLE outbox_events (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  event_type text NOT NULL,
  aggregate_id core_id NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);
CREATE INDEX outbox_events_pending ON outbox_events(available_at, id) WHERE processed_at IS NULL;
