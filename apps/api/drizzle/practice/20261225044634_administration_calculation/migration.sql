ALTER TABLE "dose_calculation" ADD COLUMN "administration_id" uuid;--> statement-breakpoint
ALTER TABLE "dose_calculation" ALTER COLUMN "prescription_line_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "dose_calculation_administration_idx" ON "dose_calculation" ("administration_id");--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_administration_id_administration_id_fkey" FOREIGN KEY ("administration_id") REFERENCES "administration"("id");--> statement-breakpoint
ALTER TABLE "dose_calculation" ADD CONSTRAINT "dose_calculation_one_of_check" CHECK (num_nonnulls("prescription_line_id", "administration_id") = 1);--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"). The weight a dose rests on (the dose_calculation migration),
-- now of what was given at a visit too (#47; RX-5, PT-2, AC-6): the weight is one of the visit's own patient, and the
-- calculation is written in the transaction that gives the medicine (vetora.frozen_record VT003), as a line's is while
-- its prescription is a draft: both rows then have that transaction's now(). A row of both or of neither is left to
-- dose_calculation_one_of_check.
CREATE OR REPLACE FUNCTION "check_dose_weight"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  dosed_patient uuid;
  prescription_status text;
  given_now boolean;
  observed record;
BEGIN
  IF num_nonnulls(NEW.prescription_line_id, NEW.administration_id) <> 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.administration_id IS NOT NULL THEN
    EXECUTE format(
      'select e.patient_id, a.status = ''given'' and a.created_at = now()
       from %1$I.administration a join %1$I.encounter e on e.id = a.encounter_id where a.id = $1',
      TG_TABLE_SCHEMA
    ) INTO dosed_patient, given_now USING NEW.administration_id;
    IF given_now IS NOT TRUE THEN
      RAISE EXCEPTION USING
        MESSAGE = 'vetora.frozen_record: administration is not being given now and dose_calculation cannot change',
        ERRCODE = 'VT003';
    END IF;
  ELSE
    EXECUTE format(
      'select p.patient_id, p.status from %1$I.prescription_line l join %1$I.prescription p on p.id = l.prescription_id
       where l.id = $1 for share of p',
      TG_TABLE_SCHEMA
    ) INTO dosed_patient, prescription_status USING NEW.prescription_line_id;
    IF prescription_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION USING
        MESSAGE = format(
          'vetora.frozen_record: prescription is %s and dose_calculation cannot change',
          coalesce(prescription_status, 'missing')
        ),
        ERRCODE = 'VT003';
    END IF;
  END IF;
  EXECUTE format('select patient_id, kind, value from %I.clinical_observation where id = $1', TG_TABLE_SCHEMA)
    INTO observed USING NEW.weight_observation_id;
  IF NOT coalesce(
    observed.kind = 'weight' AND observed.patient_id = dosed_patient AND observed.value = NEW.weight_kg,
    false
  ) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.wrong_dose_weight: dose_calculation does not carry a weight of the patient',
      ERRCODE = 'VT014';
  END IF;
  RETURN NEW;
END
$$;
