CREATE TABLE "appointment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"patient_id" uuid,
	"appointment_type_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'unconfirmed' NOT NULL,
	"reason" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "appointment_status_check" CHECK ("status" in ('unconfirmed', 'confirmed', 'waiting', 'in_progress', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "appointment_ends_check" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
CREATE TABLE "appointment_type" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name_az" text NOT NULL,
	"name_ru" text NOT NULL,
	"name_en" text NOT NULL UNIQUE,
	"duration_min" integer NOT NULL,
	"required_resource_kinds" text[] NOT NULL,
	"category" integer,
	"house_call" boolean DEFAULT false NOT NULL,
	"needs_patient" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "appointment_type_duration_check" CHECK ("duration_min" between 1 and 1440),
	CONSTRAINT "appointment_type_resource_kinds_check" CHECK (cardinality("required_resource_kinds") > 0 and "required_resource_kinds" <@ array['room', 'cage', 'table', 'provider']),
	CONSTRAINT "appointment_type_category_check" CHECK ("category" between 1 and 4),
	CONSTRAINT "appointment_type_house_call_check" CHECK (not "house_call" or "required_resource_kinds" = array['provider'])
);
--> statement-breakpoint
CREATE TABLE "arrival" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"patient_id" uuid,
	"appointment_id" uuid,
	"assigned_to_id" uuid,
	"arrived_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"priority" integer NOT NULL,
	"reason" text,
	"status" text DEFAULT 'waiting' NOT NULL,
	"called_at" timestamp with time zone,
	"called_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "arrival_kind_check" CHECK ("kind" in ('booked', 'walk_in', 'emergency')),
	CONSTRAINT "arrival_status_check" CHECK ("status" in ('waiting', 'in_room', 'done', 'left')),
	CONSTRAINT "arrival_appointment_check" CHECK (("kind" = 'booked') = ("appointment_id" is not null)),
	CONSTRAINT "arrival_reason_check" CHECK ("appointment_id" is null or "reason" is null),
	CONSTRAINT "arrival_called_check" CHECK (("called_at" is null) = ("called_by" is null) and ("status" not in ('in_room', 'done') or "called_at" is not null) and ("status" <> 'waiting' or "called_at" is null))
);
--> statement-breakpoint
CREATE TABLE "resource" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"location_id" uuid,
	"kind" text NOT NULL,
	"name" text,
	"staff_member_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "resource_kind_check" CHECK ("kind" in ('room', 'cage', 'table', 'provider')),
	CONSTRAINT "resource_provider_check" CHECK (case when "kind" = 'provider' then "staff_member_id" is not null and "location_id" is null and "name" is null else "staff_member_id" is null and "location_id" is not null and coalesce("name", '') ~ '\S' end)
);
--> statement-breakpoint
CREATE TABLE "resource_booking" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"resource_id" uuid NOT NULL,
	"period" tstzrange NOT NULL,
	"claimant_kind" text NOT NULL,
	"claimant_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "resource_booking_claimant_kind_check" CHECK ("claimant_kind" in ('appointment', 'admission', 'boarding_stay')),
	CONSTRAINT "resource_booking_status_check" CHECK ("status" in ('active', 'cancelled')),
	CONSTRAINT "resource_booking_period_check" CHECK (not isempty("period"))
);
--> statement-breakpoint
ALTER TABLE "clinical_observation" ADD COLUMN "arrival_id" uuid;--> statement-breakpoint
ALTER TABLE "encounter" ADD COLUMN "arrival_id" uuid;--> statement-breakpoint
ALTER TABLE "encounter" ADD COLUMN "appointment_id" uuid;--> statement-breakpoint
CREATE INDEX "clinical_observation_arrival_idx" ON "clinical_observation" ("arrival_id");--> statement-breakpoint
CREATE INDEX "encounter_arrival_idx" ON "encounter" ("arrival_id");--> statement-breakpoint
CREATE INDEX "encounter_appointment_idx" ON "encounter" ("appointment_id");--> statement-breakpoint
CREATE INDEX "appointment_location_starts_idx" ON "appointment" ("location_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointment_client_idx" ON "appointment" ("client_id");--> statement-breakpoint
CREATE INDEX "appointment_patient_idx" ON "appointment" ("patient_id");--> statement-breakpoint
CREATE INDEX "appointment_type_idx" ON "appointment" ("appointment_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_id_patient_idx" ON "appointment" ("id","patient_id");--> statement-breakpoint
CREATE INDEX "arrival_location_arrived_idx" ON "arrival" ("location_id","arrived_at");--> statement-breakpoint
CREATE INDEX "arrival_client_idx" ON "arrival" ("client_id");--> statement-breakpoint
CREATE INDEX "arrival_patient_idx" ON "arrival" ("patient_id");--> statement-breakpoint
CREATE INDEX "arrival_assigned_to_idx" ON "arrival" ("assigned_to_id");--> statement-breakpoint
CREATE INDEX "arrival_called_by_idx" ON "arrival" ("called_by");--> statement-breakpoint
CREATE INDEX "arrival_appointment_idx" ON "arrival" ("appointment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "arrival_appointment_once_idx" ON "arrival" ("appointment_id") WHERE "status" <> 'left';--> statement-breakpoint
CREATE UNIQUE INDEX "arrival_id_patient_idx" ON "arrival" ("id","patient_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resource_staff_member_idx" ON "resource" ("staff_member_id");--> statement-breakpoint
CREATE INDEX "resource_location_idx" ON "resource" ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resource_room_name_idx" ON "resource" ("location_id",lower("name")) WHERE "kind" = 'room';--> statement-breakpoint
CREATE INDEX "resource_booking_resource_idx" ON "resource_booking" ("resource_id");--> statement-breakpoint
CREATE INDEX "resource_booking_claimant_idx" ON "resource_booking" ("claimant_id");--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_appointment_type_id_appointment_type_id_fkey" FOREIGN KEY ("appointment_type_id") REFERENCES "appointment_type"("id");--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "appointment_type" ADD CONSTRAINT "appointment_type_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "appointment_type" ADD CONSTRAINT "appointment_type_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "arrival" ADD CONSTRAINT "arrival_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "arrival" ADD CONSTRAINT "arrival_assigned_to_id_staff_member_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "arrival" ADD CONSTRAINT "arrival_called_by_staff_member_id_fkey" FOREIGN KEY ("called_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "arrival" ADD CONSTRAINT "arrival_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "arrival" ADD CONSTRAINT "arrival_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "resource" ADD CONSTRAINT "resource_location_id_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id");--> statement-breakpoint
ALTER TABLE "resource" ADD CONSTRAINT "resource_staff_member_id_staff_member_id_fkey" FOREIGN KEY ("staff_member_id") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "resource" ADD CONSTRAINT "resource_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "resource" ADD CONSTRAINT "resource_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_resource_id_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resource"("id");--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_created_by_staff_member_id_fkey" FOREIGN KEY ("created_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_updated_by_staff_member_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "staff_member"("id");--> statement-breakpoint
ALTER TABLE "clinical_observation" ADD CONSTRAINT "clinical_observation_taken_check" CHECK ("encounter_id" is null or "arrival_id" is null);
--> statement-breakpoint
-- Hand written from here (docs/database.md, "Migrations"): bookings and the Queue (#80, #81; spec #79; ADR 0015).
-- The Client and Patient modules' tables, and this module's as the Clinical Record names them; a visit, an arrival and a
-- weight carry their patient with what they come from, so none is somebody else's.
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_client_id_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "client"("id"), ADD CONSTRAINT "appointment_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id");
--> statement-breakpoint
ALTER TABLE "arrival" ADD CONSTRAINT "arrival_client_id_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "client"("id"), ADD CONSTRAINT "arrival_patient_id_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id"), ADD CONSTRAINT "arrival_appointment_id_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointment"("id"), ADD CONSTRAINT "arrival_appointment_patient_fkey" FOREIGN KEY ("appointment_id", "patient_id") REFERENCES "appointment"("id", "patient_id");
--> statement-breakpoint
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_arrival_patient_fkey" FOREIGN KEY ("arrival_id", "patient_id") REFERENCES "arrival"("id", "patient_id"), ADD CONSTRAINT "encounter_appointment_patient_fkey" FOREIGN KEY ("appointment_id", "patient_id") REFERENCES "appointment"("id", "patient_id");
--> statement-breakpoint
ALTER TABLE "clinical_observation" ADD CONSTRAINT "clinical_observation_arrival_patient_fkey" FOREIGN KEY ("arrival_id", "patient_id") REFERENCES "arrival"("id", "patient_id");
--> statement-breakpoint
-- RS-1: one resource is claimed once at a time, whoever claims it and wherever. Half open, so one appointment starts as
-- another ends. btree_gist (in ext, on the migration's search_path) gives the uuid equality its gist operator class.
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_overlap" EXCLUDE USING gist ("resource_id" WITH =, "period" WITH &&) WHERE ("status" = 'active');
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "resource" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "resource" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "appointment_type" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "appointment_type" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "appointment" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "appointment" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "resource_booking" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "resource_booking" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
CREATE TRIGGER "set_updated_at" BEFORE INSERT OR UPDATE ON "arrival" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
--> statement-breakpoint
CREATE TRIGGER "audit_row" AFTER INSERT OR UPDATE OR DELETE ON "arrival" FOR EACH ROW EXECUTE FUNCTION "audit_row"();
--> statement-breakpoint
-- A status is followed only by those its list names, each written "from>to" (spec 0002, "State machines"; ADR 0015).
CREATE FUNCTION "check_move"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
BEGIN
  IF (OLD.status || '>' || NEW.status = ANY (TG_ARGV)) IS NOT TRUE THEN
    RAISE EXCEPTION USING
      MESSAGE = format('vetora.wrong_move: %s is %s and cannot become %s', TG_TABLE_NAME, OLD.status, NEW.status),
      ERRCODE = 'VT025';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "check_move"() FROM PUBLIC;
--> statement-breakpoint
-- Back to confirmed: the arrival was taken back, or a house call's draft visit cancelled. Straight to in progress: a house
-- call, which nobody arrives for.
CREATE TRIGGER "check_move" BEFORE UPDATE ON "appointment" FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION "check_move"('unconfirmed>confirmed', 'unconfirmed>waiting', 'unconfirmed>in_progress', 'unconfirmed>cancelled', 'unconfirmed>no_show', 'confirmed>waiting', 'confirmed>in_progress', 'confirmed>cancelled', 'confirmed>no_show', 'waiting>confirmed', 'waiting>in_progress', 'in_progress>waiting', 'in_progress>confirmed', 'in_progress>completed');
--> statement-breakpoint
-- Once somebody is here, or it is over, an appointment keeps its time and its type: no list allows the change.
CREATE TRIGGER "check_plan" BEFORE UPDATE ON "appointment" FOR EACH ROW WHEN (OLD."status" NOT IN ('unconfirmed', 'confirmed') AND (OLD."starts_at", OLD."ends_at", OLD."appointment_type_id") IS DISTINCT FROM (NEW."starts_at", NEW."ends_at", NEW."appointment_type_id")) EXECUTE FUNCTION "check_move"();
--> statement-breakpoint
CREATE TRIGGER "check_move" BEFORE UPDATE ON "arrival" FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION "check_move"('waiting>in_room', 'waiting>left', 'in_room>done', 'in_room>waiting', 'in_room>left');
--> statement-breakpoint
CREATE TRIGGER "check_move" BEFORE UPDATE ON "resource_booking" FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status") EXECUTE FUNCTION "check_move"('active>cancelled');
--> statement-breakpoint
-- RS-2: an open appointment lasts what its type lasts and claims one resource of each kind the type asks for, for
-- exactly its time, at its own location; one cancelled or missed claims nothing. Read when the appointment is written,
-- moved or closed and when its claims change, so a type changed later leaves what is booked alone.
CREATE FUNCTION "assert_booking"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  closed boolean;
  has_patient boolean;
  lasts boolean;
  claims integer;
  claimed boolean;
BEGIN
  EXECUTE format(
    'select a.status in (''cancelled'', ''no_show''),
            a.patient_id is not null or not t.needs_patient,
            a.ends_at - a.starts_at = make_interval(mins => t.duration_min),
            c.claims,
            c.fits and c.kinds = (select array_agg(k order by k) from unnest(t.required_resource_kinds) k)
     from %1$I.appointment a
     join %1$I.appointment_type t on t.id = a.appointment_type_id,
     lateral (select count(*)::integer as claims,
                     bool_and(b.period = tstzrange(a.starts_at, a.ends_at) and coalesce(r.location_id, a.location_id) = a.location_id) as fits,
                     array_agg(r.kind order by r.kind) as kinds
              from %1$I.resource_booking b join %1$I.resource r on r.id = b.resource_id
              where b.claimant_kind = ''appointment'' and b.claimant_id = a.id and b.status = ''active'') c
     where a.id = $1',
    TG_TABLE_SCHEMA
  ) INTO closed, has_patient, lasts, claims, claimed USING target;
  IF closed IS NULL THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_booking: appointment', ERRCODE = 'VT005';
  END IF;
  IF closed THEN
    IF claims > 0 THEN
      RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_booking: resource_booking', ERRCODE = 'VT005';
    END IF;
    RETURN NULL;
  END IF;
  IF has_patient IS NOT TRUE THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_booking: patient', ERRCODE = 'VT005';
  END IF;
  IF lasts IS NOT TRUE THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_booking: appointment_type', ERRCODE = 'VT005';
  END IF;
  IF claimed IS NOT TRUE THEN
    RAISE EXCEPTION USING MESSAGE = 'vetora.incomplete_booking: resource_booking', ERRCODE = 'VT005';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "assert_booking"() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_booking" AFTER INSERT ON "appointment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assert_booking"('id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_booking_moved" AFTER UPDATE ON "appointment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."status" IN ('cancelled', 'no_show') OR (OLD."starts_at", OLD."ends_at", OLD."appointment_type_id", OLD."location_id", OLD."patient_id") IS DISTINCT FROM (NEW."starts_at", NEW."ends_at", NEW."appointment_type_id", NEW."location_id", NEW."patient_id")) EXECUTE FUNCTION "assert_booking"('id');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "assert_booking" AFTER INSERT OR UPDATE ON "resource_booking" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."claimant_kind" = 'appointment') EXECUTE FUNCTION "assert_booking"('claimant_id');
--> statement-breakpoint
-- A weight is taken of somebody who is here: none once they were seen or left, as on a completed visit (CR-1).
CREATE TRIGGER "lock_parent_arrival" BEFORE INSERT ON "clinical_observation" FOR EACH ROW WHEN (NEW."arrival_id" IS NOT NULL) EXECUTE FUNCTION "lock_parent"('arrival', 'arrival_id', 'status', 'done,left');
--> statement-breakpoint
-- Live updates (spec 0001): what changed, by a page's topic, to whoever listens for this schema when the transaction
-- commits. Never an id, a name or a value.
CREATE FUNCTION "tell_change"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_notify('vetora_changes', TG_TABLE_SCHEMA || ' ' || TG_ARGV[0]);
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "tell_change"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "appointment" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('schedule');
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "arrival" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('schedule');
--> statement-breakpoint
-- A weight taken while they wait is shown in the Queue.
CREATE TRIGGER "tell_change" AFTER INSERT ON "clinical_observation" FOR EACH ROW WHEN (NEW."arrival_id" IS NOT NULL) EXECUTE FUNCTION "tell_change"('schedule');
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "resource" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('schedule');
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "appointment_type" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('schedule');
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "encounter" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('visits');
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "invoice" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('visits');
--> statement-breakpoint
CREATE TRIGGER "tell_change" AFTER INSERT OR UPDATE ON "payment_allocation" FOR EACH STATEMENT EXECUTE FUNCTION "tell_change"('visits');
--> statement-breakpoint
-- The types every clinic starts with (RS-2), written once; the manager changes their length, their room and whether they
-- are offered. Audited as this migration, as species_seed is.
select set_config('app.migration', '20261227052753_scheduling', true);
--> statement-breakpoint
INSERT INTO "appointment_type" ("name_az", "name_ru", "name_en", "duration_min", "required_resource_kinds", "category", "house_call", "sort") VALUES
  ('Konsultasiya', 'Консультация', 'Consultation', 30, '{provider,room}', 1, false, 1),
  ('Təkrar qəbul', 'Повторный приём', 'Follow-up visit', 15, '{provider,room}', 1, false, 2),
  ('Peyvənd', 'Вакцинация', 'Vaccination', 15, '{provider,room}', 2, false, 3),
  ('Prosedur', 'Процедура', 'Procedure', 60, '{provider,room}', 3, false, 4),
  ('Cərrahi əməliyyat', 'Операция', 'Surgery', 120, '{provider,room}', 4, false, 5),
  ('Evə çağırış', 'Вызов на дом', 'House call', 60, '{provider}', null, true, 6)
ON CONFLICT ("name_en") DO NOTHING;
--> statement-breakpoint
-- The first room of each location that existed; provisioning adds a new practice's (seedPractice()).
INSERT INTO "resource" ("location_id", "kind", "name") SELECT "id", 'room', '1' FROM "location";
