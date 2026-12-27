CREATE TABLE "issued_document" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"kind" text NOT NULL,
	"language" lang_code NOT NULL,
	"template_version" integer NOT NULL,
	"contents_hash" text NOT NULL UNIQUE,
	"storage_key" text NOT NULL UNIQUE,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"patient_id" uuid,
	"client_id" uuid,
	"encounter_id" uuid,
	"prescription_id" uuid,
	"invoice_id" uuid,
	"issued_by" uuid NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "issued_document_kind_check" CHECK ("kind" in ('prescription', 'discharge_summary', 'invoice', 'vaccination_certificate', 'consent_form')),
	CONSTRAINT "issued_document_size_check" CHECK ("size_bytes" > 0),
	CONSTRAINT "issued_document_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "issued_document_contents_hash_check" CHECK ("contents_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "issued_document_of_check" CHECK (("kind" = 'prescription') = ("prescription_id" is not null)
        and ("kind" = 'invoice') = ("invoice_id" is not null)
        and ("kind" <> 'discharge_summary' or "encounter_id" is not null)
        and ("kind" = 'invoice' or "patient_id" is not null))
);
--> statement-breakpoint
CREATE INDEX "issued_document_patient_idx" ON "issued_document" ("patient_id","issued_at");--> statement-breakpoint
CREATE INDEX "issued_document_client_idx" ON "issued_document" ("client_id");--> statement-breakpoint
CREATE INDEX "issued_document_encounter_idx" ON "issued_document" ("encounter_id");--> statement-breakpoint
CREATE INDEX "issued_document_prescription_idx" ON "issued_document" ("prescription_id");--> statement-breakpoint
CREATE INDEX "issued_document_invoice_idx" ON "issued_document" ("invoice_id");--> statement-breakpoint
CREATE INDEX "issued_document_issued_by_idx" ON "issued_document" ("issued_by");--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_issued_by_staff_member_id_fkey" FOREIGN KEY ("issued_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): what was printed for a client (#96; spec #95; ADR 0018).
-- The keys to the modules' tables; a visit named is one of the same patient's.
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");
--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_client_id_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "client"("id");
--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_encounter_patient_fkey" FOREIGN KEY ("encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_prescription_id_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "prescription"("id");
--> statement-breakpoint
ALTER TABLE "issued_document" ADD CONSTRAINT "issued_document_invoice_id_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoice"("id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "issued_document" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "issued_document" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
