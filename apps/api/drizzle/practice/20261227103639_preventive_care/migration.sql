CREATE TABLE "due_item" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"patient_id" uuid NOT NULL,
	"protocol_id" uuid,
	"record_id" uuid,
	"source_encounter_id" uuid,
	"reason" text,
	"due_on" date NOT NULL,
	"status" text DEFAULT 'due' NOT NULL,
	"appointment_id" uuid,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "due_item_status_check" CHECK ("status" in ('due', 'contacted', 'booked', 'declined', 'done', 'cancelled')),
	CONSTRAINT "due_item_source_check" CHECK (("protocol_id" is null) = ("record_id" is null) and ("protocol_id" is null) = ("source_encounter_id" is not null)),
	CONSTRAINT "due_item_reason_check" CHECK ("reason" is null or "source_encounter_id" is not null),
	CONSTRAINT "due_item_booked_check" CHECK ("status" <> 'booked' or "appointment_id" is not null),
	CONSTRAINT "due_item_handled_check" CHECK (("handled_by" is null) = ("handled_at" is null))
);
--> statement-breakpoint
CREATE TABLE "preventive_protocol" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"species_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name_az" text,
	"name_ru" text,
	"name_en" text,
	"interval_days" integer NOT NULL,
	"young_until_weeks" integer,
	"young_interval_days" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "preventive_protocol_kind_check" CHECK ("kind" in ('vaccine', 'deworming', 'parasite')),
	CONSTRAINT "preventive_protocol_name_check" CHECK (coalesce("name_az", "name_ru", "name_en") is not null),
	CONSTRAINT "preventive_protocol_interval_check" CHECK ("interval_days" > 0),
	CONSTRAINT "preventive_protocol_young_check" CHECK (("young_until_weeks" is null) = ("young_interval_days" is null) and "young_until_weeks" > 0 and "young_interval_days" > 0)
);
--> statement-breakpoint
CREATE TABLE "preventive_record" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"patient_id" uuid NOT NULL,
	"protocol_id" uuid NOT NULL,
	"encounter_id" uuid,
	"administration_id" uuid,
	"product_id" uuid,
	"product_name" text,
	"batch_number" text,
	"given_on" date NOT NULL,
	"next_due_on" date,
	"recorded_by" uuid NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "preventive_record_given_check" CHECK (num_nonnulls("encounter_id", "administration_id", "product_id") in (0, 3) and ("administration_id" is null or num_nonnulls("product_name", "batch_number") = 0)),
	CONSTRAINT "preventive_record_next_check" CHECK ("next_due_on" > "given_on"),
	CONSTRAINT "preventive_record_removed_check" CHECK (("removed_at" is null) = ("removed_by" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "administration_id_encounter_product_idx" ON "administration" ("id","encounter_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "due_item_open_protocol_idx" ON "due_item" ("patient_id","protocol_id") WHERE "status" in ('due', 'contacted', 'booked');--> statement-breakpoint
CREATE UNIQUE INDEX "due_item_open_recheck_idx" ON "due_item" ("source_encounter_id") WHERE "status" in ('due', 'contacted', 'booked');--> statement-breakpoint
CREATE INDEX "due_item_open_due_on_idx" ON "due_item" ("due_on") WHERE "status" in ('due', 'contacted', 'booked');--> statement-breakpoint
CREATE INDEX "due_item_patient_idx" ON "due_item" ("patient_id");--> statement-breakpoint
CREATE INDEX "due_item_protocol_idx" ON "due_item" ("protocol_id");--> statement-breakpoint
CREATE INDEX "due_item_record_idx" ON "due_item" ("record_id");--> statement-breakpoint
CREATE INDEX "due_item_source_encounter_idx" ON "due_item" ("source_encounter_id");--> statement-breakpoint
CREATE INDEX "due_item_appointment_idx" ON "due_item" ("appointment_id");--> statement-breakpoint
CREATE INDEX "due_item_handled_by_idx" ON "due_item" ("handled_by");--> statement-breakpoint
CREATE INDEX "preventive_protocol_species_idx" ON "preventive_protocol" ("species_id");--> statement-breakpoint
CREATE INDEX "preventive_record_patient_idx" ON "preventive_record" ("patient_id","protocol_id","given_on");--> statement-breakpoint
CREATE INDEX "preventive_record_protocol_idx" ON "preventive_record" ("protocol_id");--> statement-breakpoint
CREATE INDEX "preventive_record_encounter_idx" ON "preventive_record" ("encounter_id");--> statement-breakpoint
CREATE UNIQUE INDEX "preventive_record_administration_idx" ON "preventive_record" ("administration_id") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "preventive_record_product_idx" ON "preventive_record" ("product_id","created_at");--> statement-breakpoint
CREATE INDEX "preventive_record_recorded_by_idx" ON "preventive_record" ("recorded_by");--> statement-breakpoint
CREATE INDEX "preventive_record_removed_by_idx" ON "preventive_record" ("removed_by");--> statement-breakpoint
CREATE UNIQUE INDEX "preventive_record_id_patient_protocol_idx" ON "preventive_record" ("id","patient_id","protocol_id");--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_protocol_id_preventive_protocol_id_fkey" FOREIGN KEY ("protocol_id") REFERENCES "preventive_protocol"("id");--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_handled_by_staff_member_id_fkey" FOREIGN KEY ("handled_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_record_patient_protocol_fkey" FOREIGN KEY ("record_id","patient_id","protocol_id") REFERENCES "preventive_record"("id","patient_id","protocol_id");--> statement-breakpoint
ALTER TABLE "preventive_protocol" ADD CONSTRAINT "preventive_protocol_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "preventive_protocol" ADD CONSTRAINT "preventive_protocol_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_protocol_id_preventive_protocol_id_fkey" FOREIGN KEY ("protocol_id") REFERENCES "preventive_protocol"("id");--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_recorded_by_staff_member_id_fkey" FOREIGN KEY ("recorded_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_removed_by_staff_member_id_fkey" FOREIGN KEY ("removed_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): what is given on a schedule (#91; spec #90; ADR 0017).
-- The keys to the other modules' tables: what a record or a recheck names is the same animal's.
ALTER TABLE "preventive_protocol" ADD CONSTRAINT "preventive_protocol_species_id_species_id_fkey" FOREIGN KEY ("species_id") REFERENCES "species"("id");
--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");
--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_encounter_patient_fkey" FOREIGN KEY ("encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
ALTER TABLE "preventive_record" ADD CONSTRAINT "preventive_record_administration_fkey" FOREIGN KEY ("administration_id", "encounter_id", "product_id") REFERENCES "administration"("id", "encounter_id", "product_id");
--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");
--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_source_encounter_patient_fkey" FOREIGN KEY ("source_encounter_id", "patient_id") REFERENCES "encounter"("id", "patient_id");
--> statement-breakpoint
ALTER TABLE "due_item" ADD CONSTRAINT "due_item_appointment_id_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointment"("id");
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "preventive_protocol" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "preventive_protocol" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "preventive_record" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "preventive_record" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "due_item" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "due_item" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- The due list, live with the Schedule, whose appointments it books.
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "due_item" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('schedule');
--> statement-breakpoint
-- The set once class (table-classes.ts).
CREATE TRIGGER "set_once" BEFORE UPDATE ON "preventive_record" FOR EACH ROW EXECUTE FUNCTION "set_once"('removed_at', 'removed_by');
--> statement-breakpoint
-- The protocols every clinic starts with, for the species it treats (PT-3; docs/research/2026-12-27-grilling-feature-13.md):
-- vaccines yearly, and every three weeks until sixteen weeks of age; worms every three months, and monthly until six
-- months; fleas and ticks monthly. The clinic changes them. Audited as this migration, as species_seed is.
select set_config('app.migration', '20261227103639_preventive_care', true);
--> statement-breakpoint
INSERT INTO "preventive_protocol" ("species_id", "kind", "name_az", "name_ru", "name_en", "interval_days", "young_until_weeks", "young_interval_days")
SELECT s."id", p."kind", p."name_az", p."name_ru", p."name_en", p."interval_days", p."young_until_weeks", p."young_interval_days" FROM (VALUES
  ('dog', 1, 'vaccine', 'Quduzluq', 'Бешенство', 'Rabies', 365, null, null),
  ('dog', 2, 'vaccine', 'Taun, hepatit, parvovirus, leptospiroz', 'Чума, гепатит, парвовирус, лептоспироз', 'Distemper, hepatitis, parvovirus, leptospirosis', 365, 16, 21),
  ('dog', 3, 'deworming', 'Dehelmintizasiya', 'Дегельминтизация', 'Deworming', 90, 26, 30),
  ('dog', 4, 'parasite', 'Birə və gənələr', 'Блохи и клещи', 'Fleas and ticks', 30, null, null),
  ('cat', 1, 'vaccine', 'Quduzluq', 'Бешенство', 'Rabies', 365, null, null),
  ('cat', 2, 'vaccine', 'Panleykopeniya, rinotraxeit, kalisivirus', 'Панлейкопения, ринотрахеит, калицивирус', 'Panleukopenia, rhinotracheitis, calicivirus', 365, 16, 21),
  ('cat', 3, 'deworming', 'Dehelmintizasiya', 'Дегельминтизация', 'Deworming', 90, 26, 30),
  ('cat', 4, 'parasite', 'Birə və gənələr', 'Блохи и клещи', 'Fleas and ticks', 30, null, null)
) AS p("code", "sort", "kind", "name_az", "name_ru", "name_en", "interval_days", "young_until_weeks", "young_interval_days") JOIN "species" s ON s."code" = p."code"
ORDER BY s."sort", p."sort";
