CREATE TABLE "prescription" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"encounter_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"prescriber_id" uuid NOT NULL,
	"care_relationship_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"issued_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "prescription_status_check" CHECK ("status" in ('draft', 'issued', 'cancelled')),
	CONSTRAINT "prescription_issued_check" CHECK (("issued_at" is null) = ("care_relationship_id" is null) and case "status" when 'draft' then "issued_at" is null when 'issued' then "issued_at" is not null else true end),
	CONSTRAINT "prescription_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" is not null)),
	CONSTRAINT "prescription_cancel_reason_check" CHECK (("status" = 'cancelled' and "issued_at" is not null) = (coalesce("cancel_reason", '') ~ '\S'))
);
--> statement-breakpoint
CREATE TABLE "prescription_line" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"prescription_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"dose_amount" numeric,
	"dose_unit" text NOT NULL,
	"route" text,
	"frequency" text,
	"duration_days" integer,
	"quantity" numeric NOT NULL,
	"instructions" text,
	"dispense_at_clinic" boolean NOT NULL,
	"removed_at" timestamp with time zone,
	"sort" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "prescription_line_dose_check" CHECK ("dose_amount" is null or "dose_amount" > 0),
	CONSTRAINT "prescription_line_dose_unit_check" CHECK ("dose_unit" in ('ml', 'tablet', 'piece', 'gram', 'ampoule')),
	CONSTRAINT "prescription_line_route_check" CHECK ("route" is null or "route" in ('oral', 'subcutaneous', 'intramuscular', 'intravenous', 'topical', 'eye', 'ear')),
	CONSTRAINT "prescription_line_frequency_check" CHECK ("frequency" is null or "frequency" in ('once', 'once_a_day', 'twice_a_day', 'three_times_a_day', 'four_times_a_day', 'every_other_day', 'weekly')),
	CONSTRAINT "prescription_line_duration_check" CHECK ("duration_days" is null or "duration_days" > 0),
	CONSTRAINT "prescription_line_quantity_check" CHECK ("quantity" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "prescription_encounter_draft_idx" ON "prescription" ("encounter_id") WHERE "status" = 'draft';--> statement-breakpoint
CREATE INDEX "prescription_encounter_idx" ON "prescription" ("encounter_id");--> statement-breakpoint
CREATE INDEX "prescription_patient_idx" ON "prescription" ("patient_id");--> statement-breakpoint
CREATE INDEX "prescription_prescriber_idx" ON "prescription" ("prescriber_id");--> statement-breakpoint
CREATE INDEX "prescription_care_relationship_idx" ON "prescription" ("care_relationship_id");--> statement-breakpoint
CREATE INDEX "prescription_line_prescription_idx" ON "prescription_line" ("prescription_id");--> statement-breakpoint
CREATE INDEX "prescription_line_product_idx" ON "prescription_line" ("product_id");--> statement-breakpoint
ALTER TABLE "prescription" ADD CONSTRAINT "prescription_prescriber_id_staff_member_id_fkey" FOREIGN KEY ("prescriber_id") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "prescription" ADD CONSTRAINT "prescription_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "prescription" ADD CONSTRAINT "prescription_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "prescription_line" ADD CONSTRAINT "prescription_line_prescription_id_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "prescription"("id");--> statement-breakpoint
ALTER TABLE "prescription_line" ADD CONSTRAINT "prescription_line_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "prescription_line" ADD CONSTRAINT "prescription_line_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
-- Hand written from here; drizzle-kit models tables, not cross module keys or triggers (docs/database.md,
-- "Migrations"). The Clinical Record and Inventory modules' tables are plain uuids in the Prescription & Dispensing
-- module's schema.ts, their keys here (src/modules/README.md). The visit and the patient are one key, so a
-- prescription is always for its visit's patient (spec #41, "Schema").
ALTER TABLE "prescription" ADD CONSTRAINT "prescription_encounter_patient_fkey" FOREIGN KEY ("encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
ALTER TABLE "prescription" ADD CONSTRAINT "prescription_care_relationship_id_care_relationship_id_fkey" FOREIGN KEY ("care_relationship_id") REFERENCES "care_relationship"("id");
--> statement-breakpoint
ALTER TABLE "prescription_line" ADD CONSTRAINT "prescription_line_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");
--> statement-breakpoint
-- The two shared triggers on every new table (docs/database.md, "Tables and the registry"), or the grants pass refuses
-- the schema.
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "prescription" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "prescription" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "prescription_line" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "prescription_line" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- The frozen by status class (table-classes.ts), in two steps (spec 0002: "Frozen when issued; cancel is the one later
-- change"): an issued prescription may change its status and say when and why it was cancelled, which
-- issue_prescription() holds to the move to cancelled; a cancelled one never changes.
CREATE TRIGGER "freeze_record" BEFORE UPDATE OR DELETE ON "prescription" FOR EACH ROW EXECUTE FUNCTION "freeze_record"('status', 'issued', 'status, cancelled_at, cancel_reason');
--> statement-breakpoint
CREATE TRIGGER "freeze_record_cancelled" BEFORE UPDATE OR DELETE ON "prescription" FOR EACH ROW EXECUTE FUNCTION "freeze_record"('status', 'cancelled', '');
--> statement-breakpoint
-- A prescription is written on a draft visit or a completed one, never on a cancelled one (spec #41, "Prescription
-- behaviour"): the insert locks its visit, so none slips in beside a Cancel visit. The insert alone: a later change
-- leaves the visit unlocked, since Cancel visit locks the visit first and its prescriptions after.
CREATE TRIGGER "lock_parent" BEFORE INSERT ON "prescription" FOR EACH ROW EXECUTE FUNCTION "lock_parent"('encounter', 'encounter_id', 'status', 'discarded');
--> statement-breakpoint
-- A prescription's lines freeze with it: a line added, changed or removed once it is issued or cancelled is refused
-- with vetora.frozen_record, and one written during the issue waits for its lock and is refused then. While it is a
-- draft, a line's product and unit stay as inserted, its directions change, and it is removed once (ADR 0010).
CREATE TRIGGER "lock_parent" BEFORE INSERT OR UPDATE OR DELETE ON "prescription_line" FOR EACH ROW EXECUTE FUNCTION "lock_parent"('prescription', 'prescription_id', 'status', 'issued, cancelled');
--> statement-breakpoint
CREATE TRIGGER "set_once" BEFORE UPDATE ON "prescription_line" FOR EACH ROW EXECUTE FUNCTION "set_once"('removed_at', 'free:dose_amount', 'free:route', 'free:frequency', 'free:duration_days', 'free:quantity', 'free:instructions', 'free:dispense_at_clinic', 'free:sort');
--> statement-breakpoint
-- The issue trigger (spec 0002, "Data model sketch": prescription; "Key invariants"), BEFORE INSERT OR UPDATE on
-- prescription, when it becomes issued: on the move to that status, or once issued_at says it was, so one cancelled in
-- the same statement, or inserted cancelled, meets the same rules. Its visit is not discarded (vetora.frozen_record),
-- read FOR SHARE, so a discard waits or is seen, for a draft left behind on one; a caller locks the visit first, as
-- Cancel visit does (renewVisitCareRelationship()). The prescriber is the transaction's actor and an active staff member holding
-- the veterinarian role (RX-2, vetora.not_veterinarian VT006); care_relationship_id is the patient's relationship,
-- open and established by issued_at and lapsing after it, with that veterinarian or, while
-- practice_settings.delegation_enabled, any veterinarian of the practice (CR-4, AC-14, vetora.no_care_relationship
-- VT007), read FOR SHARE so it cannot end beside the issue; and at least one line is not removed
-- (vetora.prescription_line_required VT012), counted under the row's lock, which a line's lock_parent() waits for. The
-- prescriber's and the relationship's are finalise_encounter()'s rules for a visit. An issued prescription leaves that status only for
-- cancelled (vetora.frozen_record VT003). A migrator session, which has no actor, skips the actor comparison and
-- nothing else.
CREATE FUNCTION "issue_prescription"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid;
  prescriber_roles text[];
  prescriber_active boolean;
  delegation boolean;
  rel_patient uuid;
  rel_vet uuid;
  rel_vet_roles text[];
  rel_established timestamptz;
  rel_lapses timestamptz;
  rel_ended timestamptz;
  live_lines bigint;
  visit_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'issued' THEN
    IF NEW.status NOT IN ('issued', 'cancelled') THEN
      RAISE EXCEPTION USING
        MESSAGE = 'vetora.frozen_record: prescription is issued and may only be cancelled',
        ERRCODE = 'VT003';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> 'issued' AND NEW.issued_at IS NULL THEN
    RETURN NEW;
  END IF;
  EXECUTE format('select status from %I.encounter where id = $1 for share', TG_TABLE_SCHEMA)
    INTO visit_status USING NEW.encounter_id;
  IF visit_status = 'discarded' THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.frozen_record: encounter is discarded and its prescription cannot be issued',
      ERRCODE = 'VT003';
  END IF;
  EXECUTE format('select %I.current_actor()', TG_TABLE_SCHEMA) INTO actor;
  EXECUTE format('select roles, active from %I.staff_member where id = $1', TG_TABLE_SCHEMA)
    INTO prescriber_roles, prescriber_active USING NEW.prescriber_id;
  IF (actor IS NOT NULL AND NEW.prescriber_id IS DISTINCT FROM actor)
    OR NOT coalesce('veterinarian' = ANY (prescriber_roles) AND prescriber_active, false) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.not_veterinarian: prescription.prescriber_id is not the acting veterinarian',
      ERRCODE = 'VT006';
  END IF;
  EXECUTE format('select delegation_enabled from %I.practice_settings', TG_TABLE_SCHEMA) INTO delegation;
  EXECUTE format(
    'select c.patient_id, c.veterinarian_id, s.roles, c.established_at, c.lapses_at, c.ended_at
     from %1$I.care_relationship c join %1$I.staff_member s on s.id = c.veterinarian_id
     where c.id = $1 for share of c',
    TG_TABLE_SCHEMA
  ) INTO rel_patient, rel_vet, rel_vet_roles, rel_established, rel_lapses, rel_ended USING NEW.care_relationship_id;
  IF NOT coalesce(
    rel_patient = NEW.patient_id
      AND rel_ended IS NULL
      AND rel_established <= NEW.issued_at
      AND rel_lapses > NEW.issued_at
      AND (rel_vet = NEW.prescriber_id OR (coalesce(delegation, false) AND 'veterinarian' = ANY (rel_vet_roles))),
    false
  ) THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.no_care_relationship: prescription.care_relationship_id is not current for the patient and veterinarian',
      ERRCODE = 'VT007';
  END IF;
  EXECUTE format('select count(*) from %I.prescription_line where prescription_id = $1 and removed_at is null', TG_TABLE_SCHEMA)
    INTO live_lines USING NEW.id;
  IF live_lines = 0 THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.prescription_line_required: prescription has no line',
      ERRCODE = 'VT012';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "issue_prescription"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "issue_prescription" BEFORE INSERT OR UPDATE ON "prescription" FOR EACH ROW EXECUTE FUNCTION "issue_prescription"();
--> statement-breakpoint
-- A visit keeps what was prescribed on it (RX-2; spec #41, "What the database refuses"), BEFORE UPDATE on encounter, on
-- the move to discarded: refused with vetora.visit_has_medicines (VT013) while an issued prescription stands. Spec
-- 0002's "any prescription" is read here as one that is issued: a draft goes with the visit, and one issued and then
-- cancelled does not block it. Every prescription of the visit not yet cancelled is read FOR SHARE, so an issue under
-- way finishes first and is then seen. The dispense and administration tickets add their events to the check.
CREATE FUNCTION "refuse_discard_with_medicines"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  prescribed boolean;
BEGIN
  IF NEW.status <> 'discarded' OR OLD.status = 'discarded' THEN
    RETURN NEW;
  END IF;
  EXECUTE format(
    'select coalesce(bool_or(p.status = ''issued''), false) from (
       select status from %I.prescription where encounter_id = $1 and status <> ''cancelled'' for share
     ) p',
    TG_TABLE_SCHEMA
  ) INTO prescribed USING NEW.id;
  IF prescribed THEN
    RAISE EXCEPTION USING
      MESSAGE = 'vetora.visit_has_medicines: encounter has an issued prescription',
      ERRCODE = 'VT013';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "refuse_discard_with_medicines"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "refuse_discard_with_medicines" BEFORE UPDATE ON "encounter" FOR EACH ROW EXECUTE FUNCTION "refuse_discard_with_medicines"();
