CREATE TABLE "import_batch" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"kind" text NOT NULL,
	"file_name" text NOT NULL,
	"clients" integer NOT NULL,
	"patients" integer DEFAULT 0 NOT NULL,
	"breeds" integer DEFAULT 0 NOT NULL,
	"debt_minor" minor_units DEFAULT 0 NOT NULL,
	"preview_key" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_by" uuid NOT NULL,
	"reverted_at" timestamp with time zone,
	"reverted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "import_batch_kind_check" CHECK ("kind" in ('clients_pets', 'debts')),
	CONSTRAINT "import_batch_counts_check" CHECK ("clients" >= 0 and "patients" >= 0 and "breeds" >= 0 and "debt_minor" >= 0),
	CONSTRAINT "import_batch_reverted_check" CHECK (("reverted_at" is null) = ("reverted_by" is null))
);
--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD COLUMN "opening_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "client" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "client_contact" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "breed" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "ownership" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "patient" ADD COLUMN "import_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_allocation" ALTER COLUMN "invoice_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_payment_opening_key" UNIQUE("id","payment_id","opening_entry_id");--> statement-breakpoint
CREATE INDEX "ledger_entry_import_batch_idx" ON "ledger_entry" ("import_batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entry_opening_balance_idx" ON "ledger_entry" ("client_id") WHERE "kind" = 'opening_balance';--> statement-breakpoint
CREATE INDEX "payment_allocation_import_batch_idx" ON "payment_allocation" ("import_batch_id");--> statement-breakpoint
CREATE INDEX "payment_allocation_opening_entry_idx" ON "payment_allocation" ("opening_entry_id");--> statement-breakpoint
CREATE INDEX "client_import_batch_idx" ON "client" ("import_batch_id");--> statement-breakpoint
CREATE INDEX "client_contact_import_batch_idx" ON "client_contact" ("import_batch_id");--> statement-breakpoint
CREATE INDEX "breed_import_batch_idx" ON "breed" ("import_batch_id");--> statement-breakpoint
CREATE INDEX "ownership_import_batch_idx" ON "ownership" ("import_batch_id");--> statement-breakpoint
CREATE INDEX "patient_import_batch_idx" ON "patient" ("import_batch_id");--> statement-breakpoint
CREATE INDEX "import_batch_applied_by_idx" ON "import_batch" ("applied_by");--> statement-breakpoint
CREATE INDEX "import_batch_reverted_by_idx" ON "import_batch" ("reverted_by");--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_opening_entry_id_ledger_entry_id_fkey" FOREIGN KEY ("opening_entry_id") REFERENCES "ledger_entry"("id");--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_reverses_opening_fkey" FOREIGN KEY ("reverses_allocation_id","payment_id","opening_entry_id") REFERENCES "payment_allocation"("id","payment_id","opening_entry_id");--> statement-breakpoint
ALTER TABLE "client" ADD CONSTRAINT "client_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "client_contact" ADD CONSTRAINT "client_contact_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "breed" ADD CONSTRAINT "breed_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "ownership" ADD CONSTRAINT "ownership_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "patient" ADD CONSTRAINT "patient_import_batch_id_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batch"("id");--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_applied_by_staff_member_id_fkey" FOREIGN KEY ("applied_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_reverted_by_staff_member_id_fkey" FOREIGN KEY ("reverted_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_opening_balance_check" CHECK (("kind" = 'opening_balance') = ("import_batch_id" is not null) and ("kind" <> 'opening_balance' or ("client_id" is not null and "invoice_id" is null and "amount_minor" > 0)));--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_of_check" CHECK (num_nonnulls("invoice_id", "opening_entry_id") = 1);
--> statement-breakpoint
-- ADR 0021 (feature 16, #109 to #111), by hand from here on: drizzle-kit models tables, not triggers or functions.
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "import_batch" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "import_batch" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- Nothing is brought in once the clinic is live (ADR 0021): go_live_at closes the import.
CREATE FUNCTION "refuse_closed_import"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  closed boolean;
BEGIN
  EXECUTE format('select go_live_at is not null from %I.practice_settings for share', TG_TABLE_SCHEMA) INTO closed;
  -- A practice with no settings brings nothing in either.
  IF closed IS DISTINCT FROM false THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.import_closed: import_batch', ERRCODE = 'VT027';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_closed_import"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_closed_import" BEFORE INSERT ON "import_batch" FOR EACH ROW EXECUTE FUNCTION "refuse_closed_import"();
--> statement-breakpoint
-- As before (#76), and for a client's opening debt: of the payment's client and currency, and settled between nothing
-- and the whole of it.
CREATE OR REPLACE FUNCTION "assert_allocation"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  alloc_payment uuid;
  alloc_invoice uuid;
  alloc_opening uuid;
  alloc_settling uuid;
  opening_total numeric;
  opening_client uuid;
  opening_currency text;
  inv_status text;
  inv_client uuid;
  inv_currency text;
  pay_amount numeric;
  pay_client uuid;
  pay_currency text;
  invoice_total numeric;
  owed_allocated numeric;
  payment_allocated numeric;
  settled numeric;
  released numeric;
  corrects boolean;
BEGIN
  EXECUTE format(
    'select payment_id, invoice_id, opening_entry_id, coalesce(reverses_allocation_id, id)
       from %I.payment_allocation where id = $1',
    TG_TABLE_SCHEMA
  ) INTO alloc_payment, alloc_invoice, alloc_opening, alloc_settling USING NEW.id;
  IF alloc_payment IS NULL THEN
    RETURN NULL;
  END IF;
  EXECUTE format(
    'select status, client_id, currency from %I.invoice where id = $1 for no key update',
    TG_TABLE_SCHEMA
  ) INTO inv_status, inv_client, inv_currency USING alloc_invoice;
  EXECUTE format(
    'select amount_minor, client_id, currency from %I.payment where id = $1 for no key update',
    TG_TABLE_SCHEMA
  ) INTO pay_amount, pay_client, pay_currency USING alloc_payment;
  IF pay_amount IS NULL THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: payment', ERRCODE = 'VT005';
  END IF;
  IF alloc_opening IS NOT NULL THEN
    EXECUTE format(
      'select amount_minor, client_id, currency from %I.ledger_entry where id = $1 and kind = ''opening_balance'' for no key update',
      TG_TABLE_SCHEMA
    ) INTO opening_total, opening_client, opening_currency USING alloc_opening;
    IF opening_total IS NULL OR opening_client IS DISTINCT FROM pay_client OR opening_currency IS DISTINCT FROM pay_currency THEN
      RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: ledger_entry', ERRCODE = 'VT005';
    END IF;
  ELSE
    EXECUTE format('select exists (select 1 from %I.invoice where replaced_by_invoice_id = $1)', TG_TABLE_SCHEMA)
      INTO corrects USING alloc_invoice;
    IF inv_status IS NULL OR NOT (inv_status IN ('issued', 'void') OR inv_status IN ('draft', 'discarded') AND corrects) OR inv_client IS DISTINCT FROM pay_client
      OR inv_currency IS DISTINCT FROM pay_currency THEN
      RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: invoice', ERRCODE = 'VT005';
    END IF;
  END IF;
  EXECUTE format(
    'select (select amount_minor from %1$I.payment_allocation where id = $1),
            (select coalesce(-sum(amount_minor), 0) from %1$I.payment_allocation where reverses_allocation_id = $1)',
    TG_TABLE_SCHEMA
  ) INTO settled, released USING alloc_settling;
  IF settled < 0 OR released > settled THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: payment_allocation', ERRCODE = 'VT005';
  END IF;
  IF alloc_opening IS NOT NULL THEN
    EXECUTE format('select coalesce(sum(amount_minor), 0) from %I.payment_allocation where opening_entry_id = $1', TG_TABLE_SCHEMA)
      INTO owed_allocated USING alloc_opening;
    IF owed_allocated < 0 OR owed_allocated > opening_total THEN
      RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: ledger_entry', ERRCODE = 'VT005';
    END IF;
  ELSE
    EXECUTE format(
      'select coalesce(sum(total_minor), 0) from %I.invoice_line where invoice_id = $1 and removed_at is null',
      TG_TABLE_SCHEMA
    ) INTO invoice_total USING alloc_invoice;
    EXECUTE format('select coalesce(sum(amount_minor), 0) from %I.payment_allocation where invoice_id = $1', TG_TABLE_SCHEMA)
      INTO owed_allocated USING alloc_invoice;
    IF owed_allocated < 0 OR (inv_status IN ('void', 'discarded') AND owed_allocated > 0) OR (inv_status <> 'draft' AND owed_allocated > invoice_total) THEN
      RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: invoice', ERRCODE = 'VT005';
    END IF;
  END IF;
  EXECUTE format('select coalesce(sum(amount_minor), 0) from %I.payment_allocation where payment_id = $1', TG_TABLE_SCHEMA)
    INTO payment_allocated USING alloc_payment;
  IF payment_allocated < 0 OR payment_allocated > greatest(pay_amount, 0) THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: payment', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- The one way anything of a practice is deleted (IN-6, ADR 0021): what an import wrote, whole, until the clinic goes
-- live. Called by the practice's role and run as the owner, so audit_row() still names the person (IN-1). A row
-- somebody else wrote that names one of these stops it, and all of it stays. False when it was taken back before.
DO $migration$
BEGIN
  EXECUTE format(
    $function$
      CREATE FUNCTION %1$I."revert_import"("batch" uuid) RETURNS boolean
        LANGUAGE plpgsql SECURITY DEFINER
        SET search_path = pg_catalog
      AS $body$
      BEGIN
        PERFORM 1 FROM %1$I."practice_settings" FOR UPDATE;
        IF NOT EXISTS (SELECT 1 FROM %1$I."practice_settings" WHERE "go_live_at" IS NULL) THEN
          RAISE EXCEPTION USING MESSAGE = 'vetora.import_closed: import_batch', ERRCODE = 'VT027';
        END IF;
        UPDATE %1$I."import_batch"
          SET "reverted_at" = now(), "reverted_by" = nullif(current_setting('app.actor_id', true), '')::uuid
          WHERE "id" = "batch" AND "reverted_at" IS NULL;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        BEGIN
          DELETE FROM %1$I."payment_allocation" WHERE "import_batch_id" = "batch";
          DELETE FROM %1$I."ledger_entry" WHERE "import_batch_id" = "batch";
          DELETE FROM %1$I."ownership" WHERE "import_batch_id" = "batch";
          DELETE FROM %1$I."client_contact" WHERE "import_batch_id" = "batch";
          DELETE FROM %1$I."patient" WHERE "import_batch_id" = "batch";
          DELETE FROM %1$I."client" WHERE "import_batch_id" = "batch";
          -- A breed another animal has by now stays.
          DELETE FROM %1$I."breed"
            WHERE "import_batch_id" = "batch"
              AND NOT EXISTS (SELECT 1 FROM %1$I."patient" WHERE "patient"."breed_id" = "breed"."id");
        EXCEPTION WHEN foreign_key_violation THEN
          RAISE EXCEPTION USING MESSAGE = 'vetora.import_in_use: import_batch', ERRCODE = 'VT028';
        END;
        RETURN true;
      END
      $body$
    $function$,
    current_schema()
  );
END
$migration$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "revert_import"(uuid) FROM PUBLIC;
