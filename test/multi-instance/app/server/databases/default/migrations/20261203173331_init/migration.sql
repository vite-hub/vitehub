CREATE TABLE "vitehub_agent_chat_stream_chunks" (
	"stream" bigint,
	"position" integer,
	"data" text NOT NULL,
	CONSTRAINT "vitehub_agent_chat_stream_chunks_pk" PRIMARY KEY("stream","position")
);
--> statement-breakpoint
CREATE TABLE "vitehub_agent_chat_streams" (
	"sequence" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vitehub_agent_chat_streams_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"id" text NOT NULL UNIQUE,
	"latest" text NOT NULL,
	"state" text NOT NULL,
	"status" integer DEFAULT 200 NOT NULL,
	"status_text" text DEFAULT '' NOT NULL,
	"headers" text DEFAULT '[]' NOT NULL,
	"has_body" integer DEFAULT 0 NOT NULL,
	"error" text,
	"alive_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vitehub_agent_invocations_observations" (
	"position" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vitehub_agent_invocations_observations_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"invocation_sequence" bigint NOT NULL,
	"name" text NOT NULL,
	"observation" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vitehub_agent_invocations" (
	"sequence" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vitehub_agent_invocations_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"id" text NOT NULL UNIQUE,
	"status" text NOT NULL,
	"agent_name" text NOT NULL,
	"trace_id" text NOT NULL,
	"search" text NOT NULL,
	"summary" text NOT NULL,
	"capability_ids" jsonb NOT NULL,
	"triggered_by" text,
	"updated_at" text NOT NULL,
	"record" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"claim_id" text,
	"claim_token" text,
	"claim_expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" serial PRIMARY KEY,
	"title" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_history_metadata" (
	"workspace" text,
	"key" text,
	"value" json NOT NULL,
	CONSTRAINT "workspace_history_metadata_pkey" PRIMARY KEY("workspace","key")
);
--> statement-breakpoint
CREATE TABLE "workspace_history_objects" (
	"workspace" text,
	"digest" text,
	"size" bigint NOT NULL,
	CONSTRAINT "workspace_history_objects_pkey" PRIMARY KEY("workspace","digest")
);
--> statement-breakpoint
CREATE TABLE "workspace_history_refs" (
	"workspace" text,
	"ref" text,
	"head" text,
	"sequence" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "workspace_history_refs_pkey" PRIMARY KEY("workspace","ref")
);
--> statement-breakpoint
CREATE TABLE "workspace_history_revisions" (
	"workspace" text,
	"id" text,
	"ref" text NOT NULL,
	"parent_id" text,
	"sequence" integer NOT NULL,
	"created_at" text NOT NULL,
	"message" text,
	"metadata" json,
	"files" integer NOT NULL,
	"bytes" bigint NOT NULL,
	"entries" json NOT NULL,
	"file_index" jsonb NOT NULL,
	"committed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "workspace_history_revisions_pkey" PRIMARY KEY("workspace","id")
);
--> statement-breakpoint
CREATE TABLE "workspace_history_workspaces" (
	"workspace" text PRIMARY KEY,
	"deleted" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vitehub_agent_chat_streams_latest" ON "vitehub_agent_chat_streams" ("latest","sequence");--> statement-breakpoint
CREATE INDEX "vitehub_agent_chat_streams_expires_at" ON "vitehub_agent_chat_streams" ("expires_at");--> statement-breakpoint
CREATE INDEX "vitehub_agent_invocations_observations_invocation" ON "vitehub_agent_invocations_observations" ("invocation_sequence","position");--> statement-breakpoint
CREATE INDEX "vitehub_agent_invocations_status_sequence" ON "vitehub_agent_invocations" ("status","sequence" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "vitehub_agent_invocations_status_updated_at" ON "vitehub_agent_invocations" ("status","updated_at");--> statement-breakpoint
CREATE INDEX "vitehub_agent_invocations_agent_name_sequence" ON "vitehub_agent_invocations" ("agent_name","sequence" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workspace_history_timeline" ON "workspace_history_revisions" ("workspace","ref","committed","sequence");--> statement-breakpoint
ALTER TABLE "vitehub_agent_chat_stream_chunks" ADD CONSTRAINT "vitehub_agent_chat_stream_chunks_stream_fk" FOREIGN KEY ("stream") REFERENCES "vitehub_agent_chat_streams"("sequence") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "vitehub_agent_invocations_observations" ADD CONSTRAINT "vitehub_agent_invocations_observations_invocation_fk" FOREIGN KEY ("invocation_sequence") REFERENCES "vitehub_agent_invocations"("sequence") ON DELETE CASCADE;