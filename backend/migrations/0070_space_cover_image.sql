-- Space cover image asset attribute.
-- Historical migrations 0001..0069 remain byte-for-byte unchanged. Brings the
-- manifest to 70 migrations / 137 public tables / 42 z_core_change triggers.

ALTER TABLE public.spaces
  ADD COLUMN cover_image_asset_id core_id;

DELETE FROM public.space_list_snapshots WHERE expires_at <= clock_timestamp();
UPDATE public.space_list_snapshots snapshot
SET items = COALESCE((
  SELECT jsonb_agg(
    entry.item || jsonb_build_object('coverImageAssetId', s.cover_image_asset_id)
    ORDER BY entry.position
  )
  FROM jsonb_array_elements(snapshot.items) WITH ORDINALITY AS entry(item, position)
  LEFT JOIN public.spaces s
    ON s.id = entry.item->>'spaceId'
   AND s.project_id = snapshot.project_id
), '[]'::jsonb);
