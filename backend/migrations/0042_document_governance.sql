-- P8-T001: Document-level content-governance metadata.
--
-- Owner is the existing documents.owner_user_id column: a metadata label that
-- never grants a role or permission. The two new dates are shared by every
-- Locale variant of the same Document identity; they are not copied into
-- WorkingCopies, Revisions, Site Drafts or Publication snapshots.
--
-- review_date is the next review due date. expiration_date is the last valid
-- day of the content. Both are optional and independent. Health markers are
-- derived at read time from the server's UTC calendar date and are never
-- stored, scheduled or written back by a background job: a due or expired
-- Document keeps its editorial state, approved Revision and active
-- Publication until a user explicitly edits or publishes it.
ALTER TABLE documents ADD COLUMN review_date date;
ALTER TABLE documents ADD COLUMN expiration_date date;
