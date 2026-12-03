-- Whole-Space / subtree EPUB export job type support.
-- Historical migrations 0001..0068 remain byte-for-byte unchanged. Brings the
-- manifest to 69 migrations / 137 public tables / 42 z_core_change triggers.
--
-- Extends document_transfer_jobs job_type and direction-type pair constraints
-- to accept `export_space_epub` alongside the existing export formats.

ALTER TABLE public.document_transfer_jobs
  DROP CONSTRAINT document_transfer_jobs_job_type_check;

ALTER TABLE public.document_transfer_jobs
  ADD CONSTRAINT document_transfer_jobs_job_type_check CHECK (
    job_type IN (
      'export_document_pdf',
      'export_space_pdf',
      'export_space_docx_zip',
      'export_space_markdown_zip',
      'export_space_epub',
      'import_markdown_zip'
    )
  );

ALTER TABLE public.document_transfer_jobs
  DROP CONSTRAINT document_transfer_jobs_direction_type_check;

ALTER TABLE public.document_transfer_jobs
  ADD CONSTRAINT document_transfer_jobs_direction_type_check CHECK (
    (direction = 'export' AND job_type IN (
      'export_document_pdf',
      'export_space_pdf',
      'export_space_docx_zip',
      'export_space_markdown_zip',
      'export_space_epub'
    ))
    OR (direction = 'import' AND job_type = 'import_markdown_zip')
  );
