CREATE TABLE "patient_alert" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"patient_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"cleared_at" timestamp with time zone,
	"cleared_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "patient_alert_text_check" CHECK ("text" ~ '\S'),
	CONSTRAINT "patient_alert_kind_check" CHECK ("kind" in ('allergy', 'behaviour', 'contagious', 'other')),
	CONSTRAINT "patient_alert_cleared_check" CHECK (("cleared_at" is null) = ("cleared_by" is null))
);
--> statement-breakpoint
CREATE TABLE "patient_problem" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"patient_id" uuid NOT NULL,
	"title" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'active' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"opened_in_encounter_id" uuid,
	"resolved_in_encounter_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "patient_problem_title_check" CHECK ("title" ~ '\S'),
	CONSTRAINT "patient_problem_status_check" CHECK ("status" in ('active', 'resolved')),
	CONSTRAINT "patient_problem_resolved_check" CHECK (("status" = 'resolved') = ("resolved_at" is not null) and ("resolved_in_encounter_id" is null or "resolved_at" is not null))
);
--> statement-breakpoint
CREATE INDEX "patient_alert_patient_idx" ON "patient_alert" ("patient_id");--> statement-breakpoint
CREATE INDEX "patient_alert_cleared_by_idx" ON "patient_alert" ("cleared_by");--> statement-breakpoint
CREATE INDEX "patient_problem_patient_idx" ON "patient_problem" ("patient_id");--> statement-breakpoint
CREATE INDEX "patient_problem_opened_in_idx" ON "patient_problem" ("opened_in_encounter_id");--> statement-breakpoint
CREATE INDEX "patient_problem_resolved_in_idx" ON "patient_problem" ("resolved_in_encounter_id");--> statement-breakpoint
ALTER TABLE "patient_alert" ADD CONSTRAINT "patient_alert_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");--> statement-breakpoint
ALTER TABLE "patient_alert" ADD CONSTRAINT "patient_alert_cleared_by_staff_member_id_fkey" FOREIGN KEY ("cleared_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "patient_alert" ADD CONSTRAINT "patient_alert_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "patient_alert" ADD CONSTRAINT "patient_alert_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "patient_problem" ADD CONSTRAINT "patient_problem_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");--> statement-breakpoint
ALTER TABLE "patient_problem" ADD CONSTRAINT "patient_problem_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "patient_problem" ADD CONSTRAINT "patient_problem_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "patient" ADD CONSTRAINT "patient_deceased_check" CHECK (("life_status" = 'deceased') = ("deceased_on" is not null));--> statement-breakpoint
ALTER TABLE "patient" ADD CONSTRAINT "patient_life_check" CHECK ("birth_date" <= "deceased_on");--> statement-breakpoint
ALTER TABLE "ownership" DROP CONSTRAINT "ownership_period_check", ADD CONSTRAINT "ownership_period_check" CHECK ("valid_to" is null or "valid_to" >= "valid_from");
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): the problem list and the alerts (#84; spec #83; ADR 0016).
-- CR-6: a problem outlives the visit it was opened at, and names only visits of its own patient.
ALTER TABLE "patient_problem" ADD CONSTRAINT "patient_problem_opened_in_patient_fkey" FOREIGN KEY ("opened_in_encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id"), ADD CONSTRAINT "patient_problem_resolved_in_patient_fkey" FOREIGN KEY ("resolved_in_encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "patient_problem" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "patient_problem" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "patient_alert" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "patient_alert" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- The set once class (table-classes.ts): an alert is cleared once, nothing else of it changes.
CREATE TRIGGER "set_once" BEFORE UPDATE ON "patient_alert" FOR EACH ROW EXECUTE FUNCTION "set_once"('cleared_at', 'cleared_by');
--> statement-breakpoint
-- The Queue shows the alerts of whoever waits.
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "patient_alert" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('schedule');
