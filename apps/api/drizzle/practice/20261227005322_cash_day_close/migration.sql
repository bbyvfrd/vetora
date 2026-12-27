CREATE TABLE "cash_day_close" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"currency" currency_code DEFAULT 'AZN' NOT NULL,
	"expected_cash_minor" minor_units NOT NULL,
	"counted_cash_minor" minor_units NOT NULL,
	"card_total_minor" minor_units NOT NULL,
	"transfer_total_minor" minor_units NOT NULL,
	"difference_minor" minor_units NOT NULL,
	"closed_by" uuid NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cash_day_close_counted_check" CHECK ("counted_cash_minor" >= 0),
	CONSTRAINT "cash_day_close_difference_check" CHECK ("difference_minor" = "counted_cash_minor" - "expected_cash_minor"),
	CONSTRAINT "cash_day_close_note_check" CHECK ("note" ~ '\S')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cash_day_close_day_idx" ON "cash_day_close" ("location_id","business_date");--> statement-breakpoint
CREATE INDEX "cash_day_close_closed_by_idx" ON "cash_day_close" ("closed_by");--> statement-breakpoint
ALTER TABLE "cash_day_close" ADD CONSTRAINT "cash_day_close_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "cash_day_close" ADD CONSTRAINT "cash_day_close_closed_by_staff_member_id_fkey" FOREIGN KEY ("closed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "cash_day_close" ADD CONSTRAINT "cash_day_close_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "cash_day_close" ADD CONSTRAINT "cash_day_close_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): the two triggers every table has, then the rules of a day
-- closed (#64; spec #59; ADR 0012).
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "cash_day_close" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "cash_day_close" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- A payment is not dated to a day its location has closed (vetora.day_closed). It holds the location's row shared, which
-- a close holds alone, so of the two at once the second reads what the first has committed.
CREATE FUNCTION "refuse_closed_day"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  is_closed boolean;
BEGIN
  EXECUTE format('select 1 from %I.location where id = $1 for share', TG_TABLE_SCHEMA) USING NEW.location_id;
  EXECUTE format(
    'select exists (select 1 from %I.cash_day_close where location_id = $1 and business_date = $2)',
    TG_TABLE_SCHEMA
  ) INTO is_closed USING NEW.location_id, NEW.business_date;
  IF is_closed THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.day_closed: the day a payment is dated to is closed at its location',
      ERRCODE = 'VT020';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_closed_day"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_closed_day" BEFORE INSERT ON "payment" FOR EACH ROW EXECUTE FUNCTION "refuse_closed_day"();
--> statement-breakpoint
-- A close carries what its day took by method, less what it gave back (vetora.wrong_day_totals), and its day has come
-- where the practice is (vetora.day_to_come).
CREATE FUNCTION "check_day_close"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  has_come boolean;
  cash numeric;
  card numeric;
  transfer numeric;
BEGIN
  EXECUTE format('select 1 from %I.location where id = $1 for no key update', TG_TABLE_SCHEMA) USING NEW.location_id;
  EXECUTE format('select $1 <= (now() at time zone time_zone)::date from %I.practice_settings', TG_TABLE_SCHEMA)
    INTO has_come USING NEW.business_date;
  IF has_come IS NOT TRUE THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.day_to_come: a day is closed once it has come', ERRCODE = 'VT022';
  END IF;
  EXECUTE format(
    'select coalesce(sum(amount_minor) filter (where method = ''cash''), 0),
            coalesce(sum(amount_minor) filter (where method = ''card''), 0),
            coalesce(sum(amount_minor) filter (where method = ''transfer''), 0)
     from %I.payment where location_id = $1 and business_date = $2 and currency = $3',
    TG_TABLE_SCHEMA
  ) INTO cash, card, transfer USING NEW.location_id, NEW.business_date, NEW.currency;
  IF (NEW.expected_cash_minor, NEW.card_total_minor, NEW.transfer_total_minor) IS DISTINCT FROM (cash, card, transfer) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.wrong_day_totals: the totals of a close are its day''s payments',
      ERRCODE = 'VT021';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_day_close"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_day_close" BEFORE INSERT ON "cash_day_close" FOR EACH ROW EXECUTE FUNCTION "check_day_close"();
