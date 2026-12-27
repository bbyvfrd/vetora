ALTER TABLE "invoice" ADD COLUMN "void_reason" text;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "replaced_by_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "refund_of_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD COLUMN "reverses_allocation_id" uuid;--> statement-breakpoint
DROP INDEX "invoice_line_dispense_event_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_line_dispense_event_idx" ON "invoice_line" ("dispense_event_id","invoice_id");--> statement-breakpoint
DROP INDEX "invoice_line_administration_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_line_administration_idx" ON "invoice_line" ("administration_id","invoice_id");--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_payment_invoice_key" UNIQUE("id","payment_id","invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_replaced_by_idx" ON "invoice" ("replaced_by_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entry_charge_reversal_idx" ON "ledger_entry" ("invoice_id") WHERE "kind" = 'charge_reversal';--> statement-breakpoint
CREATE INDEX "payment_refund_of_payment_idx" ON "payment" ("refund_of_payment_id");--> statement-breakpoint
CREATE INDEX "payment_allocation_reverses_idx" ON "payment_allocation" ("reverses_allocation_id");--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_of_payment_id_payment_id_fkey" FOREIGN KEY ("refund_of_payment_id") REFERENCES "payment"("id");--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_reverses_fkey" FOREIGN KEY ("reverses_allocation_id","payment_id","invoice_id") REFERENCES "payment_allocation"("id","payment_id","invoice_id");--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_void_check" CHECK (case when "status" = 'void' then coalesce("void_reason", '') ~ '\S' and "replaced_by_invoice_id" is not null else num_nonnulls("void_reason", "replaced_by_invoice_id") = 0 end);--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_check" CHECK (("amount_minor" < 0) = ("refund_of_payment_id" is not null));--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_note_check" CHECK ("refund_of_payment_id" is null or coalesce("note", '') ~ '\S');--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_reverses_check" CHECK (("amount_minor" < 0) = ("reverses_allocation_id" is not null));--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"; ADR 0012).
-- The invoice in a void one's place. Checked at commit: one live invoice per visit (invoice_encounter_live_idx) means the
-- old one turns void, naming the new one, before the new one is written.
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_replaced_by_invoice_id_invoice_id_fkey" FOREIGN KEY ("replaced_by_invoice_id") REFERENCES "invoice"("id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- BL-6: a void or a discarded invoice changes no more; an issued one only turns void, with why and what replaces it.
DROP TRIGGER "freeze_record" ON "invoice";
--> statement-breakpoint
CREATE TRIGGER "freeze_record" BEFORE UPDATE OR DELETE ON "invoice" FOR EACH ROW EXECUTE FUNCTION "freeze_record"('status', 'void, discarded', '');
--> statement-breakpoint
CREATE TRIGGER "freeze_issued" BEFORE UPDATE OR DELETE ON "invoice" FOR EACH ROW EXECUTE FUNCTION "freeze_record"('status', 'issued', 'status, void_reason, replaced_by_invoice_id');
--> statement-breakpoint
CREATE FUNCTION "refuse_unissue"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING
    MESSAGE = format('vetora.frozen_record: %s is %s and cannot become %s', TG_TABLE_NAME, OLD.status, NEW.status),
    ERRCODE = 'VT003';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_unissue"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_unissue" BEFORE UPDATE ON "invoice" FOR EACH ROW WHEN (OLD."status" = 'issued' AND NEW."status" NOT IN ('issued', 'void')) EXECUTE FUNCTION "refuse_unissue"();
--> statement-breakpoint
-- BL-6, RX-3 (docs/database.md, "Deferred checks"): at commit a void invoice has its charge reversed
-- (vetora.incomplete_void: ledger_entry), nothing paid left on it (payment_allocation), a live invoice of the same
-- client, patient, visit, location and currency in its place (invoice), and every medicine it charged on that one
-- (invoice_line), whose quantity and lot assert_dispense() and assert_administration() hold. It runs when an invoice
-- turns void, when a reversal is written, which no invoice but a void one has, and when a draft is discarded, which a
-- void one's replacement never is. Its first argument is the column that names the invoice, its second the void one's
-- column that does.
CREATE FUNCTION "assert_void"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  is_void boolean;
  reversed boolean;
  released boolean;
  replaced boolean;
  carried boolean;
BEGIN
  EXECUTE format(
    'select v.status = ''void'',
            (select count(*) = 1 and bool_and(r.amount_minor = -c.amount_minor and r.currency = c.currency
                                              and r.client_id is not distinct from c.client_id)
             from %1$I.ledger_entry r join %1$I.ledger_entry c on c.invoice_id = r.invoice_id and c.kind = ''charge''
             where r.invoice_id = v.id and r.kind = ''charge_reversal''),
            (select coalesce(sum(a.amount_minor), 0) = 0 from %1$I.payment_allocation a where a.invoice_id = v.id),
            exists (select 1 from %1$I.invoice n
                    where n.id = v.replaced_by_invoice_id and n.id <> v.id and n.status in (''draft'', ''issued'')
                      and n.location_id = v.location_id and n.currency = v.currency
                      and n.client_id is not distinct from v.client_id
                      and n.patient_id is not distinct from v.patient_id
                      and n.encounter_id is not distinct from v.encounter_id),
            not exists (select 1 from %1$I.invoice_line o
                        where o.invoice_id = v.id and o.removed_at is null
                          and num_nonnulls(o.dispense_event_id, o.administration_id) > 0
                          and not exists (select 1 from %1$I.invoice_line l
                                          where l.invoice_id = v.replaced_by_invoice_id and l.removed_at is null
                                            and l.dispense_event_id is not distinct from o.dispense_event_id
                                            and l.administration_id is not distinct from o.administration_id))
     from %1$I.invoice v where v.%2$I = $1',
    TG_TABLE_SCHEMA, TG_ARGV[1]
  ) INTO is_void, reversed, released, replaced, carried USING target;
  IF is_void IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT is_void OR NOT replaced THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_void: invoice', ERRCODE = 'VT005';
  END IF;
  IF reversed IS NOT TRUE THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_void: ledger_entry', ERRCODE = 'VT005';
  END IF;
  IF NOT released THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_void: payment_allocation', ERRCODE = 'VT005';
  END IF;
  IF NOT carried THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_void: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_void"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_void" AFTER INSERT OR UPDATE ON "invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."status" = 'void') EXECUTE FUNCTION "assert_void"('id', 'id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_void_replacement" AFTER UPDATE ON "invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."status" = 'discarded') EXECUTE FUNCTION "assert_void"('id', 'replaced_by_invoice_id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_void" AFTER INSERT ON "ledger_entry" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."kind" = 'charge_reversal') EXECUTE FUNCTION "assert_void"('invoice_id', 'id');
--> statement-breakpoint
-- BL-5, BL-6: at commit what is refunded of a payment and what it settles together never exceed it, and a refund gives
-- back a payment, not a refund, of the same client and currency (vetora.incomplete_refund: payment). It runs when a
-- refund is written and when a payment settles anything, the payment locked first, so of two at once the second counts
-- the first.
CREATE FUNCTION "assert_refund"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  pay_amount numeric;
  pay_client uuid;
  pay_currency text;
  refunded numeric;
  same_client boolean;
  settled numeric;
BEGIN
  EXECUTE format(
    'select amount_minor, client_id, currency from %I.payment where id = $1 for no key update',
    TG_TABLE_SCHEMA
  ) INTO pay_amount, pay_client, pay_currency USING target;
  EXECUTE format(
    'select coalesce(-sum(amount_minor), 0), coalesce(bool_and(client_id is not distinct from $2 and currency = $3), true)
     from %I.payment where refund_of_payment_id = $1',
    TG_TABLE_SCHEMA
  ) INTO refunded, same_client USING target, pay_client, pay_currency;
  EXECUTE format('select coalesce(sum(amount_minor), 0) from %I.payment_allocation where payment_id = $1', TG_TABLE_SCHEMA)
    INTO settled USING target;
  IF pay_amount IS NULL OR refunded > 0 AND (pay_amount < 0 OR NOT same_client) OR refunded + settled > greatest(pay_amount, 0) THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_refund: payment', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_refund"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_refund" AFTER INSERT ON "payment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."refund_of_payment_id" IS NOT NULL) EXECUTE FUNCTION "assert_refund"('refund_of_payment_id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_refund" AFTER INSERT ON "payment_allocation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."amount_minor" > 0) EXECUTE FUNCTION "assert_refund"('payment_id');
--> statement-breakpoint
-- As the payments migration has it, and: what is released of an allocation never exceeds what it settled, only an
-- allocation is released (vetora.incomplete_allocation: payment_allocation), nothing stays paid on a void invoice, and
-- of the drafts only one in a void invoice's place is allocated to: what was paid of that one, held until the issue,
-- when assert_invoice() holds it to the total.
CREATE OR REPLACE FUNCTION "assert_allocation"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  alloc_payment uuid;
  alloc_invoice uuid;
  alloc_settling uuid;
  inv_status text;
  inv_client uuid;
  inv_currency text;
  pay_amount numeric;
  pay_client uuid;
  pay_currency text;
  invoice_total numeric;
  invoice_allocated numeric;
  payment_allocated numeric;
  settled numeric;
  released numeric;
  corrects boolean;
BEGIN
  EXECUTE format(
    'select payment_id, invoice_id, coalesce(reverses_allocation_id, id) from %I.payment_allocation where id = $1',
    TG_TABLE_SCHEMA
  ) INTO alloc_payment, alloc_invoice, alloc_settling USING NEW.id;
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
  EXECUTE format('select exists (select 1 from %I.invoice where replaced_by_invoice_id = $1)', TG_TABLE_SCHEMA)
    INTO corrects USING alloc_invoice;
  IF inv_status IS NULL OR NOT (inv_status IN ('issued', 'void') OR inv_status = 'draft' AND corrects) OR inv_client IS DISTINCT FROM pay_client
    OR inv_currency IS DISTINCT FROM pay_currency THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: invoice', ERRCODE = 'VT005';
  END IF;
  EXECUTE format(
    'select (select amount_minor from %1$I.payment_allocation where id = $1),
            (select coalesce(-sum(amount_minor), 0) from %1$I.payment_allocation where reverses_allocation_id = $1)',
    TG_TABLE_SCHEMA
  ) INTO settled, released USING alloc_settling;
  IF settled < 0 OR released > settled THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: payment_allocation', ERRCODE = 'VT005';
  END IF;
  EXECUTE format(
    'select coalesce(sum(total_minor), 0) from %I.invoice_line where invoice_id = $1 and removed_at is null',
    TG_TABLE_SCHEMA
  ) INTO invoice_total USING alloc_invoice;
  EXECUTE format('select coalesce(sum(amount_minor), 0) from %I.payment_allocation where invoice_id = $1', TG_TABLE_SCHEMA)
    INTO invoice_allocated USING alloc_invoice;
  IF invoice_allocated < 0 OR (inv_status = 'void' AND invoice_allocated > 0) OR (inv_status <> 'draft' AND invoice_allocated > invoice_total) THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_allocation: invoice', ERRCODE = 'VT005';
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
-- BL-6, AC-4, as the billing migration has it, and BL-5: what a correction's draft was paid ahead of its issue is no more
-- than it comes to (vetora.incomplete_invoice: payment_allocation).
CREATE OR REPLACE FUNCTION "assert_invoice"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  inv_status text;
  inv_client uuid;
  inv_currency text;
  live_lines bigint;
  live_total numeric;
  charges bigint;
  charged numeric;
  charge_matches boolean;
  allocated numeric;
BEGIN
  IF target IS NULL THEN
    RETURN NULL;
  END IF;
  EXECUTE format('select status, client_id, currency from %I.invoice where id = $1', TG_TABLE_SCHEMA)
    INTO inv_status, inv_client, inv_currency USING target;
  IF inv_status IS NULL THEN
    RETURN NULL;
  END IF;
  EXECUTE format(
    'select count(*), coalesce(sum(amount_minor), 0),
            coalesce(bool_and(client_id is not distinct from $2 and currency = $3), true)
     from %I.ledger_entry where invoice_id = $1 and kind = ''charge''',
    TG_TABLE_SCHEMA
  ) INTO charges, charged, charge_matches USING target, inv_client, inv_currency;
  IF inv_status NOT IN ('issued', 'void') THEN
    IF charges > 0 THEN
      RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_invoice: invoice', ERRCODE = 'VT005';
    END IF;
    RETURN NULL;
  END IF;
  EXECUTE format(
    'select count(*), coalesce(sum(total_minor), 0) from %I.invoice_line where invoice_id = $1 and removed_at is null',
    TG_TABLE_SCHEMA
  ) INTO live_lines, live_total USING target;
  IF live_lines = 0 THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_invoice: invoice_line', ERRCODE = 'VT005';
  END IF;
  IF charges <> 1 OR charged <> live_total OR NOT charge_matches THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_invoice: ledger_entry', ERRCODE = 'VT005';
  END IF;
  EXECUTE format('select coalesce(sum(amount_minor), 0) from %I.payment_allocation where invoice_id = $1', TG_TABLE_SCHEMA)
    INTO allocated USING target;
  IF allocated > live_total THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_invoice: payment_allocation', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- RX-3, as the dispense_event migration has it, and: the line is on the visit's live invoice, and on that one alone
-- (a corrected invoice keeps its line, and the unique index is per invoice).
CREATE OR REPLACE FUNCTION "assert_dispense"() RETURNS trigger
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
            (select count(*) = 1 and bool_and(i.removed_at is null and i.quantity = d.quantity and i.lot_id = d.lot_id
                                              and i.product_id = l.product_id and v.encounter_id = p.encounter_id)
             from %1$I.invoice_line i join %1$I.invoice v on v.id = i.invoice_id
             where i.dispense_event_id = d.id and v.status in (''draft'', ''issued''))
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
  IF has_line IS NOT TRUE THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_dispense: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- RX-3, HS-3, as the administration migration has it, and on the visit's live invoice alone, as assert_dispense().
CREATE OR REPLACE FUNCTION "assert_administration"() RETURNS trigger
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
            case when a.status = ''given'' then
              (select count(*) = 1 and bool_and(i.removed_at is null and i.quantity = a.quantity and i.lot_id = a.lot_id
                                                and i.product_id = a.product_id and v.encounter_id = a.encounter_id)
               from %1$I.invoice_line i join %1$I.invoice v on v.id = i.invoice_id
               where i.administration_id = a.id and v.status in (''draft'', ''issued''))
            else exists (select 1 from %1$I.invoice_line i where i.administration_id = a.id) end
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
  IF was_given IS DISTINCT FROM has_line THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_administration: invoice_line', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
