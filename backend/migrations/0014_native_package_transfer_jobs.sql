-- P2-T152 (ADR-078): extend document_transfer_jobs job_type and direction_type
-- constraints for native lossless package (.dfpkg) space export and import jobs.
-- Forward-only migration; space_id remains nullable (ON DELETE SET NULL).

ALTER TABLE public.document_transfer_jobs
  DROP CONSTRAINT document_transfer_jobs_job_type_check,
  ADD CONSTRAINT document_transfer_jobs_job_type_check CHECK (
    job_type = ANY (ARRAY[
      'export_document_pdf'::text,
      'export_space_pdf'::text,
      'export_space_docx_zip'::text,
      'export_space_markdown_zip'::text,
      'export_space_epub'::text,
      'export_space_native'::text,
      'import_markdown_zip'::text,
      'import_space_native'::text,
      'import_new_space_native'::text
    ])
  );

ALTER TABLE public.document_transfer_jobs
  DROP CONSTRAINT document_transfer_jobs_direction_type_check,
  ADD CONSTRAINT document_transfer_jobs_direction_type_check CHECK (
    (
      direction = 'export'::text
      AND job_type = ANY (ARRAY[
        'export_document_pdf'::text,
        'export_space_pdf'::text,
        'export_space_docx_zip'::text,
        'export_space_markdown_zip'::text,
        'export_space_epub'::text,
        'export_space_native'::text
      ])
    )
    OR (
      direction = 'import'::text
      AND job_type = ANY (ARRAY[
        'import_markdown_zip'::text,
        'import_space_native'::text,
        'import_new_space_native'::text
      ])
    )
  );
