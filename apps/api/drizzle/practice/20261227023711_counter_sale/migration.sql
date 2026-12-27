ALTER TABLE "stock_movement" ADD COLUMN "invoice_line_id" uuid;--> statement-breakpoint
CREATE INDEX "stock_movement_invoice_line_idx" ON "stock_movement" ("invoice_line_id");--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_sale_check" CHECK ("kind" <> 'sale' or ("product_id" is not null and "lot_id" is null));--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_sale_check" CHECK (("kind" <> 'sale' or "quantity_delta" < 0) and ("kind" <> 'return' or "quantity_delta" > 0));--> statement-breakpoint
ALTER TABLE "stock_movement" DROP CONSTRAINT "stock_movement_reference_check", ADD CONSTRAINT "stock_movement_reference_check" CHECK (("kind" = 'receipt') = ("goods_receipt_line_id" is not null) and ("kind" = 'dispense') = ("dispense_event_id" is not null) and ("kind" = 'administration') = ("administration_id" is not null) and ("kind" = 'transfer') = ("stock_transfer_id" is not null) and ("kind" = 'count') = ("stock_count_line_id" is not null) and ("kind" in ('sale', 'return')) = ("invoice_line_id" is not null));
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): what a sale takes from stock (#76; spec #75; ADR 0014).
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_invoice_line_id_invoice_line_id_fkey" FOREIGN KEY ("invoice_line_id") REFERENCES "invoice_line"("id");
--> statement-breakpoint
-- What is sold is its line's product, from the invoice's own location, and needs no prescription
-- (vetora.needs_prescription; BL-1 asks for no visit); the lot can be used, or no more is taken of it than the invoice
-- this one corrects took, whose goods never came back to the shelf (vetora.lot_not_usable). The caller's lock on the lot
-- is what makes the count hold. What comes back is only held to its line's product and place.
CREATE FUNCTION "check_sale"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  prescription_only boolean;
  matches boolean;
  usable boolean;
BEGIN
  EXECUTE format(
    'select p.requires_prescription, i.location_id = $3 and s.location_id = $3 and l.product_id = p.id and sold.kind = ''sale'',
            l.status = ''active''
              and l.expiry_on >= (now() at time zone (select time_zone from %1$I.practice_settings))::date
            or (select coalesce(sum(m.quantity_delta), 0) from %1$I.stock_movement m
                join %1$I.invoice_line o on o.id = m.invoice_line_id
                where o.invoice_id = i.id and m.lot_id = l.id and m.kind = ''sale'') + $4
               >= (select coalesce(sum(m.quantity_delta), 0) from %1$I.stock_movement m
                   join %1$I.invoice_line o on o.id = m.invoice_line_id join %1$I.invoice v on v.id = o.invoice_id
                   where v.replaced_by_invoice_id = i.id and m.lot_id = l.id and m.kind = ''sale'')
     from %1$I.invoice_line sold
     join %1$I.invoice i on i.id = sold.invoice_id
     join %1$I.product p on p.id = sold.product_id,
          %1$I.lot l join %1$I.stock_location s on s.id = l.stock_location_id
     where sold.id = $1 and l.id = $2 for no key update of l',
    TG_TABLE_SCHEMA
  ) INTO prescription_only, matches, usable
    USING NEW.invoice_line_id, NEW.lot_id, NEW.location_id, NEW.quantity_delta;
  IF NEW.kind = 'sale' AND prescription_only THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.needs_prescription: a prescription only product is dispensed, never sold',
      ERRCODE = 'VT024';
  END IF;
  IF matches IS NOT TRUE OR NEW.kind = 'sale' AND usable IS NOT TRUE THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.lot_not_usable: a sale names a lot that is expired, put aside, elsewhere or of another product',
      ERRCODE = 'VT017';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_sale"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_sale" BEFORE INSERT ON "stock_movement" FOR EACH ROW WHEN (NEW."kind" in ('sale', 'return')) EXECUTE FUNCTION "check_sale"();
--> statement-breakpoint
-- An invoice commits with each product it sells out of stock while it is issued, and none of it otherwise: what a line's
-- movements add up to, over all its lots, and nothing came back to a lot that it did not take from it. And one with no
-- client is paid in full for as long as it is issued, since nobody could be asked for the rest; one cancelled holds no money.
CREATE FUNCTION "assert_sale"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  moved_wrong boolean;
  wrongly_paid boolean;
BEGIN
  IF TG_TABLE_NAME = 'stock_movement' THEN
    EXECUTE format('select invoice_id from %I.invoice_line where id = $1', TG_TABLE_SCHEMA) INTO target USING target;
  END IF;
  EXECUTE format(
    'select exists (
              select 1 from %1$I.invoice_line l
              left join (select m.invoice_line_id, sum(m.lot_delta) as delta, max(m.lot_delta) as most
                         from (select invoice_line_id, lot_id, sum(quantity_delta) as lot_delta from %1$I.stock_movement
                               where invoice_line_id in (select id from %1$I.invoice_line where invoice_id = $1)
                               group by invoice_line_id, lot_id) m
                         group by m.invoice_line_id) m on m.invoice_line_id = l.id
              where l.invoice_id = i.id
                and (coalesce(m.most, 0) > 0
                     or coalesce(m.delta, 0) <> case when l.kind = ''sale'' and l.removed_at is null and i.status = ''issued''
                                                     then -l.quantity else 0 end)),
            (i.client_id is null and i.status = ''issued''
              and (select coalesce(sum(total_minor), 0) from %1$I.invoice_line where invoice_id = i.id and removed_at is null)
                  <> t.allocated)
              or (i.status = ''discarded'' and t.allocated <> 0)
     from %1$I.invoice i,
          (select coalesce(sum(amount_minor), 0) as allocated from %1$I.payment_allocation where invoice_id = $1) t
     where i.id = $1',
    TG_TABLE_SCHEMA
  ) INTO moved_wrong, wrongly_paid USING target;
  IF moved_wrong THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_sale: stock_movement', ERRCODE = 'VT005';
  END IF;
  IF wrongly_paid THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_sale: payment_allocation', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_sale"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_sale" AFTER INSERT OR UPDATE ON "invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."status" <> 'draft') EXECUTE FUNCTION "assert_sale"('id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_sale" AFTER INSERT ON "stock_movement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."invoice_line_id" IS NOT NULL) EXECUTE FUNCTION "assert_sale"('invoice_line_id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_sale" AFTER INSERT ON "payment_allocation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_sale"('invoice_id');
--> statement-breakpoint
-- As before (#63), and a corrected invoice with no visit may end discarded: everything came back, and nothing is left to
-- invoice. Its client is the void one's for as long as it stands.
CREATE OR REPLACE FUNCTION "assert_void"() RETURNS trigger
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
                    where n.id = v.replaced_by_invoice_id and n.id <> v.id and (n.status in (''draft'', ''issued'') or n.status = ''discarded'' and v.encounter_id is null)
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
DROP TRIGGER "assert_void_replacement" ON "invoice";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_void_replacement" AFTER UPDATE ON "invoice" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."status" = 'discarded' OR NEW."client_id" IS DISTINCT FROM OLD."client_id") EXECUTE FUNCTION "assert_void"('id', 'replaced_by_invoice_id');
--> statement-breakpoint
-- As before (#63), and such a discarded one has given back all that was held for it.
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
  IF inv_status IS NULL OR NOT (inv_status IN ('issued', 'void') OR inv_status IN ('draft', 'discarded') AND corrects) OR inv_client IS DISTINCT FROM pay_client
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
  IF invoice_allocated < 0 OR (inv_status IN ('void', 'discarded') AND invoice_allocated > 0) OR (inv_status <> 'draft' AND invoice_allocated > invoice_total) THEN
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
