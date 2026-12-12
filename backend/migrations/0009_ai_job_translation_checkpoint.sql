-- P8-T023: durable translation checkpoint and token billing ledger for
-- asynchronous AI translation. A worker that loses its lease or restarts can
-- resume after the last completed batch instead of re-billing the whole
-- document. Content stays in the job row only while the job is running; the
-- final result_payload owns the staged preview.
ALTER TABLE public.ai_jobs
    ADD COLUMN checkpoint_payload jsonb,
    ADD COLUMN billed_prompt_tokens bigint NOT NULL DEFAULT 0;

ALTER TABLE public.ai_jobs
    ADD CONSTRAINT ai_jobs_checkpoint_payload_check CHECK (
        checkpoint_payload IS NULL OR jsonb_typeof(checkpoint_payload) = 'object'
    ),
    ADD CONSTRAINT ai_jobs_billed_prompt_tokens_check CHECK (billed_prompt_tokens >= 0);
