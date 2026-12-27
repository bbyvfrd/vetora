CREATE TABLE "stock_count" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"stock_location_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "stock_count_status_check" CHECK ("status" in ('open', 'closed')),
	CONSTRAINT "stock_count_closed_check" CHECK (("status" = 'closed') = ("closed_by" is not null) and ("closed_by" is null) = ("closed_at" is null)),
	CONSTRAINT "stock_count_reason_check" CHECK ("reason" ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "stock_count_line" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"stock_count_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"expected" numeric,
	"counted" numeric,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "stock_count_line_counted_check" CHECK ("counted" >= 0),
	CONSTRAINT "stock_count_line_expected_check" CHECK (("expected" is null) = ("counted" is null))
);
--> statement-breakpoint
CREATE TABLE "stock_transfer" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"from_lot_id" uuid NOT NULL,
	"to_lot_id" uuid NOT NULL,
	"quantity" numeric NOT NULL,
	"moved_by" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "stock_transfer_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "stock_transfer_occurred_at_check" CHECK ("occurred_at" <= now())
);
--> statement-breakpoint
ALTER TABLE "stock_movement" ADD COLUMN "stock_transfer_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD COLUMN "stock_count_line_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_open_idx" ON "stock_count" ("stock_location_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "stock_count_location_idx" ON "stock_count" ("location_id");--> statement-breakpoint
CREATE INDEX "stock_count_stock_location_idx" ON "stock_count" ("stock_location_id");--> statement-breakpoint
CREATE INDEX "stock_count_opened_by_idx" ON "stock_count" ("opened_by");--> statement-breakpoint
CREATE INDEX "stock_count_closed_by_idx" ON "stock_count" ("closed_by");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_line_lot_idx" ON "stock_count_line" ("stock_count_id","lot_id");--> statement-breakpoint
CREATE INDEX "stock_count_line_lot_fk_idx" ON "stock_count_line" ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_transfer_idx" ON "stock_movement" ("stock_transfer_id",("quantity_delta" > 0));--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_count_line_idx" ON "stock_movement" ("stock_count_line_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_location_idx" ON "stock_transfer" ("location_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_from_lot_idx" ON "stock_transfer" ("from_lot_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_to_lot_idx" ON "stock_transfer" ("to_lot_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_moved_by_idx" ON "stock_transfer" ("moved_by");--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_stock_location_id_stock_location_id_fkey" FOREIGN KEY ("stock_location_id") REFERENCES "stock_location"("id");--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_opened_by_staff_member_id_fkey" FOREIGN KEY ("opened_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_closed_by_staff_member_id_fkey" FOREIGN KEY ("closed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_stock_count_id_stock_count_id_fkey" FOREIGN KEY ("stock_count_id") REFERENCES "stock_count"("id");--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_lot_id_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id");--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_stock_transfer_id_stock_transfer_id_fkey" FOREIGN KEY ("stock_transfer_id") REFERENCES "stock_transfer"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_stock_count_line_id_stock_count_line_id_fkey" FOREIGN KEY ("stock_count_line_id") REFERENCES "stock_count_line"("id");--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_from_lot_id_lot_id_fkey" FOREIGN KEY ("from_lot_id") REFERENCES "lot"("id");--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_to_lot_id_lot_id_fkey" FOREIGN KEY ("to_lot_id") REFERENCES "lot"("id");--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_moved_by_staff_member_id_fkey" FOREIGN KEY ("moved_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_reason_check" CHECK ("kind" not in ('count', 'write_off') or coalesce("reason", '') ~ '\S');--> statement-breakpoint
ALTER TABLE "stock_movement" DROP CONSTRAINT "stock_movement_reference_check", ADD CONSTRAINT "stock_movement_reference_check" CHECK (("kind" = 'receipt') = ("goods_receipt_line_id" is not null) and ("kind" = 'dispense') = ("dispense_event_id" is not null) and ("kind" = 'administration') = ("administration_id" is not null) and ("kind" = 'transfer') = ("stock_transfer_id" is not null) and ("kind" = 'count') = ("stock_count_line_id" is not null));--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): the two triggers every table has, then the rules of moving
-- and counting stock (#71, #72; spec #68; ADR 0013).
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "stock_transfer" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "stock_transfer" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "stock_count" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "stock_count" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "stock_count_line" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "stock_count_line" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- A transfer moves one series between two places, neither lot of it set aside, from the location it names
-- (vetora.wrong_transfer_lot).
CREATE FUNCTION "check_stock_transfer"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  same_series boolean;
BEGIN
  EXECUTE format(
    'select (f.product_id, f.lot_number, f.expiry_on) = (t.product_id, t.lot_number, t.expiry_on)
        and f.stock_location_id <> t.stock_location_id
        and f.status = ''active'' and t.status = ''active'' and s.location_id = $3
     from %1$I.lot f join %1$I.stock_location s on s.id = f.stock_location_id, %1$I.lot t
     where f.id = $1 and t.id = $2',
    TG_TABLE_SCHEMA
  ) INTO same_series USING NEW.from_lot_id, NEW.to_lot_id, NEW.location_id;
  IF same_series IS NOT TRUE THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.wrong_transfer_lot: a transfer moves one series between two places, and none that is set aside',
      ERRCODE = 'VT023';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_stock_transfer"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_stock_transfer" BEFORE INSERT ON "stock_transfer" FOR EACH ROW EXECUTE FUNCTION "check_stock_transfer"();
--> statement-breakpoint
-- A transfer commits with its two movements, what left the one lot and came into the other. A unique index allows one of
-- each, so nothing can be added to it after.
CREATE FUNCTION "assert_transfer"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  movements integer;
BEGIN
  EXECUTE format(
    'select count(*) from %I.stock_movement
     where stock_transfer_id = $1
       and (lot_id = $2 and quantity_delta = -$4 or lot_id = $3 and quantity_delta = $4)',
    TG_TABLE_SCHEMA
  ) INTO movements USING NEW.id, NEW.from_lot_id, NEW.to_lot_id, NEW.quantity;
  IF movements <> 2 THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_transfer: stock_movement', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_transfer"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_transfer" AFTER INSERT ON "stock_transfer" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_transfer"();
--> statement-breakpoint
CREATE TRIGGER "freeze_record" BEFORE UPDATE OR DELETE ON "stock_count" FOR EACH ROW EXECUTE FUNCTION "freeze_record"('status', 'closed', '');
--> statement-breakpoint
CREATE TRIGGER "lock_parent" BEFORE INSERT OR UPDATE OR DELETE ON "stock_count_line" FOR EACH ROW EXECUTE FUNCTION "lock_parent"('stock_count', 'stock_count_id', 'status', 'closed');
--> statement-breakpoint
-- A count is of one place, at the location it names (vetora.stock_location_mismatch), for as long as it lives.
CREATE FUNCTION "check_stock_count"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  place_location uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.location_id, NEW.stock_location_id) IS DISTINCT FROM (OLD.location_id, OLD.stock_location_id) THEN
      RAISE EXCEPTION USING
        MESSAGE = 'vetora.frozen_record: the place a stock_count is of cannot change',
        ERRCODE = 'VT003';
    END IF;
    RETURN NEW;
  END IF;
  EXECUTE format('select location_id from %I.stock_location where id = $1', TG_TABLE_SCHEMA)
    INTO place_location USING NEW.stock_location_id;
  IF place_location IS DISTINCT FROM NEW.location_id THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.stock_location_mismatch: stock_count.location_id is not the location of its place',
      ERRCODE = 'VT011';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_stock_count"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_stock_count" BEFORE INSERT OR UPDATE ON "stock_count" FOR EACH ROW EXECUTE FUNCTION "check_stock_count"();
--> statement-breakpoint
-- A line is of a lot in the place counted, and expects what the lot holds as the number is saved, whatever the statement
-- says: the lot is locked, so nothing leaves it between the reading and the commit.
CREATE FUNCTION "read_expected"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  on_hand numeric;
  in_place boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.stock_count_id, NEW.lot_id) IS DISTINCT FROM (OLD.stock_count_id, OLD.lot_id) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.frozen_record: the lot a stock_count_line is of cannot change',
      ERRCODE = 'VT003';
  END IF;
  EXECUTE format(
    'select l.quantity_on_hand, l.stock_location_id = (select stock_location_id from %1$I.stock_count where id = $2)
     from %1$I.lot l where l.id = $1 for no key update of l',
    TG_TABLE_SCHEMA
  ) INTO on_hand, in_place USING NEW.lot_id, NEW.stock_count_id;
  IF in_place IS NOT TRUE THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.stock_location_mismatch: the lot of a stock_count_line is not in the place counted',
      ERRCODE = 'VT011';
  END IF;
  NEW.expected := NULL;
  IF NEW.counted IS NOT NULL THEN
    NEW.expected := on_hand;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "read_expected"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "read_expected" BEFORE INSERT OR UPDATE ON "stock_count_line" FOR EACH ROW EXECUTE FUNCTION "read_expected"();
--> statement-breakpoint
-- A closed count commits with a movement of the difference for each line that differs, and with none for any other; an
-- open one has none. Called for a count that changes and for a movement that names a line.
CREATE FUNCTION "assert_stock_count"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  counted_id uuid;
  is_wrong boolean;
BEGIN
  IF TG_TABLE_NAME = 'stock_count' THEN
    counted_id := NEW.id;
  ELSE
    EXECUTE format('select stock_count_id from %I.stock_count_line where id = $1', TG_TABLE_SCHEMA)
      INTO counted_id USING NEW.stock_count_line_id;
  END IF;
  EXECUTE format(
    'select exists (
       select 1 from %1$I.stock_count c join %1$I.stock_count_line l on l.stock_count_id = c.id
       left join %1$I.stock_movement m on m.stock_count_line_id = l.id
       where c.id = $1
         and ((m.id is not null) <> (c.status = ''closed'' and l.counted is distinct from l.expected)
              or m.lot_id <> l.lot_id or m.quantity_delta <> l.counted - l.expected))',
    TG_TABLE_SCHEMA
  ) INTO is_wrong USING counted_id;
  IF is_wrong THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_stock_count: stock_movement', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_stock_count"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_stock_count" AFTER INSERT OR UPDATE ON "stock_count" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_stock_count"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_stock_count" AFTER INSERT ON "stock_movement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.stock_count_line_id IS NOT NULL) EXECUTE FUNCTION "assert_stock_count"();
