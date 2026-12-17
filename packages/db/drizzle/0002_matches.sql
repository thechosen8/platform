CREATE TABLE "match_leaves" (
	"match_id" text NOT NULL,
	"seat" smallint NOT NULL,
	"how" text NOT NULL,
	"step" integer NOT NULL,
	"left_at" timestamp with time zone NOT NULL,
	"acted" boolean NOT NULL,
	CONSTRAINT "match_leaves_match_id_seat_pk" PRIMARY KEY("match_id","seat"),
	CONSTRAINT "match_leaves_seat_range" CHECK ("match_leaves"."seat" BETWEEN 0 AND 7),
	CONSTRAINT "match_leaves_how_known" CHECK ("match_leaves"."how" IN ('resigned', 'forfeited', 'noShow')),
	CONSTRAINT "match_leaves_step_not_negative" CHECK ("match_leaves"."step" >= 0)
);
--> statement-breakpoint
CREATE TABLE "match_seats" (
	"match_id" text NOT NULL,
	"seat" smallint NOT NULL,
	"user_id" text,
	"bot_id" text,
	"team" smallint,
	"joined_at" timestamp with time zone,
	"controller_final" text,
	"left_how" text,
	"left_at_step" integer,
	"missed_total" integer DEFAULT 0 NOT NULL,
	"placement" smallint,
	CONSTRAINT "match_seats_match_id_seat_pk" PRIMARY KEY("match_id","seat"),
	CONSTRAINT "match_seats_seat_range" CHECK ("match_seats"."seat" BETWEEN 0 AND 7),
	CONSTRAINT "match_seats_one_occupant" CHECK (num_nonnulls("match_seats"."user_id", "match_seats"."bot_id") <= 1),
	CONSTRAINT "match_seats_controller_final_known" CHECK ("match_seats"."controller_final" IN ('human', 'autopilot', 'bot')),
	CONSTRAINT "match_seats_left_how_known" CHECK ("match_seats"."left_how" IN ('resigned', 'forfeited', 'noShow'))
);
--> statement-breakpoint
CREATE TABLE "match_snapshots" (
	"match_id" text NOT NULL,
	"step" integer NOT NULL,
	"host_state" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "match_snapshots_match_id_step_pk" PRIMARY KEY("match_id","step"),
	CONSTRAINT "match_snapshots_step_not_negative" CHECK ("match_snapshots"."step" >= 0)
);
--> statement-breakpoint
CREATE TABLE "match_steps" (
	"match_id" text NOT NULL,
	"step" integer NOT NULL,
	"batch" jsonb NOT NULL,
	"seats" jsonb NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "match_steps_match_id_step_pk" PRIMARY KEY("match_id","step"),
	CONSTRAINT "match_steps_step_from_one" CHECK ("match_steps"."step" >= 1)
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"game_id" text NOT NULL,
	"rules_version" integer NOT NULL,
	"rated" boolean DEFAULT false NOT NULL,
	"options" jsonb NOT NULL,
	"clock" jsonb NOT NULL,
	"seat_count" smallint NOT NULL,
	"seed" text,
	"status" text NOT NULL,
	"room_code" text,
	"host_user_id" text,
	"spectators_allowed" boolean DEFAULT true NOT NULL,
	"spectator_delay_steps" smallint NOT NULL,
	"removed_user_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"lobby_changed_at" timestamp with time zone NOT NULL,
	"node_id" text,
	"next_deadline_at" timestamp with time zone,
	"step" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"outcome" jsonb,
	"result" jsonb,
	CONSTRAINT "matches_status_known" CHECK ("matches"."status" IN ('waiting', 'countdown', 'running', 'finished', 'aborted')),
	CONSTRAINT "matches_seat_count_range" CHECK ("matches"."seat_count" BETWEEN 2 AND 8),
	CONSTRAINT "matches_seed_format" CHECK ("matches"."seed" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "matches_room_code_format" CHECK ("matches"."room_code" ~ '^[2-9A-HJKMNP-Z]{6}$'),
	CONSTRAINT "matches_step_not_negative" CHECK ("matches"."step" >= 0),
	CONSTRAINT "matches_spectator_delay_steps_not_negative" CHECK ("matches"."spectator_delay_steps" >= 0)
);
--> statement-breakpoint
ALTER TABLE "match_leaves" ADD CONSTRAINT "match_leaves_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_seats" ADD CONSTRAINT "match_seats_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_seats" ADD CONSTRAINT "match_seats_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_snapshots" ADD CONSTRAINT "match_snapshots_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_steps" ADD CONSTRAINT "match_steps_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_host_user_id_user_id_fk" FOREIGN KEY ("host_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "match_seats_match_user_uidx" ON "match_seats" USING btree ("match_id","user_id") WHERE "match_seats"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "matches_open_room_code_uidx" ON "matches" USING btree ("room_code") WHERE "matches"."status" IN ('waiting', 'countdown', 'running');--> statement-breakpoint
CREATE INDEX "matches_next_deadline_at_idx" ON "matches" USING btree ("next_deadline_at");--> statement-breakpoint
-- Written by hand from here on (the generator does not know triggers; see src/schema/matches.ts).
-- Once a match has started (countdown, running or finished), every seat row of it has exactly one
-- of user_id and bot_id (data-model.md, match_seats.bot_id). The rule needs both tables, so it is
-- held from both sides: a match cannot start over an empty seat, and a seat of a started match
-- cannot be emptied or added empty. The seat's side locks the match row (FOR SHARE), so a start
-- and a seat change in two transactions at once cannot each miss the other.
CREATE FUNCTION "match_start_needs_occupied_seats"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."status" IN ('countdown', 'running', 'finished') AND EXISTS (
		SELECT 1 FROM "public"."match_seats"
		WHERE "match_id" = NEW."id" AND num_nonnulls("user_id", "bot_id") <> 1
	) THEN
		RAISE EXCEPTION 'a match cannot be % while one of its seats has neither a user nor a bot', NEW."status"
			USING ERRCODE = 'check_violation', TABLE = 'match_seats', CONSTRAINT = 'match_seats_occupied_once_started';
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "matches_start_needs_occupied_seats"
	AFTER INSERT OR UPDATE OF "id", "status" ON "matches"
	FOR EACH ROW EXECUTE FUNCTION "match_start_needs_occupied_seats"();
--> statement-breakpoint
CREATE FUNCTION "match_seat_occupied_once_started"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	match_status text;
BEGIN
	IF num_nonnulls(NEW."user_id", NEW."bot_id") <> 1 THEN
		SELECT "status" INTO match_status FROM "public"."matches" WHERE "id" = NEW."match_id" FOR SHARE;
		IF match_status IN ('countdown', 'running', 'finished') THEN
			RAISE EXCEPTION 'a seat of a match that is % has exactly one of a user and a bot', match_status
				USING ERRCODE = 'check_violation', TABLE = 'match_seats', CONSTRAINT = 'match_seats_occupied_once_started';
		END IF;
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "match_seats_occupied_once_started"
	AFTER INSERT OR UPDATE OF "match_id", "user_id", "bot_id" ON "match_seats"
	FOR EACH ROW EXECUTE FUNCTION "match_seat_occupied_once_started"();
