ALTER TABLE "job_parts" ADD COLUMN "source_path" text;--> statement-breakpoint
ALTER TABLE "job_parts" ADD COLUMN "pieces" jsonb;--> statement-breakpoint
ALTER TABLE "job_parts" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_parts" ADD COLUMN "split_from" uuid;--> statement-breakpoint
ALTER TABLE "job_parts" ADD CONSTRAINT "job_parts_split_from_job_parts_id_fk" FOREIGN KEY ("split_from") REFERENCES "public"."job_parts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_parts_split_from" ON "job_parts" USING btree ("split_from");