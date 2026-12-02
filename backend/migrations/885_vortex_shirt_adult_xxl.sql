-- Vortex confirmed this existing red shirt is Adult XXL, not Youth XXL.
-- Correct the same catalog row so stock, prices, product references, and
-- historical order snapshots remain intact. This creates no inventory.
DO $$
DECLARE
  target_facility BIGINT;
  original store_product%ROWTYPE;
  corrected_name TEXT;
  corrected_description TEXT;
BEGIN
  -- This is Vortex's established facility identity (also used by migration 878).
  SELECT id INTO target_facility
  FROM facility WHERE id = 1 AND name = 'Vortex Athletics';
  IF target_facility IS NULL THEN RETURN; END IF;

  SELECT * INTO original FROM store_product
  WHERE facility_id = target_facility AND sku = 'VTX-TS-001-RED-YXXL'
  FOR UPDATE;
  -- An already-corrected catalog or another installation needs no changes.
  IF NOT FOUND THEN RETURN; END IF;

  IF original.name NOT LIKE '%(Red Youth XXL)' THEN
    RAISE EXCEPTION 'Cannot correct Vortex shirt XXL: the source SKU has an unexpected product name.';
  END IF;
  IF EXISTS (SELECT 1 FROM store_product
    WHERE facility_id = target_facility AND sku = 'VTX-TS-001-RED-AXXL') THEN
    RAISE EXCEPTION 'Cannot correct Vortex shirt XXL: Adult XXL already exists. Review the two stock records before retrying; no inventory has been merged.';
  END IF;

  corrected_name := regexp_replace(original.name, 'Youth XXL\)$', 'Adult XXL)');
  corrected_description := regexp_replace(original.description, 'Youth[[:space:]]+XXL', 'Adult XXL', 'gi');
  UPDATE store_product
  SET sku = 'VTX-TS-001-RED-AXXL', name = corrected_name,
      description = corrected_description, updated_at = now()
  WHERE id = original.id;

  -- Existing installations have the Store Desk audit. Fresh installations can
  -- run this before migration 808 creates it, and have no source SKU to fix.
  IF to_regclass('store_action_audit') IS NOT NULL THEN
    INSERT INTO store_action_audit (
      facility_id, actor_user_id, actor_label, action, entity_type, entity_id, details
    ) VALUES (
      target_facility, NULL, 'System (catalog correction)', 'product_updated', 'product', original.id,
      jsonb_build_object(
        'productName', corrected_name,
        'sku', 'VTX-TS-001-RED-AXXL',
        'reason', 'Vortex confirmed XXL is an adult shirt size.',
        'migration', '885_vortex_shirt_adult_xxl.sql',
        'changes', jsonb_build_object(
          'name', jsonb_build_object('before', original.name, 'after', corrected_name),
          'sku', jsonb_build_object('before', original.sku, 'after', 'VTX-TS-001-RED-AXXL'),
          'description', jsonb_build_object('before', original.description, 'after', corrected_description)
        )
      )
    );
  END IF;
END $$;
