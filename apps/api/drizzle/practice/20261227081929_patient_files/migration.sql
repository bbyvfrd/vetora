CREATE TABLE "file" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"storage_key" text NOT NULL UNIQUE,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"original_name" text,
	"kind" text NOT NULL,
	"patient_id" uuid NOT NULL,
	"encounter_id" uuid,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "file_kind_check" CHECK ("kind" in ('photo', 'lab_pdf', 'consent_scan', 'document', 'other')),
	CONSTRAINT "file_content_type_check" CHECK ("content_type" in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "file_size_check" CHECK ("size_bytes" > 0),
	CONSTRAINT "file_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "file_removed_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE INDEX "file_patient_idx" ON "file" ("patient_id","uploaded_at");--> statement-breakpoint
CREATE INDEX "file_encounter_idx" ON "file" ("encounter_id");--> statement-breakpoint
CREATE INDEX "file_uploaded_by_idx" ON "file" ("uploaded_by");--> statement-breakpoint
CREATE INDEX "file_removed_by_idx" ON "file" ("removed_by");--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_uploaded_by_staff_member_id_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_removed_by_staff_member_id_fkey" FOREIGN KEY ("removed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): the files of a patient (#87; spec #83; ADR 0016).
-- The keys to the Patient and Clinical Record modules' tables; a visit named is one of the same patient's.
ALTER TABLE "file" ADD CONSTRAINT "file_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");
--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_encounter_patient_fkey" FOREIGN KEY ("encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "file" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "file" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- The set once class (table-classes.ts): a file is taken off once, and nothing else of it changes.
CREATE TRIGGER "set_once" BEFORE UPDATE ON "file" FOR EACH ROW EXECUTE FUNCTION "set_once"('removed_at', 'removed_by');
