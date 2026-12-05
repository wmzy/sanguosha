ALTER TABLE "game_results" ADD COLUMN "game_mode" text DEFAULT '身份局' NOT NULL;--> statement-breakpoint
ALTER TABLE "game_results" ADD COLUMN "player_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "game_results" ADD COLUMN "bot_count" integer DEFAULT 0 NOT NULL;