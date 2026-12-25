CREATE TABLE "dose_calculation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"prescription_line_id" uuid NOT NULL,
	"weight_observation_id" uuid NOT NULL,
	"weight_kg" numeric(6,3) NOT NULL,
	"species_id" uuid NOT NULL,
	"concentration" numeric NOT NULL,
	"concentration_unit" text NOT NULL,
	"dose_per_kg" numeric NOT NULL,
	"dose_unit" text NOT NULL,
	"result_amount" numeric NOT NULL,
	"result_unit" text NOT NULL,
	"calculated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "dose_calculation_amounts_check" CHECK ("weight_kg" > 0 and "concentration" > 0 and "dose_per_kg" > 0 and "result_amount" > 0),
	CONSTRAINT "dose_calculation_concentration_unit_check" CHECK ("concentration_unit" in ('mcg', 'mg', 'g', 'iu')),
	CONSTRAINT "dose_calculation_dose_unit_check" CHECK ("dose_unit" in ('mcg', 'mg', 'g', 'iu')),
	CONSTRAINT "dose_calculation_result_unit_check" CHECK ("result_unit" in ('ml', 'tablet', 'piece', 'gram', 'ampoule'))
);
--> statement-breakpoint
CREATE INDEX "dose_calculation_line_idx" ON "dose_calculation" ("prescription_line_id","id");--> statement-breakpoint
CREATE INDEX "dose_calculation_weight_idx" ON "dose_calculation" ("weight_observation_id");--> statement-breakpoint
CREATE INDEX "dose_calculation_species_idx" ON "dose_calculation" ("species_id");--> statement-breakpoint
CREATE INDEX "dose_calculation_calculated_by_idx" ON "dose_calculation" ("calculated_by");--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_prescription_line_id_prescription_line_id_fkey" FOREIGN KEY ("prescription_line_id") REFERENCES "prescription_line"("id");--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_calculated_by_staff_member_id_fkey" FOREIGN KEY ("calculated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): the keys to the Clinical Record and Patient modules' tables,
-- plain uuids in the Prescription & Dispensing module's schema.ts, and the triggers.
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_weight_observation_id_clinical_observation_id_fkey" FOREIGN KEY ("weight_observation_id") REFERENCES "clinical_observation"("id");
--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_species_id_species_id_fkey" FOREIGN KEY ("species_id") REFERENCES "species"("id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "dose_calculation" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "dose_calculation" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- The weight a dose rests on (RX-5, PT-2, AC-6; spec #41, "What the database refuses"), BEFORE INSERT on
-- dose_calculation, append only by its grants: the observation is a weight of the prescription's own patient and
-- weight_kg is its exact value (vetora.wrong_dose_weight VT014), so a dose is never explained by another animal's
-- weight or by one nobody measured. The prescription is still a draft and is read FOR SHARE, as a line's lock_parent()
-- reads it (vetora.frozen_record VT003): the calculation in force freezes with the line.
CREATE FUNCTION "check_dose_weight"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  line_patient uuid;
  prescription_status text;
  observed record;
BEGIN
  EXECUTE format(
    'select p.patient_id, p.status from %1$I.prescription_line l join %1$I.prescription p on p.id = l.prescription_id
     where l.id = $1 for share of p',
    TG_TABLE_SCHEMA
  ) INTO line_patient, prescription_status USING NEW.prescription_line_id;
  IF prescription_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION USING
      MESSAGE = format(
        'vetora.frozen_record: prescription is %s and dose_calculation cannot change',
        coalesce(prescription_status, 'missing')
      ),
      ERRCODE = 'VT003';
  END IF;
  EXECUTE format('select patient_id, kind, value from %I.clinical_observation where id = $1', TG_TABLE_SCHEMA)
    INTO observed USING NEW.weight_observation_id;
  IF NOT coalesce(
    observed.kind = 'weight' AND observed.patient_id = line_patient AND observed.value = NEW.weight_kg,
    false
  ) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.wrong_dose_weight: dose_calculation does not carry a weight of the patient',
      ERRCODE = 'VT014';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_dose_weight"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "check_dose_weight" BEFORE INSERT ON "dose_calculation" FOR EACH ROW EXECUTE FUNCTION "check_dose_weight"();
