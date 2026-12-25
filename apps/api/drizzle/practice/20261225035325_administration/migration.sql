CREATE TABLE "administration" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"encounter_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"lot_id" uuid,
	"dose_amount" numeric,
	"quantity" numeric,
	"route" text,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"performed_by" uuid NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "administration_status_check" CHECK ("status" in ('given', 'refused', 'missed')),
	CONSTRAINT "administration_given_check" CHECK (("status" = 'given') = ("lot_id" is not null) and ("status" = 'given') = ("quantity" is not null)),
	CONSTRAINT "administration_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "administration_dose_check" CHECK ("dose_amount" > 0),
	CONSTRAINT "administration_route_check" CHECK ("route" in ('oral', 'subcutaneous', 'intramuscular', 'intravenous', 'topical', 'eye', 'ear')),
	CONSTRAINT "administration_occurred_at_check" CHECK ("occurred_at" <= now())
);
--> statement-breakpoint
ALTER TABLE "invoice_line" ADD COLUMN "administration_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD COLUMN "administration_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_line_administration_idx" ON "invoice_line" ("administration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_administration_idx" ON "stock_movement" ("administration_id");--> statement-breakpoint
CREATE INDEX "administration_encounter_idx" ON "administration" ("encounter_id");--> statement-breakpoint
CREATE INDEX "administration_product_idx" ON "administration" ("product_id");--> statement-breakpoint
CREATE INDEX "administration_lot_idx" ON "administration" ("lot_id");--> statement-breakpoint
CREATE INDEX "administration_location_idx" ON "administration" ("location_id");--> statement-breakpoint
CREATE INDEX "administration_performed_by_idx" ON "administration" ("performed_by");--> statement-breakpoint
ALTER TABLE "administration" ADD CONSTRAINT "administration_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "administration" ADD CONSTRAINT "administration_performed_by_staff_member_id_fkey" FOREIGN KEY ("performed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "administration" ADD CONSTRAINT "administration_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "administration" ADD CONSTRAINT "administration_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_administration_check" CHECK (("kind" = 'administration') = ("administration_id" is not null) and ("kind" <> 'administration' or ("product_id" is not null and "lot_id" is not null)));--> statement-breakpoint
ALTER TABLE "stock_movement" DROP CONSTRAINT "stock_movement_reference_check", ADD CONSTRAINT "stock_movement_reference_check" CHECK (("kind" = 'receipt') = ("goods_receipt_line_id" is not null) and ("kind" = 'dispense') = ("dispense_event_id" is not null) and ("kind" = 'administration') = ("administration_id" is not null));--> statement-breakpoint
-- Hand written from here; drizzle-kit models tables, not cross module keys, triggers or functions (docs/database.md,
-- "Migrations"). Between modules a reference is a plain uuid in schema.ts, its key here (src/modules/README.md).
ALTER TABLE "administration" ADD CONSTRAINT "administration_encounter_id_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id");
--> statement-breakpoint
ALTER TABLE "administration" ADD CONSTRAINT "administration_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");
--> statement-breakpoint
ALTER TABLE "administration" ADD CONSTRAINT "administration_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");
--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_administration_id_administration_id_fkey" FOREIGN KEY ("administration_id") REFERENCES "administration"("id");
--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_administration_id_administration_id_fkey" FOREIGN KEY ("administration_id") REFERENCES "administration"("id");
--> statement-breakpoint
-- The two shared triggers on every new table (docs/database.md, "Tables and the registry"), or the grants pass refuses
-- the schema.
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "administration" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "administration" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- An event table's window (AC-13; the rules migration), beside the table's CHECK that keeps occurred_at out of the future.
CREATE TRIGGER "assert_backdate_limit" BEFORE INSERT OR UPDATE ON "administration" FOR EACH ROW EXECUTE FUNCTION "assert_backdate_limit"();
--> statement-breakpoint
-- Nothing is given at a visit that was cancelled (vetora.frozen_record); a completed one takes it, a record beside the
-- note (spec #41, "Prescription behaviour").
CREATE TRIGGER "lock_parent" BEFORE INSERT ON "administration" FOR EACH ROW EXECUTE FUNCTION "lock_parent"('encounter', 'encounter_id', 'status', 'discarded');
--> statement-breakpoint
-- RX-1, IN-5: what is given comes from a lot under a dispense's conditions (the dispense_event migration), of the row's
-- own product. What was refused or missed names none.
CREATE TRIGGER "require_usable_lot" BEFORE INSERT ON "administration" FOR EACH ROW WHEN (NEW."status" = 'given') EXECUTE FUNCTION "require_usable_lot"();
--> statement-breakpoint
-- RX-3, HS-3, IN-3 (docs/database.md, "Deferred checks"), as assert_dispense(): at commit what was given has its one
-- movement, of its lot, its location and its quantity (vetora.incomplete_administration: stock_movement), and its one
-- invoice line, not removed, of the same quantity, lot and product, on the visit's own invoice
-- (vetora.incomplete_administration: invoice_line); the unique indexes keep each to one. It runs when the row is written
-- and whenever a line that names one changes, so that line can be neither edited nor removed. It reads the row by id as
-- it stands at commit: no row means there is nothing to check, while anything it lacks reads as false and refuses. What
-- was refused or missed took nothing and is charged for nothing, so it has neither.
CREATE FUNCTION "assert_administration"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  given_id uuid := (to_jsonb(NEW) ->> CASE TG_TABLE_NAME WHEN 'administration' THEN 'id' ELSE 'administration_id' END)::uuid;
  was_given boolean;
  has_movement boolean;
  has_line boolean;
BEGIN
  EXECUTE format(
    'select a.status = ''given'',
            exists (select 1 from %1$I.stock_movement m
                    where m.administration_id = a.id
                      and (a.status <> ''given'' or m.lot_id = a.lot_id and m.location_id = a.location_id
                           and m.quantity_delta = -a.quantity)),
            exists (select 1 from %1$I.invoice_line i join %1$I.invoice v on v.id = i.invoice_id
                    where i.administration_id = a.id
                      and (a.status <> ''given'' or i.removed_at is null and i.quantity = a.quantity
                           and i.lot_id = a.lot_id and i.product_id = a.product_id and v.encounter_id = a.encounter_id))
     from %1$I.administration a
     where a.id = $1',
    TG_TABLE_SCHEMA
  ) INTO was_given, has_movement, has_line USING given_id;
  IF was_given IS NULL THEN
    RETURN NULL;
  END IF;
  IF was_given <> has_movement THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_administration: stock_movement', ERRCODE = 'VT005';
  END IF;
  IF was_given <> has_line THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_administration: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_administration"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_administration" AFTER INSERT ON "administration" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_administration"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_administration" AFTER INSERT OR UPDATE ON "invoice_line" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."administration_id" IS NOT NULL) EXECUTE FUNCTION "assert_administration"();
--> statement-breakpoint
-- The draft that charges a medicine cannot be discarded (the dispense_event migration), one given in the room included:
-- the refusal names the check its line would fail.
CREATE OR REPLACE FUNCTION "refuse_discard_dispensed"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  charged text;
BEGIN
  IF NEW.status <> 'discarded' OR OLD.status = 'discarded' THEN
    RETURN NEW;
  END IF;
  EXECUTE format(
    'select kind from %I.invoice_line where invoice_id = $1 and (dispense_event_id is not null or administration_id is not null) limit 1',
    TG_TABLE_SCHEMA
  ) INTO charged USING OLD.id;
  IF charged = 'dispense' THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_dispense: invoice_line', ERRCODE = 'VT005';
  ELSIF charged = 'administration' THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_administration: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- A visit keeps what was prescribed on it (the prescriptions migration) and what was given at it, refused with
-- vetora.visit_has_administrations (VT019). An administration under way holds the visit FOR SHARE (lock_parent()), so it
-- finishes first and is then seen.
CREATE OR REPLACE FUNCTION "refuse_discard_with_medicines"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  prescribed boolean;
  given boolean;
BEGIN
  IF NEW.status <> 'discarded' OR OLD.status = 'discarded' THEN
    RETURN NEW;
  END IF;
  EXECUTE format('select exists (select 1 from %I.administration where encounter_id = $1)', TG_TABLE_SCHEMA)
    INTO given USING NEW.id;
  IF given THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.visit_has_administrations: encounter has an administration',
      ERRCODE = 'VT019';
  END IF;
  EXECUTE format(
    'select coalesce(bool_or(p.status = ''issued''), false) from (
       select status from %I.prescription where encounter_id = $1 and status <> ''cancelled'' for share
     ) p',
    TG_TABLE_SCHEMA
  ) INTO prescribed USING NEW.id;
  IF prescribed THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.visit_has_medicines: encounter has an issued prescription',
      ERRCODE = 'VT013';
  END IF;
  RETURN NEW;
END
$$;
