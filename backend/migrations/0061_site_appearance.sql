-- P3-T038: Controlled Site appearance persistence on site_theme (ADR-058).
-- Historical migrations 0001-0060 remain untouched. Existing rows receive an
-- empty appearance object '{}'::jsonb; existing 8-token overrides constraints in
-- core_site_theme_shape() remain strictly unchanged.
ALTER TABLE site_theme
  ADD COLUMN appearance jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE FUNCTION core_site_appearance_url_safe(url text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT char_length(url) BETWEEN 1 AND 2048
    AND url ~ '^(/$|/[^/[:space:][:cntrl:]<>"\\][^[:space:][:cntrl:]<>"\\]*|https?://[^[:space:][:cntrl:]<>"\\]+)$';
$$;

CREATE FUNCTION core_site_appearance_links_valid(links jsonb, max_count int, field_name text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  item jsonb;
  link_keys text[] := ARRAY['label', 'url'];
/* Core helper body */ BEGIN
  IF links IS NULL OR jsonb_typeof(links) <> 'array' THEN
    RAISE EXCEPTION '% must be an array', field_name;
  END IF;
  IF jsonb_array_length(links) > max_count THEN
    RAISE EXCEPTION '% exceeds maximum length of %', field_name, max_count;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(links) LOOP
    IF jsonb_typeof(item) <> 'object' THEN
      RAISE EXCEPTION '% items must be objects', field_name;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(item) k WHERE NOT (k = ANY(link_keys))) THEN
      RAISE EXCEPTION '% item fields are a closed set', field_name;
    END IF;
    IF NOT (item ? 'label') OR jsonb_typeof(item->'label') <> 'string'
       OR char_length(item->>'label') < 1 OR char_length(item->>'label') > 40 THEN
      RAISE EXCEPTION '% item label must be 1..40 characters', field_name;
    END IF;
    IF NOT (item ? 'url') OR jsonb_typeof(item->'url') <> 'string'
       OR NOT core_site_appearance_url_safe(item->>'url') THEN
      RAISE EXCEPTION '% item url must be a safe relative or http(s) URL', field_name;
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION core_site_appearance_shape() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed text[] := ARRAY[
    'colorMode', 'homeMode', 'contentWidth', 'brandSubtitle',
    'logoAssetId', 'darkLogoAssetId', 'faviconAssetId',
    'announcement', 'hero', 'headerLinks', 'footer'
  ];
  announcement_keys text[] := ARRAY['enabled', 'text', 'linkLabel', 'linkUrl'];
  hero_keys text[] := ARRAY['title', 'subtitle', 'cliCommand', 'quickTopics'];
  footer_keys text[] := ARRAY['copyright', 'columns'];
  column_keys text[] := ARRAY['title', 'links'];
  obj jsonb;
  col jsonb;
  asset_key text;
/* Core trigger body */ BEGIN
  IF NEW.appearance IS NULL OR jsonb_typeof(NEW.appearance) <> 'object' THEN
    RAISE EXCEPTION 'Site appearance is an object';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(NEW.appearance) k
     WHERE NOT (k = ANY(allowed))) THEN
    RAISE EXCEPTION 'Site appearance fields are a closed set';
  END IF;
  IF NEW.appearance ? 'colorMode' THEN
    IF jsonb_typeof(NEW.appearance->'colorMode') <> 'string'
       OR (NEW.appearance->>'colorMode') NOT IN ('light', 'dark', 'system') THEN
      RAISE EXCEPTION 'Invalid Site appearance colorMode';
    END IF;
  END IF;
  IF NEW.appearance ? 'homeMode' THEN
    IF jsonb_typeof(NEW.appearance->'homeMode') <> 'string'
       OR (NEW.appearance->>'homeMode') NOT IN ('portal', 'first-doc') THEN
      RAISE EXCEPTION 'Invalid Site appearance homeMode';
    END IF;
  END IF;
  IF NEW.appearance ? 'contentWidth' THEN
    IF jsonb_typeof(NEW.appearance->'contentWidth') <> 'string'
       OR (NEW.appearance->>'contentWidth') NOT IN ('standard', 'wide') THEN
      RAISE EXCEPTION 'Invalid Site appearance contentWidth';
    END IF;
  END IF;
  IF NEW.appearance ? 'brandSubtitle' AND jsonb_typeof(NEW.appearance->'brandSubtitle') <> 'null' THEN
    IF jsonb_typeof(NEW.appearance->'brandSubtitle') <> 'string'
       OR char_length(NEW.appearance->>'brandSubtitle') > 60 THEN
      RAISE EXCEPTION 'Site appearance brandSubtitle exceeds 60 characters';
    END IF;
  END IF;
  FOREACH asset_key IN ARRAY ARRAY['logoAssetId', 'darkLogoAssetId', 'faviconAssetId'] LOOP
    IF NEW.appearance ? asset_key AND jsonb_typeof(NEW.appearance->asset_key) <> 'null' THEN
      IF jsonb_typeof(NEW.appearance->asset_key) <> 'string'
         OR (NEW.appearance->>asset_key) !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
        RAISE EXCEPTION 'Site appearance % must be a valid asset ID', asset_key;
      END IF;
    END IF;
  END LOOP;
  IF NEW.appearance ? 'headerLinks' THEN
    PERFORM core_site_appearance_links_valid(NEW.appearance->'headerLinks', 5, 'headerLinks');
  END IF;
  IF NEW.appearance ? 'announcement' AND jsonb_typeof(NEW.appearance->'announcement') <> 'null' THEN
    obj := NEW.appearance->'announcement';
    IF jsonb_typeof(obj) <> 'object' THEN
      RAISE EXCEPTION 'Site appearance announcement must be an object';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(obj) k WHERE NOT (k = ANY(announcement_keys))) THEN
      RAISE EXCEPTION 'Site appearance announcement fields are a closed set';
    END IF;
    IF NOT (obj ? 'enabled') OR jsonb_typeof(obj->'enabled') <> 'boolean' THEN
      RAISE EXCEPTION 'Site appearance announcement enabled must be a boolean';
    END IF;
    IF NOT (obj ? 'text') OR jsonb_typeof(obj->'text') <> 'string' OR char_length(obj->>'text') > 160 THEN
      RAISE EXCEPTION 'Site appearance announcement text must be <= 160 characters';
    END IF;
    IF obj ? 'linkLabel' AND jsonb_typeof(obj->'linkLabel') <> 'null' THEN
      IF jsonb_typeof(obj->'linkLabel') <> 'string' OR char_length(obj->>'linkLabel') > 40 THEN
        RAISE EXCEPTION 'Site appearance announcement linkLabel must be <= 40 characters';
      END IF;
    END IF;
    IF obj ? 'linkUrl' AND jsonb_typeof(obj->'linkUrl') <> 'null' THEN
      IF jsonb_typeof(obj->'linkUrl') <> 'string' OR NOT core_site_appearance_url_safe(obj->>'linkUrl') THEN
        RAISE EXCEPTION 'Site appearance announcement linkUrl must be a safe URL';
      END IF;
    END IF;
  END IF;
  IF NEW.appearance ? 'hero' AND jsonb_typeof(NEW.appearance->'hero') <> 'null' THEN
    obj := NEW.appearance->'hero';
    IF jsonb_typeof(obj) <> 'object' THEN
      RAISE EXCEPTION 'Site appearance hero must be an object';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(obj) k WHERE NOT (k = ANY(hero_keys))) THEN
      RAISE EXCEPTION 'Site appearance hero fields are a closed set';
    END IF;
    IF obj ? 'title' AND jsonb_typeof(obj->'title') <> 'null' THEN
      IF jsonb_typeof(obj->'title') <> 'string' OR char_length(obj->>'title') > 100 THEN
        RAISE EXCEPTION 'Site appearance hero title must be <= 100 characters';
      END IF;
    END IF;
    IF obj ? 'subtitle' AND jsonb_typeof(obj->'subtitle') <> 'null' THEN
      IF jsonb_typeof(obj->'subtitle') <> 'string' OR char_length(obj->>'subtitle') > 240 THEN
        RAISE EXCEPTION 'Site appearance hero subtitle must be <= 240 characters';
      END IF;
    END IF;
    IF obj ? 'cliCommand' AND jsonb_typeof(obj->'cliCommand') <> 'null' THEN
      IF jsonb_typeof(obj->'cliCommand') <> 'string' OR char_length(obj->>'cliCommand') > 160 THEN
        RAISE EXCEPTION 'Site appearance hero cliCommand must be <= 160 characters';
      END IF;
    END IF;
    IF obj ? 'quickTopics' THEN
      PERFORM core_site_appearance_links_valid(obj->'quickTopics', 6, 'hero.quickTopics');
    END IF;
  END IF;
  IF NEW.appearance ? 'footer' AND jsonb_typeof(NEW.appearance->'footer') <> 'null' THEN
    obj := NEW.appearance->'footer';
    IF jsonb_typeof(obj) <> 'object' THEN
      RAISE EXCEPTION 'Site appearance footer must be an object';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(obj) k WHERE NOT (k = ANY(footer_keys))) THEN
      RAISE EXCEPTION 'Site appearance footer fields are a closed set';
    END IF;
    IF obj ? 'copyright' AND jsonb_typeof(obj->'copyright') <> 'null' THEN
      IF jsonb_typeof(obj->'copyright') <> 'string' OR char_length(obj->>'copyright') > 160 THEN
        RAISE EXCEPTION 'Site appearance footer copyright must be <= 160 characters';
      END IF;
    END IF;
    IF obj ? 'columns' THEN
      IF jsonb_typeof(obj->'columns') <> 'array' THEN
        RAISE EXCEPTION 'Site appearance footer columns must be an array';
      END IF;
      IF jsonb_array_length(obj->'columns') > 2 THEN
        RAISE EXCEPTION 'Site appearance footer columns exceeds maximum length of 2';
      END IF;
      FOR col IN SELECT value FROM jsonb_array_elements(obj->'columns') LOOP
        IF jsonb_typeof(col) <> 'object' THEN
          RAISE EXCEPTION 'Site appearance footer column must be an object';
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(col) k WHERE NOT (k = ANY(column_keys))) THEN
          RAISE EXCEPTION 'Site appearance footer column fields are a closed set';
        END IF;
        IF NOT (col ? 'title') OR jsonb_typeof(col->'title') <> 'string'
           OR char_length(col->>'title') < 1 OR char_length(col->>'title') > 40 THEN
          RAISE EXCEPTION 'Site appearance footer column title must be 1..40 characters';
        END IF;
        IF NOT (col ? 'links') THEN
          RAISE EXCEPTION 'Site appearance footer column links are required';
        END IF;
        PERFORM core_site_appearance_links_valid(col->'links', 6, 'footer.columns[].links');
      END LOOP;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER site_appearance_shape BEFORE INSERT OR UPDATE ON site_theme
  FOR EACH ROW EXECUTE FUNCTION core_site_appearance_shape();
