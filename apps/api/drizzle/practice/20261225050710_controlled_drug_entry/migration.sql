CREATE TABLE "controlled_drug_entry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"entry_no" bigint NOT NULL,
	"kind" text NOT NULL,
	"lot_id" uuid NOT NULL,
	"stock_movement_id" uuid NOT NULL,
	"quantity_delta" numeric NOT NULL,
	"balance_after" numeric NOT NULL,
	"encounter_id" uuid,
	"patient_id" uuid,
	"signed_by" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "controlled_drug_entry_number_check" CHECK ("entry_no" > 0),
	CONSTRAINT "controlled_drug_entry_balance_check" CHECK ("balance_after" >= 0),
	CONSTRAINT "controlled_drug_entry_visit_check" CHECK (("kind" in ('dispense', 'administration')) = ("encounter_id" is not null) and ("encounter_id" is null) = ("patient_id" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "controlled_drug_entry_number_idx" ON "controlled_drug_entry" ("product_id","location_id","entry_no");--> statement-breakpoint
CREATE UNIQUE INDEX "controlled_drug_entry_movement_idx" ON "controlled_drug_entry" ("stock_movement_id");--> statement-breakpoint
CREATE INDEX "controlled_drug_entry_location_idx" ON "controlled_drug_entry" ("location_id");--> statement-breakpoint
CREATE INDEX "controlled_drug_entry_lot_idx" ON "controlled_drug_entry" ("lot_id");--> statement-breakpoint
CREATE INDEX "controlled_drug_entry_encounter_idx" ON "controlled_drug_entry" ("encounter_id");--> statement-breakpoint
CREATE INDEX "controlled_drug_entry_patient_idx" ON "controlled_drug_entry" ("patient_id");--> statement-breakpoint
CREATE INDEX "controlled_drug_entry_signed_by_idx" ON "controlled_drug_entry" ("signed_by");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_stock_movement_id_stock_movement_id_fkey" FOREIGN KEY ("stock_movement_id") REFERENCES "stock_movement"("id");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_signed_by_staff_member_id_fkey" FOREIGN KEY ("signed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
-- Hand written from here (apps/api/docs/database.md, "Migrations"): the keys to the other modules' tables (RX-2), the
-- table's own triggers, the register and what it freezes (RX-4; #55; ADR 0011).
ALTER TABLE "controlled_drug_entry" ADD CONSTRAINT "controlled_drug_entry_encounter_patient_fkey" FOREIGN KEY ("encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "controlled_drug_entry" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "controlled_drug_entry" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- RX-4: an entry is final as it is written, for every role, the owner included. freeze_record() freezes the values it is
-- given and lets any other through; this has no value to forget.
CREATE FUNCTION "refuse_change"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    MESSAGE = format('vetora.frozen_record: a row of %s cannot be changed or deleted', TG_TABLE_NAME),
    ERRCODE = 'VT003';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_change"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_change" BEFORE UPDATE OR DELETE ON "controlled_drug_entry" FOR EACH ROW EXECUTE FUNCTION "refuse_change"();
--> statement-breakpoint
-- RX-4, AC-12: every movement of a controlled product enters the register in the statement that writes it, so none can be
-- left out. AFTER INSERT on stock_movement, after apply_stock_movement() by name, whose refusals come first. The product
-- is locked FOR NO KEY UPDATE, so of two movements of one product at once, from two lots, the second waits and counts
-- from the first's entry: the numbers have no gap, since one rolled back leaves none, and the balance is true. The lock
-- comes after the lot's, so whoever moves several lots locks them all before the first movement, then writes the
-- movements in the order of their products (docs/database.md, "Rule triggers"), or two of them can deadlock. A product
-- that cannot be read counts as controlled (the guard fails closed; the lot's own keys refuse it first). A dispense and
-- an administration bring their visit and patient (RX-2), and whoever wrote the movement signs (IN-1): a movement with
-- no actor is refused by signed_by.
CREATE FUNCTION "register_controlled_movement"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  moved_product uuid;
  controlled boolean;
  last_no bigint;
  last_balance numeric;
  visit uuid;
  visit_patient uuid;
BEGIN
  EXECUTE format(
    'select p.id, p.is_controlled from %1$I.lot l join %1$I.product p on p.id = l.product_id where l.id = $1',
    TG_TABLE_SCHEMA
  ) INTO moved_product, controlled USING NEW.lot_id;
  IF NOT coalesce(controlled, true) THEN
    RETURN NULL;
  END IF;
  EXECUTE format('select from %I.product where id = $1 for no key update', TG_TABLE_SCHEMA) USING moved_product;
  EXECUTE format(
    'select entry_no, balance_after from %I.controlled_drug_entry
     where product_id = $1 and location_id = $2 order by entry_no desc limit 1',
    TG_TABLE_SCHEMA
  ) INTO last_no, last_balance USING moved_product, NEW.location_id;
  IF NEW.dispense_event_id IS NOT NULL THEN
    EXECUTE format(
      'select p.encounter_id, p.patient_id from %1$I.dispense_event d
       join %1$I.prescription_line l on l.id = d.prescription_line_id
       join %1$I.prescription p on p.id = l.prescription_id where d.id = $1',
      TG_TABLE_SCHEMA
    ) INTO visit, visit_patient USING NEW.dispense_event_id;
  ELSIF NEW.administration_id IS NOT NULL THEN
    EXECUTE format(
      'select e.id, e.patient_id from %1$I.administration a join %1$I.encounter e on e.id = a.encounter_id where a.id = $1',
      TG_TABLE_SCHEMA
    ) INTO visit, visit_patient USING NEW.administration_id;
  END IF;
  EXECUTE format(
    'insert into %I.controlled_drug_entry
       (location_id, product_id, entry_no, kind, lot_id, stock_movement_id, quantity_delta, balance_after,
        encounter_id, patient_id, signed_by, occurred_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)',
    TG_TABLE_SCHEMA
  ) USING NEW.location_id, moved_product, coalesce(last_no, 0) + 1, NEW.kind, NEW.lot_id, NEW.id, NEW.quantity_delta,
    coalesce(last_balance, 0) + NEW.quantity_delta, visit, visit_patient, NEW.created_by, NEW.occurred_at;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "register_controlled_movement"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "register_controlled_movement" AFTER INSERT ON "stock_movement" FOR EACH ROW EXECUTE FUNCTION "register_controlled_movement"();
--> statement-breakpoint
-- What of a product in use never changes, in place of freeze_stock_unit() (the dispense_event migration): the unit it is
-- counted in, and whether it is controlled, since a register that starts in the middle has no true balance (RX-4). Refused
-- with vetora.frozen_record (VT003) once a lot or a prescription line names the product, which is first locked FOR UPDATE,
-- so a lot or a line being written just now is waited for and seen.
DROP TRIGGER "freeze_stock_unit" ON "product";
--> statement-breakpoint
DROP FUNCTION "freeze_stock_unit"();
--> statement-breakpoint
CREATE FUNCTION "freeze_product"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  used boolean;
BEGIN
  IF (NEW.stock_unit, NEW.is_controlled) IS NOT DISTINCT FROM (OLD.stock_unit, OLD.is_controlled) THEN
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
      MESSAGE = 'vetora.frozen_record: product is in use and its stock_unit and is_controlled cannot change',
      ERRCODE = 'VT003';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "freeze_product"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "freeze_product" BEFORE UPDATE ON "product" FOR EACH ROW EXECUTE FUNCTION "freeze_product"();
--> statement-breakpoint
-- RX-1, RX-4: a lot of a controlled product is fixed from its first receipt, which the register already names; any other
-- from its first movement that is not one (the products_and_stock migration), and once it holds something it cannot
-- become a controlled product's, whose register would not have it.
CREATE OR REPLACE FUNCTION "freeze_lot"() RETURNS trigger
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
  EXECUTE format(
    'select exists (select 1 from %1$I.stock_movement where lot_id = $1 and kind <> ''receipt'')
         or exists (select 1 from %1$I.controlled_drug_entry where lot_id = $1)
         or (exists (select 1 from %1$I.stock_movement where lot_id = $1)
             and coalesce((select is_controlled from %1$I.product where id = $2), true))',
    TG_TABLE_SCHEMA
  ) INTO moved USING OLD.id, NEW.product_id;
  IF moved THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.frozen_record: lot has moved and its product, number, expiry and stock location cannot change',
      ERRCODE = 'VT003';
  END IF;
  RETURN NEW;
END
$$;
