CREATE TABLE "fiscal_receipt" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"number" text NOT NULL,
	"amount_minor" minor_units NOT NULL,
	"currency" currency_code NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaces_fiscal_receipt_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "fiscal_receipt_payment_id_key" UNIQUE("payment_id","id"),
	CONSTRAINT "fiscal_receipt_number_check" CHECK ("number" ~ '\S'),
	CONSTRAINT "fiscal_receipt_replaces_check" CHECK ("replaces_fiscal_receipt_id" <> "id")
);
--> statement-breakpoint
CREATE INDEX "fiscal_receipt_location_idx" ON "fiscal_receipt" ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_receipt_first_idx" ON "fiscal_receipt" ("payment_id") WHERE "replaces_fiscal_receipt_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_receipt_replaces_idx" ON "fiscal_receipt" ("replaces_fiscal_receipt_id");--> statement-breakpoint
ALTER TABLE "fiscal_receipt" ADD CONSTRAINT "fiscal_receipt_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "fiscal_receipt" ADD CONSTRAINT "fiscal_receipt_payment_id_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id");--> statement-breakpoint
ALTER TABLE "fiscal_receipt" ADD CONSTRAINT "fiscal_receipt_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "fiscal_receipt" ADD CONSTRAINT "fiscal_receipt_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "fiscal_receipt" ADD CONSTRAINT "fiscal_receipt_replaces_fkey" FOREIGN KEY ("replaces_fiscal_receipt_id","payment_id") REFERENCES "fiscal_receipt"("id","payment_id");--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): the two triggers every table has.
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "fiscal_receipt" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "fiscal_receipt" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
