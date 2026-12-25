ALTER TABLE "invoice" ADD COLUMN "discount_percent" numeric;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "discount_minor" minor_units;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "discount_reason" text;--> statement-breakpoint
ALTER TABLE "invoice_line" ADD COLUMN "discount_percent" numeric;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_discount_check" CHECK (num_nonnulls("discount_percent", "discount_minor") <= 1 and "discount_percent" > 0 and "discount_percent" <= 100 and "discount_minor" > 0);--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_discount_reason_check" CHECK (case when "discount_percent" is null and "discount_minor" is null then "discount_reason" is null else coalesce("discount_reason", '') ~ '\S' end);--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_discount_percent_check" CHECK ("discount_percent" > 0 and "discount_percent" <= 100);--> statement-breakpoint
ALTER TABLE "invoice_line" DROP CONSTRAINT "invoice_line_discount_check", ADD CONSTRAINT "invoice_line_discount_check" CHECK ("discount_minor" >= 0 and "discount_minor" <= round("quantity" * "unit_price_minor"));--> statement-breakpoint
-- Hand written from here (docs/database.md, "Table classes"). A draft line's discount changes with its quantity and
-- its total (#60, ADR 0012), so set_once() leaves those columns free too; an issued invoice's lines stay frozen by
-- lock_parent(), which is unchanged.
DROP TRIGGER "set_once" ON "invoice_line";
--> statement-breakpoint
CREATE TRIGGER "set_once" BEFORE UPDATE ON "invoice_line" FOR EACH ROW EXECUTE FUNCTION "set_once"('removed_at', 'free:quantity', 'free:discount_percent', 'free:discount_minor', 'free:discount_reason', 'free:total_minor', 'free:sort');
