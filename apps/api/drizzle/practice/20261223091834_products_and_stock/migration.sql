CREATE TABLE "goods_receipt" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"supplier" text,
	"document_number" text,
	"received_at" timestamp with time zone NOT NULL,
	"received_by" uuid NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goods_receipt_line" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"goods_receipt_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"quantity" numeric NOT NULL,
	"cost_total_minor" minor_units,
	"currency" currency_code DEFAULT 'AZN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "goods_receipt_line_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "goods_receipt_line_cost_check" CHECK ("cost_total_minor" is null or "cost_total_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lot" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"product_id" uuid NOT NULL,
	"lot_number" text NOT NULL,
	"expiry_on" date NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"supplier" text,
	"stock_location_id" uuid NOT NULL,
	"quantity_on_hand" numeric DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "lot_number_check" CHECK ("lot_number" ~ '\S'),
	CONSTRAINT "lot_quantity_on_hand_check" CHECK ("quantity_on_hand" >= 0),
	CONSTRAINT "lot_status_check" CHECK ("status" in ('active', 'quarantined'))
);
--> statement-breakpoint
CREATE TABLE "product" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"kind" text NOT NULL,
	"name_az" text,
	"name_ru" text,
	"name_en" text,
	"sku" text,
	"stock_unit" text NOT NULL,
	"pack_size" numeric,
	"strength" text,
	"concentration" numeric,
	"concentration_unit" text,
	"is_controlled" boolean NOT NULL,
	"requires_prescription" boolean NOT NULL,
	"min_stock" numeric,
	"current_price_minor" minor_units NOT NULL,
	"currency" currency_code DEFAULT 'AZN' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "product_name_check" CHECK (coalesce("name_az", "name_ru", "name_en") is not null),
	CONSTRAINT "product_kind_check" CHECK ("kind" in ('drug', 'consumable', 'retail')),
	CONSTRAINT "product_stock_unit_check" CHECK ("stock_unit" in ('ml', 'tablet', 'piece', 'gram', 'ampoule')),
	CONSTRAINT "product_pack_size_check" CHECK ("pack_size" is null or "pack_size" > 0),
	CONSTRAINT "product_concentration_check" CHECK ("concentration" is null or "concentration" > 0),
	CONSTRAINT "product_concentration_unit_check" CHECK (("concentration" is null) = ("concentration_unit" is null) and ("concentration_unit" is null or "concentration_unit" in ('mcg', 'mg', 'g', 'iu'))),
	CONSTRAINT "product_controlled_check" CHECK ("requires_prescription" or not "is_controlled"),
	CONSTRAINT "product_min_stock_check" CHECK ("min_stock" is null or "min_stock" >= 0),
	CONSTRAINT "product_price_check" CHECK ("current_price_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "product_species_dose" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"product_id" uuid NOT NULL,
	"species_id" uuid NOT NULL,
	"route" text,
	"default_dose_per_kg" numeric NOT NULL,
	"max_dose_per_kg" numeric,
	"dose_unit" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "product_species_dose_key" UNIQUE NULLS NOT DISTINCT("product_id","species_id","route"),
	CONSTRAINT "product_species_dose_route_check" CHECK ("route" is null or "route" in ('oral', 'subcutaneous', 'intramuscular', 'intravenous', 'topical', 'eye', 'ear')),
	CONSTRAINT "product_species_dose_default_check" CHECK ("default_dose_per_kg" > 0),
	CONSTRAINT "product_species_dose_max_check" CHECK ("max_dose_per_kg" is null or "max_dose_per_kg" >= "default_dose_per_kg"),
	CONSTRAINT "product_species_dose_unit_check" CHECK ("dose_unit" in ('mcg', 'mg', 'g', 'iu'))
);
--> statement-breakpoint
CREATE TABLE "stock_location" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "stock_location_kind_check" CHECK ("kind" in ('cabinet', 'fridge', 'counter', 'store', 'bag'))
);
--> statement-breakpoint
CREATE TABLE "stock_movement" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"quantity_delta" numeric NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"goods_receipt_line_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "stock_movement_quantity_check" CHECK ("quantity_delta" <> 0),
	CONSTRAINT "stock_movement_kind_check" CHECK ("kind" in ('receipt', 'dispense', 'sale', 'administration', 'adjustment', 'count', 'return', 'write_off', 'transfer')),
	CONSTRAINT "stock_movement_reference_check" CHECK (("kind" = 'receipt') = ("goods_receipt_line_id" is not null)),
	CONSTRAINT "stock_movement_occurred_at_check" CHECK ("occurred_at" <= now())
);
--> statement-breakpoint
CREATE UNIQUE INDEX "goods_receipt_document_idx" ON "goods_receipt" (lower("supplier"),lower("document_number"));--> statement-breakpoint
CREATE INDEX "goods_receipt_location_idx" ON "goods_receipt" ("location_id");--> statement-breakpoint
CREATE INDEX "goods_receipt_received_by_idx" ON "goods_receipt" ("received_by");--> statement-breakpoint
CREATE INDEX "goods_receipt_line_receipt_idx" ON "goods_receipt_line" ("goods_receipt_id");--> statement-breakpoint
CREATE INDEX "goods_receipt_line_product_idx" ON "goods_receipt_line" ("product_id");--> statement-breakpoint
CREATE INDEX "goods_receipt_line_lot_idx" ON "goods_receipt_line" ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lot_series_idx" ON "lot" ("product_id","lot_number","stock_location_id");--> statement-breakpoint
CREATE INDEX "lot_stock_location_idx" ON "lot" ("stock_location_id");--> statement-breakpoint
CREATE INDEX "product_species_dose_species_idx" ON "product_species_dose" ("species_id");--> statement-breakpoint
CREATE INDEX "stock_location_location_idx" ON "stock_location" ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_goods_receipt_line_idx" ON "stock_movement" ("goods_receipt_line_id");--> statement-breakpoint
CREATE INDEX "stock_movement_lot_idx" ON "stock_movement" ("lot_id");--> statement-breakpoint
CREATE INDEX "stock_movement_location_idx" ON "stock_movement" ("location_id");--> statement-breakpoint
ALTER TABLE "goods_receipt" ADD CONSTRAINT "goods_receipt_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt" ADD CONSTRAINT "goods_receipt_received_by_staff_member_id_fkey" FOREIGN KEY ("received_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt" ADD CONSTRAINT "goods_receipt_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt" ADD CONSTRAINT "goods_receipt_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT "goods_receipt_line_goods_receipt_id_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipt"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT "goods_receipt_line_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT "goods_receipt_line_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT "goods_receipt_line_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT "goods_receipt_line_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_stock_location_id_stock_location_id_fkey" FOREIGN KEY ("stock_location_id") REFERENCES "stock_location"("id");--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "product_species_dose" ADD CONSTRAINT "product_species_dose_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "product_species_dose" ADD CONSTRAINT "product_species_dose_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "product_species_dose" ADD CONSTRAINT "product_species_dose_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_location" ADD CONSTRAINT "stock_location_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "stock_location" ADD CONSTRAINT "stock_location_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_location" ADD CONSTRAINT "stock_location_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_goods_receipt_line_id_goods_receipt_line_id_fkey" FOREIGN KEY ("goods_receipt_line_id") REFERENCES "goods_receipt_line"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");
--> statement-breakpoint
-- Hand written from here; drizzle-kit models tables, not cross module keys, triggers or functions (docs/database.md,
-- "Migrations"). The Patient module's species is a plain uuid in the Inventory module's schema.ts, its key here
-- (src/modules/README.md).
ALTER TABLE "product_species_dose" ADD CONSTRAINT "product_species_dose_species_id_species_id_fkey" FOREIGN KEY ("species_id") REFERENCES "species"("id");
--> statement-breakpoint
-- The two shared triggers on every new table (docs/database.md, "Tables and the registry"), or the grants pass refuses
-- the schema.
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "product" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "product" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "product_species_dose" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "product_species_dose" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "stock_location" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "stock_location" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "lot" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "lot" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "goods_receipt" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "goods_receipt" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "goods_receipt_line" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "goods_receipt_line" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "stock_movement" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "stock_movement" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- RX-3, IN-5 (spec 0002, "Interface surface": apply_stock_movement()): the one writer of lot.quantity_on_hand, whose
-- column the practice role may neither insert nor update (table-classes.ts). AFTER INSERT, so a movement an
-- ON CONFLICT DO NOTHING skipped moves nothing. The lot is locked before it is read, so of two movements at once the
-- second waits for the first to commit and counts from what it left: two dispenses cannot oversell one lot. The lock is
-- FOR NO KEY UPDATE and not FOR UPDATE: both hold the lot FOR KEY SHARE already, from the movement's foreign key, and
-- would deadlock on the stronger one. A movement at a location other than its lot's stock location's raises
-- vetora.stock_location_mismatch (VT011), a lot that is not there too (the guard fails closed; its foreign key already
-- refuses it), and a balance below zero vetora.stock_below_zero (VT010).
CREATE FUNCTION "apply_stock_movement"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  on_hand numeric;
  lot_location uuid;
BEGIN
  EXECUTE format(
    'select l.quantity_on_hand, s.location_id from %1$I.lot l join %1$I.stock_location s on s.id = l.stock_location_id
     where l.id = $1 for no key update of l',
    TG_TABLE_SCHEMA
  ) INTO on_hand, lot_location USING NEW.lot_id;
  IF lot_location IS DISTINCT FROM NEW.location_id THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.stock_location_mismatch: stock_movement.location_id is not the location of its lot',
      ERRCODE = 'VT011';
  END IF;
  IF on_hand + NEW.quantity_delta < 0 THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.stock_below_zero: the lot holds less than the movement takes',
      ERRCODE = 'VT010';
  END IF;
  EXECUTE format('update %I.lot set quantity_on_hand = $1 where id = $2', TG_TABLE_SCHEMA)
    USING on_hand + NEW.quantity_delta, NEW.lot_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "apply_stock_movement"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "apply_stock_movement" AFTER INSERT ON "stock_movement" FOR EACH ROW EXECUTE FUNCTION "apply_stock_movement"();
--> statement-breakpoint
-- An event table's window (AC-13; the rules migration), beside the table's CHECK that keeps occurred_at out of the future.
CREATE TRIGGER "assert_backdate_limit" BEFORE INSERT OR UPDATE ON "stock_movement" FOR EACH ROW EXECUTE FUNCTION "assert_backdate_limit"();
--> statement-breakpoint
-- RX-1 (spec 0002, lot: "Once any movement other than a receipt references the lot, product_id, lot_number, expiry_on,
-- and stock_location_id are frozen"), BEFORE UPDATE: what a medicine was dispensed from never reads differently
-- afterwards, while a typing mistake at receiving can be put right until then. Raises vetora.frozen_record (VT003), for
-- every role. The update holds the lot's row lock and apply_stock_movement() takes the same one, so a movement written
-- at the same moment is either seen here or waits for this change.
CREATE FUNCTION "freeze_lot"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  moved boolean;
BEGIN
  IF (NEW.product_id, NEW.lot_number, NEW.expiry_on, NEW.stock_location_id)
    IS NOT DISTINCT FROM (OLD.product_id, OLD.lot_number, OLD.expiry_on, OLD.stock_location_id) THEN
    RETURN NEW;
  END IF;
  EXECUTE format('select exists (select 1 from %I.stock_movement where lot_id = $1 and kind <> ''receipt'')', TG_TABLE_SCHEMA)
    INTO moved USING OLD.id;
  IF moved THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.frozen_record: lot has moved and its product, number, expiry and stock location cannot change',
      ERRCODE = 'VT003';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "freeze_lot"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "freeze_lot" BEFORE UPDATE ON "lot" FOR EACH ROW EXECUTE FUNCTION "freeze_lot"();
--> statement-breakpoint
-- IN-3: a delivery counted once and wholly (spec 0002, goods_receipt_line: "Deferred check: one receipt movement references
-- it"; docs/database.md, "Deferred checks"): at commit a receipt line has its one movement (the unique index keeps it to
-- one; the CHECK to kind receipt), of its lot, its quantity and its receipt's location
-- (vetora.incomplete_goods_receipt: stock_movement), and names its lot's product
-- (vetora.incomplete_goods_receipt: lot). It reads the line by id as it stands at commit: no row
-- means the line is gone and there is nothing to check, while anything the line lacks reads as false and refuses.
CREATE FUNCTION "assert_goods_receipt"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  has_movement boolean;
  has_lot boolean;
BEGIN
  EXECUTE format(
    'select exists (select 1 from %1$I.stock_movement m
                    where m.goods_receipt_line_id = l.id and m.lot_id = l.lot_id and m.quantity_delta = l.quantity
                      and m.location_id = r.location_id),
            exists (select 1 from %1$I.lot where lot.id = l.lot_id and lot.product_id = l.product_id)
     from %1$I.goods_receipt_line l left join %1$I.goods_receipt r on r.id = l.goods_receipt_id where l.id = $1',
    TG_TABLE_SCHEMA
  ) INTO has_movement, has_lot USING NEW.id;
  IF has_movement IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT has_movement THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_goods_receipt: stock_movement', ERRCODE = 'VT005';
  END IF;
  IF NOT has_lot THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_goods_receipt: lot', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_goods_receipt"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_goods_receipt" AFTER INSERT OR UPDATE ON "goods_receipt_line" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_goods_receipt"();
--> statement-breakpoint
-- IN-5: a Store at every location of a practice that exists, named in its default language as provision-practice names
-- a new one's (src/platform/db/provisioning.ts), so stock has a place from the first delivery. On a new practice there
-- is no location yet and this writes nothing. Audited as this migration (docs/database.md, "Actor and audit").
select set_config('app.migration', '20261223091834_products_and_stock', true);
--> statement-breakpoint
INSERT INTO "stock_location" ("location_id", "name", "kind")
SELECT l."id", CASE s."default_language" WHEN 'az' THEN 'Anbar' WHEN 'ru' THEN 'Склад' ELSE 'Store' END, 'store'
FROM "location" l CROSS JOIN "practice_settings" s;
