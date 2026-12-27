CREATE TABLE "encounter_amendment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"encounter_id" uuid NOT NULL,
	"section" text NOT NULL,
	"prior_text" text,
	"new_text" text NOT NULL,
	"reported_by_client_id" uuid,
	"reason" text NOT NULL,
	"author_id" uuid NOT NULL,
	"amended_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "encounter_amendment_section_check" CHECK ("section" in ('reasonForVisit', 'anamnesis', 'examination', 'diagnosis', 'treatment', 'recommendations', 'other')),
	CONSTRAINT "encounter_amendment_reason_check" CHECK ("reason" ~ '\S'),
	CONSTRAINT "encounter_amendment_text_check" CHECK ("new_text" ~ '\S' or "section" not in ('reasonForVisit', 'other')),
	CONSTRAINT "encounter_amendment_reporter_check" CHECK ("reported_by_client_id" is not null or "section" not in ('reasonForVisit', 'anamnesis'))
);
--> statement-breakpoint
CREATE TABLE "encounter_diagnosis" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"encounter_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"text" text NOT NULL,
	"kind" text NOT NULL,
	"patient_problem_id" uuid,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "encounter_diagnosis_text_check" CHECK ("text" ~ '\S'),
	CONSTRAINT "encounter_diagnosis_kind_check" CHECK ("kind" in ('working', 'definitive'))
);
--> statement-breakpoint
CREATE INDEX "encounter_amendment_encounter_idx" ON "encounter_amendment" ("encounter_id","amended_at");--> statement-breakpoint
CREATE INDEX "encounter_amendment_author_idx" ON "encounter_amendment" ("author_id");--> statement-breakpoint
CREATE INDEX "encounter_amendment_reported_by_idx" ON "encounter_amendment" ("reported_by_client_id");--> statement-breakpoint
CREATE INDEX "encounter_diagnosis_encounter_idx" ON "encounter_diagnosis" ("encounter_id");--> statement-breakpoint
CREATE INDEX "encounter_diagnosis_problem_idx" ON "encounter_diagnosis" ("patient_problem_id");--> statement-breakpoint
CREATE UNIQUE INDEX "patient_problem_id_patient_idx" ON "patient_problem" ("id","patient_id");--> statement-breakpoint
ALTER TABLE "encounter_amendment" ADD CONSTRAINT "encounter_amendment_encounter_id_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id");--> statement-breakpoint
ALTER TABLE "encounter_amendment" ADD CONSTRAINT "encounter_amendment_author_id_staff_member_id_fkey" FOREIGN KEY ("author_id") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "encounter_amendment" ADD CONSTRAINT "encounter_amendment_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "encounter_amendment" ADD CONSTRAINT "encounter_amendment_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "encounter_diagnosis" ADD CONSTRAINT "encounter_diagnosis_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "encounter_diagnosis" ADD CONSTRAINT "encounter_diagnosis_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "encounter_diagnosis" ADD CONSTRAINT "encounter_diagnosis_encounter_patient_fkey" FOREIGN KEY ("encounter_id","patient_id") REFERENCES "encounter"("id","patient_id");
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): diagnoses and amendments (#86; spec #83; ADR 0016).
-- The keys to the Client and Patient modules' tables; a diagnosis names only a problem of its own patient.
ALTER TABLE "encounter_amendment" ADD CONSTRAINT "encounter_amendment_reported_by_client_id_client_id_fkey" FOREIGN KEY ("reported_by_client_id") REFERENCES "client"("id");
--> statement-breakpoint
ALTER TABLE "encounter_diagnosis" ADD CONSTRAINT "encounter_diagnosis_problem_patient_fkey" FOREIGN KEY ("patient_problem_id", "patient_id") REFERENCES "patient_problem"("id", "patient_id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "encounter_diagnosis" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "encounter_diagnosis" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "encounter_amendment" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "encounter_amendment" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- The set once class (table-classes.ts), and the freeze with the visit (CR-1, AC-2).
CREATE TRIGGER "set_once" BEFORE UPDATE ON "encounter_diagnosis" FOR EACH ROW EXECUTE FUNCTION "set_once"('removed_at');
--> statement-breakpoint
CREATE TRIGGER "lock_parent" BEFORE INSERT OR UPDATE OR DELETE ON "encounter_diagnosis" FOR EACH ROW EXECUTE FUNCTION "lock_parent"('encounter', 'encounter_id', 'status', 'finalised, discarded');
--> statement-breakpoint
-- CR-1, ADR 0016: an amendment follows the text the section has as it is written, whatever the writer thinks it says.
-- The lock on the visit makes two at once take turns; clock_timestamp() after it puts them in that order.
CREATE FUNCTION "check_amendment"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  visit_status text;
  written text;
  actor uuid;
  is_vet boolean;
BEGIN
  EXECUTE format(
    'select status, case $2
       when ''reasonForVisit'' then reason_for_visit
       when ''anamnesis'' then anamnesis
       when ''examination'' then examination
       when ''diagnosis'' then diagnosis_text
       when ''treatment'' then treatment
       when ''recommendations'' then recommendations
     end
     from %I.encounter where id = $1 for no key update',
    TG_TABLE_SCHEMA
  ) INTO visit_status, written USING NEW.encounter_id, NEW.section;
  IF visit_status IS DISTINCT FROM 'finalised' THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.not_finalised: only a completed visit is amended',
      ERRCODE = 'VT026';
  END IF;
  EXECUTE format('select %I.current_actor()', TG_TABLE_SCHEMA) INTO actor;
  EXECUTE format('select ''veterinarian'' = ANY (roles) and active from %I.staff_member where id = $1', TG_TABLE_SCHEMA)
    INTO is_vet USING NEW.author_id;
  IF (actor IS NOT NULL AND NEW.author_id IS DISTINCT FROM actor) OR is_vet IS NOT TRUE THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.not_veterinarian: encounter_amendment.author_id is not the acting veterinarian',
      ERRCODE = 'VT006';
  END IF;
  NEW.prior_text := NULL;
  IF NEW.section <> 'other' THEN
    EXECUTE format(
      'select new_text from %I.encounter_amendment where encounter_id = $1 and section = $2
       order by amended_at desc limit 1',
      TG_TABLE_SCHEMA
    ) INTO NEW.prior_text USING NEW.encounter_id, NEW.section;
    IF NEW.prior_text IS NULL THEN
      NEW.prior_text := written;
    END IF;
  END IF;
  NEW.amended_at := clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_amendment"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_amendment" BEFORE INSERT ON "encounter_amendment" FOR EACH ROW EXECUTE FUNCTION "check_amendment"();
