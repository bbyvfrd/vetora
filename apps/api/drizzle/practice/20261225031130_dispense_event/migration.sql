CREATE TABLE "dispense_event" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"prescription_line_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"quantity" numeric NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispensed_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "dispense_event_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "dispense_event_occurred_at_check" CHECK ("occurred_at" <= now())
);
--> statement-breakpoint
ALTER TABLE "invoice_line" ADD COLUMN "product_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_line" ADD COLUMN "lot_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_line" ADD COLUMN "dispense_event_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD COLUMN "dispense_event_id" uuid;--> statement-breakpoint
CREATE INDEX "invoice_line_product_idx" ON "invoice_line" ("product_id");--> statement-breakpoint
CREATE INDEX "invoice_line_lot_idx" ON "invoice_line" ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_line_dispense_event_idx" ON "invoice_line" ("dispense_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_dispense_event_idx" ON "stock_movement" ("dispense_event_id");--> statement-breakpoint
CREATE INDEX "dispense_event_line_idx" ON "dispense_event" ("prescription_line_id");--> statement-breakpoint
CREATE INDEX "dispense_event_lot_idx" ON "dispense_event" ("lot_id");--> statement-breakpoint
CREATE INDEX "dispense_event_location_idx" ON "dispense_event" ("location_id");--> statement-breakpoint
CREATE INDEX "dispense_event_dispensed_by_idx" ON "dispense_event" ("dispensed_by");--> statement-breakpoint
ALTER TABLE "dispense_event" ADD CONSTRAINT "dispense_event_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "dispense_event" ADD CONSTRAINT "dispense_event_prescription_line_id_prescription_line_id_fkey" FOREIGN KEY ("prescription_line_id") REFERENCES "prescription_line"("id");--> statement-breakpoint
ALTER TABLE "dispense_event" ADD CONSTRAINT "dispense_event_dispensed_by_staff_member_id_fkey" FOREIGN KEY ("dispensed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "dispense_event" ADD CONSTRAINT "dispense_event_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "dispense_event" ADD CONSTRAINT "dispense_event_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_dispense_check" CHECK (("kind" = 'dispense') = ("dispense_event_id" is not null) and ("kind" <> 'dispense' or ("product_id" is not null and "lot_id" is not null)));--> statement-breakpoint
ALTER TABLE "stock_movement" DROP CONSTRAINT "stock_movement_reference_check", ADD CONSTRAINT "stock_movement_reference_check" CHECK (("kind" = 'receipt') = ("goods_receipt_line_id" is not null) and ("kind" = 'dispense') = ("dispense_event_id" is not null));--> statement-breakpoint
-- Hand written from here; drizzle-kit models tables, not cross module keys, triggers or functions (docs/database.md,
-- "Migrations"). Between modules a reference is a plain uuid in schema.ts, its key here (src/modules/README.md).
ALTER TABLE "dispense_event" ADD CONSTRAINT "dispense_event_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");
--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_dispense_event_id_dispense_event_id_fkey" FOREIGN KEY ("dispense_event_id") REFERENCES "dispense_event"("id");
--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");
--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");
--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_dispense_event_id_dispense_event_id_fkey" FOREIGN KEY ("dispense_event_id") REFERENCES "dispense_event"("id");
--> statement-breakpoint
-- The two shared triggers on every new table (docs/database.md, "Tables and the registry"), or the grants pass refuses
-- the schema.
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "dispense_event" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "dispense_event" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- An event table's window (AC-13; the rules migration), beside the table's CHECK that keeps occurred_at out of the future.
CREATE TRIGGER "assert_backdate_limit" BEFORE INSERT OR UPDATE ON "dispense_event" FOR EACH ROW EXECUTE FUNCTION "assert_backdate_limit"();
--> statement-breakpoint
-- RX-2, AC-3 (spec 0002, "Data model sketch": dispense_event, "Insert trigger"), BEFORE INSERT on dispense_event: the
-- prescription is issued and the line live and supplied by the clinic (vetora.not_dispensable VT015), and what was
-- dispensed of the line, this included, stays within its quantity (vetora.more_than_prescribed VT016). The
-- prescription is read FOR SHARE, so a cancel waits or is seen, and the line is locked before its dispenses are
-- counted, so of two at once the second counts the first. Triggers fire by name: this one before
-- require_usable_lot(), so the line is always locked before the lot.
CREATE FUNCTION "check_dispense"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  dispensable boolean;
  prescribed numeric;
  dispensed numeric;
BEGIN
  EXECUTE format(
    'select p.status = ''issued'' and l.removed_at is null and l.dispense_at_clinic, l.quantity
     from %1$I.prescription_line l join %1$I.prescription p on p.id = l.prescription_id
     where l.id = $1 for no key update of l for share of p',
    TG_TABLE_SCHEMA
  ) INTO dispensable, prescribed USING NEW.prescription_line_id;
  IF NOT coalesce(dispensable, false) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.not_dispensable: prescription_line is not on an issued prescription, removed or not supplied by the clinic',
      ERRCODE = 'VT015';
  END IF;
  EXECUTE format('select coalesce(sum(quantity), 0) from %I.dispense_event where prescription_line_id = $1', TG_TABLE_SCHEMA)
    INTO dispensed USING NEW.prescription_line_id;
  IF NOT coalesce(dispensed + NEW.quantity <= prescribed, false) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.more_than_prescribed: dispense_event takes the line above its quantity',
      ERRCODE = 'VT016';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_dispense"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_dispense" BEFORE INSERT ON "dispense_event" FOR EACH ROW EXECUTE FUNCTION "check_dispense"();
--> statement-breakpoint
-- RX-1, IN-5 (spec #41, "What the database refuses"), BEFORE INSERT on a table that takes a medicine from a lot, with a
-- lot_id and a location_id: the lot is of the row's product, kept at the row's location, active, and not past its
-- expiry on today's date in the practice's time zone, else vetora.lot_not_usable (VT017); a lot expiring today is
-- still usable. The product is the row's own product_id or, when the trigger names a parent table and the column that
-- references it, the parent's. The lot is locked as apply_stock_movement() will lock it, so it cannot be put aside in
-- between, and two at once never hold a weaker lock both would have to raise.
CREATE FUNCTION "require_usable_lot"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  item jsonb := to_jsonb(NEW);
  taken uuid := (item ->> 'product_id')::uuid;
  usable boolean;
BEGIN
  IF TG_NARGS = 2 THEN
    EXECUTE format('select product_id from %I.%I where id = $1', TG_TABLE_SCHEMA, TG_ARGV[0])
      INTO taken USING (item ->> TG_ARGV[1])::uuid;
  END IF;
  EXECUTE format(
    'select l.product_id = $2 and s.location_id = $3 and l.status = ''active''
       and l.expiry_on >= (now() at time zone (select time_zone from %1$I.practice_settings))::date
     from %1$I.lot l join %1$I.stock_location s on s.id = l.stock_location_id
     where l.id = $1 for no key update of l',
    TG_TABLE_SCHEMA
  ) INTO usable USING NEW.lot_id, taken, NEW.location_id;
  IF NOT coalesce(usable, false) THEN
    RAISE EXCEPTION USING
      MESSAGE = format('vetora.lot_not_usable: %s names a lot that is expired, put aside, elsewhere or of another product', TG_TABLE_NAME),
      ERRCODE = 'VT017';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "require_usable_lot"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "require_usable_lot" BEFORE INSERT ON "dispense_event" FOR EACH ROW EXECUTE FUNCTION "require_usable_lot"('prescription_line', 'prescription_line_id');
--> statement-breakpoint
-- RX-3, IN-3, AC-3 (docs/database.md, "Deferred checks"): at commit a dispense has its one movement, of its lot, its
-- location and its quantity (vetora.incomplete_dispense: stock_movement), and its one invoice line, not removed, of the
-- same quantity, lot and product, on the visit's own invoice (vetora.incomplete_dispense: invoice_line); the unique
-- indexes keep each to one. It runs when the event is written and whenever a line that names one changes, so a
-- dispense's line can be neither edited nor removed. It reads the event by id as it stands at commit: no row means
-- there is nothing to check, while anything it lacks reads as false and refuses.
CREATE FUNCTION "assert_dispense"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  event_id uuid := (to_jsonb(NEW) ->> CASE TG_TABLE_NAME WHEN 'dispense_event' THEN 'id' ELSE 'dispense_event_id' END)::uuid;
  has_movement boolean;
  has_line boolean;
BEGIN
  EXECUTE format(
    'select exists (select 1 from %1$I.stock_movement m
                    where m.dispense_event_id = d.id and m.lot_id = d.lot_id and m.location_id = d.location_id
                      and m.quantity_delta = -d.quantity),
            exists (select 1 from %1$I.invoice_line i join %1$I.invoice v on v.id = i.invoice_id
                    where i.dispense_event_id = d.id and i.removed_at is null and i.quantity = d.quantity
                      and i.lot_id = d.lot_id and i.product_id = l.product_id and v.encounter_id = p.encounter_id)
     from %1$I.dispense_event d
     join %1$I.prescription_line l on l.id = d.prescription_line_id
     join %1$I.prescription p on p.id = l.prescription_id
     where d.id = $1',
    TG_TABLE_SCHEMA
  ) INTO has_movement, has_line USING event_id;
  IF has_movement IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT has_movement THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_dispense: stock_movement', ERRCODE = 'VT005';
  END IF;
  IF NOT has_line THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_dispense: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_dispense"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_dispense" AFTER INSERT ON "dispense_event" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_dispense"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_dispense" AFTER INSERT OR UPDATE ON "invoice_line" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."dispense_event_id" IS NOT NULL) EXECUTE FUNCTION "assert_dispense"();
--> statement-breakpoint
-- The same line cannot go with its invoice either: BEFORE UPDATE on invoice, on the move to discarded, refused with
-- vetora.incomplete_dispense (VT005) once a line of it charges a dispense. A line is written with its invoice locked
-- FOR SHARE (lock_parent()), so one under way finishes first and is then seen.
CREATE FUNCTION "refuse_discard_dispensed"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  charged boolean;
BEGIN
  IF NEW.status <> 'discarded' OR OLD.status = 'discarded' THEN
    RETURN NEW;
  END IF;
  EXECUTE format(
    'select exists (select 1 from %I.invoice_line where invoice_id = $1 and dispense_event_id is not null)',
    TG_TABLE_SCHEMA
  ) INTO charged USING OLD.id;
  IF charged THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_dispense: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_discard_dispensed"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_discard_dispensed" BEFORE UPDATE ON "invoice" FOR EACH ROW EXECUTE FUNCTION "refuse_discard_dispensed"();
--> statement-breakpoint
-- Cancelling withdraws a prescription nothing was taken from (spec #41, "What the database refuses"), BEFORE UPDATE on
-- prescription, on the move to cancelled: refused with vetora.prescription_dispensed (VT018) once any of its lines was
-- dispensed. The update holds the prescription's row and check_dispense() reads it FOR SHARE, so a dispense under way
-- finishes first and is then seen.
CREATE FUNCTION "refuse_cancel_dispensed"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  dispensed boolean;
BEGIN
  IF NEW.status <> 'cancelled' OR OLD.status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  EXECUTE format(
    'select exists (select 1 from %1$I.dispense_event d join %1$I.prescription_line l on l.id = d.prescription_line_id
                    where l.prescription_id = $1)',
    TG_TABLE_SCHEMA
  ) INTO dispensed USING NEW.id;
  IF dispensed THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.prescription_dispensed: prescription has been dispensed from and cannot be cancelled',
      ERRCODE = 'VT018';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_cancel_dispensed"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_cancel_dispensed" BEFORE UPDATE ON "prescription" FOR EACH ROW EXECUTE FUNCTION "refuse_cancel_dispensed"();
--> statement-breakpoint
-- A product is counted in one unit from the day it is used: its lots' balances and its prescriptions' quantities are
-- plain numbers in it, so another unit would make 14 tablets 14 ml. BEFORE UPDATE on product, refused with
-- vetora.frozen_record (VT003) once a lot or a prescription line names it. The product is first locked FOR UPDATE, which
-- a foreign key's own lock on it (FOR KEY SHARE) holds back: a lot or a line being written just now is waited for and seen.
CREATE FUNCTION "freeze_stock_unit"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  used boolean;
BEGIN
  IF NEW.stock_unit IS NOT DISTINCT FROM OLD.stock_unit THEN
    RETURN NEW;
  END IF;
  EXECUTE format('select from %I.product where id = $1 for update', TG_TABLE_SCHEMA) USING OLD.id;
  EXECUTE format(
    'select exists (select 1 from %1$I.lot where product_id = $1)
         or exists (select 1 from %1$I.prescription_line where product_id = $1)',
    TG_TABLE_SCHEMA
  ) INTO used USING OLD.id;
  IF used THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.frozen_record: product is in use and its stock_unit cannot change',
      ERRCODE = 'VT003';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "freeze_stock_unit"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "freeze_stock_unit" BEFORE UPDATE ON "product" FOR EACH ROW EXECUTE FUNCTION "freeze_stock_unit"();
