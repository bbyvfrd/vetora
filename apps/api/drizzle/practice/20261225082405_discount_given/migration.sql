ALTER TABLE "invoice_line" ADD COLUMN "discount_given_minor" minor_units;--> statement-breakpoint
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_discount_given_check" CHECK (num_nonnulls("discount_percent", "discount_given_minor") <= 1 and "discount_given_minor" > 0);--> statement-breakpoint
-- Hand written from here (docs/database.md, "Table classes"): the amount given is free with the discount it is for.
DROP TRIGGER "set_once" ON "invoice_line";
--> statement-breakpoint
CREATE TRIGGER "set_once" BEFORE UPDATE ON "invoice_line" FOR EACH ROW EXECUTE FUNCTION "set_once"('removed_at', 'free:quantity', 'free:discount_percent', 'free:discount_given_minor', 'free:discount_minor', 'free:discount_reason', 'free:total_minor', 'free:sort');
