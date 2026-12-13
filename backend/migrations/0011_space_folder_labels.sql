ALTER TABLE public.space_nodes
    ADD COLUMN labels jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.space_nodes
    ADD CONSTRAINT space_nodes_labels_check
    CHECK (
        jsonb_typeof(labels) = 'object'
        AND ((kind = 'folder') OR (labels = '{}'::jsonb))
    );
