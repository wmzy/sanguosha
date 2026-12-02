CREATE TABLE "game_results" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"room_id" text NOT NULL,
	"room_name" text NOT NULL,
	"seat" integer NOT NULL,
	"identity" text,
	"character" text NOT NULL,
	"winner" boolean NOT NULL,
	"played_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "game_results" ADD CONSTRAINT "game_results_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "game_results_user_played_idx" ON "game_results" USING btree ("user_id","played_at");