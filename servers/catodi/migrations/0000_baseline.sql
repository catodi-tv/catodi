-- Hand-written: the full-text configurations the indexes below need (products/video/catalog/schema.ts ftsConfigs);
-- drizzle-kit does not see raw sql in a schema.
CREATE TEXT SEARCH CONFIGURATION "catodi_de" (COPY = pg_catalog.german);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION "catodi_de" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, german_stem;--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION "catodi_it" (COPY = pg_catalog.italian);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION "catodi_it" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, italian_stem;--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION "catodi_en" (COPY = pg_catalog.english);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION "catodi_en" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, english_stem;--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION "catodi_fr" (COPY = pg_catalog.french);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION "catodi_fr" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, french_stem;--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION "catodi_es" (COPY = pg_catalog.spanish);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION "catodi_es" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, spanish_stem;--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION "catodi_simple" (COPY = pg_catalog.simple);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION "catodi_simple" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, simple;--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('viewer', 'manager', 'admin');--> statement-breakpoint
CREATE TYPE "public"."hdr" AS ENUM('sdr', 'hdr10', 'hdr10plus', 'hlg', 'dv');--> statement-breakpoint
CREATE TYPE "public"."stream_kind" AS ENUM('video', 'audio', 'subtitle');--> statement-breakpoint
CREATE TYPE "public"."device_code_state" AS ENUM('pending', 'approved', 'denied');--> statement-breakpoint
CREATE TYPE "public"."identity_kind" AS ENUM('password', 'proxy', 'oidc');--> statement-breakpoint
CREATE TYPE "public"."invite_role" AS ENUM('viewer', 'manager');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('web', 'ios', 'android', 'android-tv', 'webos', 'tizen', 'other');--> statement-breakpoint
CREATE TYPE "public"."job_state" AS ENUM('queued', 'running', 'done', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."approval_state" AS ENUM('pending', 'approved', 'denied', 'used');--> statement-breakpoint
CREATE TYPE "public"."subtitle_mode" AS ENUM('off', 'forced', 'always', 'foreign');--> statement-breakpoint
CREATE TYPE "public"."request_kind" AS ENUM('movie', 'series', 'album', 'track', 'artist');--> statement-breakpoint
CREATE TYPE "public"."request_status" AS ENUM('pending', 'approved', 'processing', 'available', 'declined', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."alias_kind" AS ENUM('original', 'translation', 'alternative', 'file');--> statement-breakpoint
CREATE TYPE "public"."collection_source" AS ENUM('tmdb', 'manual');--> statement-breakpoint
CREATE TYPE "public"."external_source" AS ENUM('tmdb', 'imdb', 'tvdb', 'anilist');--> statement-breakpoint
CREATE TYPE "public"."image_kind" AS ENUM('poster', 'backdrop', 'logo', 'still', 'profile');--> statement-breakpoint
CREATE TYPE "public"."item_kind" AS ENUM('movie', 'episode', 'extra');--> statement-breakpoint
CREATE TYPE "public"."language_via" AS ENUM('tag', 'library');--> statement-breakpoint
CREATE TYPE "public"."title_kind" AS ENUM('movie', 'series');--> statement-breakpoint
CREATE TYPE "public"."list_kind" AS ENUM('watchlist', 'playlist', 'smart');--> statement-breakpoint
CREATE TYPE "public"."marker_kind" AS ENUM('intro', 'credits');--> statement-breakpoint
CREATE TABLE "role_grant" (
	"person_id" text PRIMARY KEY NOT NULL,
	"role" "role" NOT NULL,
	"flags" jsonb NOT NULL,
	"libraries" jsonb,
	"disabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "activity" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"actor" text NOT NULL,
	"subject" text,
	"params" jsonb NOT NULL,
	"ip" text,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bundle_parked" (
	"tbl" text NOT NULL,
	"row" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "duplicate_decision" (
	"a" text NOT NULL,
	"b" text NOT NULL,
	"by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "duplicate_decision_a_b_pk" PRIMARY KEY("a","b"),
	CONSTRAINT "duplicate_decision_order" CHECK ("duplicate_decision"."a" < "duplicate_decision"."b")
);
--> statement-breakpoint
CREATE TABLE "id_key" (
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"id" text NOT NULL,
	CONSTRAINT "id_key_kind_key_pk" PRIMARY KEY("kind","key")
);
--> statement-breakpoint
CREATE TABLE "library" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"language" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "library_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "library_path" (
	"path" text PRIMARY KEY NOT NULL,
	"library_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_file" (
	"id" text PRIMARY KEY NOT NULL,
	"library_id" text NOT NULL,
	"path" text NOT NULL,
	"size" bigint NOT NULL,
	"mtime" timestamp with time zone NOT NULL,
	"dev" bigint NOT NULL,
	"inode" text NOT NULL,
	"fp_quick" text NOT NULL,
	"item_id" text,
	"edition" text,
	"container" text,
	"duration_ms" integer,
	"bitrate_kbps" integer,
	"probed_at" timestamp with time zone,
	"probe_error" text,
	"missing_since" timestamp with time zone,
	"trashed_at" timestamp with time zone,
	"added_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_stream" (
	"file_id" text NOT NULL,
	"index" smallint NOT NULL,
	"kind" "stream_kind" NOT NULL,
	"codec" text NOT NULL,
	"language" text,
	"raw_language" text,
	"title" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"forced" boolean DEFAULT false NOT NULL,
	"hearing_impaired" boolean DEFAULT false NOT NULL,
	"channels" smallint,
	"width" smallint,
	"height" smallint,
	"hdr" "hdr",
	"dv_profile" smallint,
	"bit_depth" smallint,
	"profile" text,
	"level" real,
	"interlaced" boolean DEFAULT false NOT NULL,
	"external_path" text,
	CONSTRAINT "media_stream_file_id_index_pk" PRIMARY KEY("file_id","index")
);
--> statement-breakpoint
CREATE TABLE "device_code" (
	"code" text PRIMARY KEY NOT NULL,
	"poll_hash" text NOT NULL,
	"device_name" text NOT NULL,
	"platform" "platform" NOT NULL,
	"app_version" text NOT NULL,
	"state" "device_code_state" DEFAULT 'pending' NOT NULL,
	"approved_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "device_code_poll_hash_unique" UNIQUE("poll_hash")
);
--> statement-breakpoint
CREATE TABLE "identity" (
	"person_id" text NOT NULL,
	"kind" "identity_kind" NOT NULL,
	"subject" text NOT NULL,
	"issuer" text,
	"email" text,
	"secret" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "invite" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"created_by" text,
	"role" "invite_role" NOT NULL,
	"flags" jsonb NOT NULL,
	"libraries" jsonb,
	"uses_left" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "invite_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "person" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"language" text NOT NULL,
	"email" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recovery_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"made_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"person_id" text NOT NULL,
	"device_name" text NOT NULL,
	"platform" "platform" NOT NULL,
	"app_version" text NOT NULL,
	"profile_id" text,
	"kids_max_age" smallint,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"last_ip" text,
	CONSTRAINT "session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "totp" (
	"person_id" text PRIMARY KEY NOT NULL,
	"secret" text,
	"pending_secret" text,
	"pending_until" timestamp with time zone,
	"enabled_at" timestamp with time zone,
	"last_step" integer,
	"recovery_hashes" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb,
	"dedupe_key" text,
	"state" "job_state" DEFAULT 'queued' NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer NOT NULL,
	"lease_until" timestamp with time zone,
	"claimed_by" text,
	"progress" jsonb,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agent_token" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"client_id" text,
	"access_until" timestamp with time zone,
	"refresh_hash" text,
	"refresh_prev_hash" text,
	"refreshed_at" timestamp with time zone,
	CONSTRAINT "agent_token_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "agent_token_refresh_hash_unique" UNIQUE("refresh_hash")
);
--> statement-breakpoint
CREATE TABLE "approval" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_token_id" text NOT NULL,
	"tool" text NOT NULL,
	"args_hash" text NOT NULL,
	"summary" text NOT NULL,
	"preview" jsonb NOT NULL,
	"state" "approval_state" DEFAULT 'pending' NOT NULL,
	"sealed_result" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"client_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" jsonb NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_grant_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "profile" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"name" text NOT NULL,
	"kids_max_age" smallint,
	"pin_hash" text,
	"audio_languages" jsonb NOT NULL,
	"subtitle_languages" jsonb NOT NULL,
	"subtitle_mode" "subtitle_mode" NOT NULL,
	"chips" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile_device" (
	"person_id" text NOT NULL,
	"device" text NOT NULL,
	"device_name" text NOT NULL,
	"profile_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "profile_device_person_id_device_pk" PRIMARY KEY("person_id","device")
);
--> statement-breakpoint
CREATE TABLE "request" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"subject" text NOT NULL,
	"alt" jsonb NOT NULL,
	"kind" "request_kind" NOT NULL,
	"seasons" jsonb,
	"episodes" jsonb,
	"releases" text,
	"language" text,
	"name" text NOT NULL,
	"year" smallint,
	"poster_url" text,
	"title_id" text,
	"status" "request_status" NOT NULL,
	"phase" jsonb,
	"detail_code" text,
	"detail_message" text,
	"reason" text,
	"target_id" text,
	"external_ref" text,
	"decided_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"available_at" timestamp with time zone,
	"polled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "request_target" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"connector" text NOT NULL,
	"kind" "request_kind" NOT NULL,
	"language" text,
	"enabled" boolean NOT NULL,
	"url" text NOT NULL,
	"secret" text,
	"hook_secret" text NOT NULL,
	"options" jsonb NOT NULL,
	"libraries" jsonb NOT NULL,
	"path_map" jsonb NOT NULL,
	"health_ok" boolean,
	"health_code" text,
	"health_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "share_link" (
	"id" text PRIMARY KEY NOT NULL,
	"copy_id" text NOT NULL,
	"item_id" text NOT NULL,
	"title_id" text NOT NULL,
	"name" text NOT NULL,
	"lang" text,
	"person_id" text NOT NULL,
	"single_use" boolean NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_capture" (
	"job_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"worker_id" text NOT NULL,
	"capture" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "job_capture_job_id_attempt_pk" PRIMARY KEY("job_id","attempt")
);
--> statement-breakpoint
CREATE TABLE "worker" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"name" text NOT NULL,
	"version" text NOT NULL,
	"capabilities" jsonb NOT NULL,
	"same_host" boolean NOT NULL,
	"registered_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "worker_enrolment" (
	"device_hash" text PRIMARY KEY NOT NULL,
	"user_code" text NOT NULL,
	"name" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	CONSTRAINT "worker_enrolment_user_code_unique" UNIQUE("user_code")
);
--> statement-breakpoint
CREATE TABLE "worker_selftest" (
	"worker_id" text PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"result" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "worker_token" (
	"hash" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"same_host" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"type" text NOT NULL,
	"subject" text NOT NULL,
	"audience" text NOT NULL,
	"data" jsonb,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alias" (
	"title_id" text NOT NULL,
	"lang" text,
	"kind" "alias_kind" NOT NULL,
	"name" text NOT NULL,
	"normalised" text NOT NULL,
	"folded" text GENERATED ALWAYS AS (replace(replace(replace(replace(replace("normalised", 'ß', 's'), 'ss', 's'), 'ae', 'a'), 'oe', 'o'), 'ue', 'u')) STORED,
	CONSTRAINT "alias_title_id_normalised_pk" PRIMARY KEY("title_id","normalised")
);
--> statement-breakpoint
CREATE TABLE "collection" (
	"id" text PRIMARY KEY NOT NULL,
	"source" "collection_source" DEFAULT 'tmdb' NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "collection_entry" (
	"collection_id" text NOT NULL,
	"title_id" text NOT NULL,
	"order" smallint NOT NULL,
	"position" integer,
	CONSTRAINT "collection_entry_collection_id_title_id_pk" PRIMARY KEY("collection_id","title_id")
);
--> statement-breakpoint
CREATE TABLE "credit" (
	"title_id" text NOT NULL,
	"person_id" text NOT NULL,
	"role" text NOT NULL,
	"character" text,
	"order" smallint NOT NULL,
	CONSTRAINT "credit_title_id_person_id_role_pk" PRIMARY KEY("title_id","person_id","role")
);
--> statement-breakpoint
CREATE TABLE "external_id" (
	"owner" text NOT NULL,
	"source" "external_source" NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "external_id_owner_source_pk" PRIMARY KEY("owner","source")
);
--> statement-breakpoint
CREATE TABLE "genre" (
	"id" integer PRIMARY KEY NOT NULL,
	"names" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "image" (
	"owner" text NOT NULL,
	"kind" "image_kind" NOT NULL,
	"lang" text,
	"path" text NOT NULL,
	"width" smallint NOT NULL,
	"height" smallint NOT NULL,
	"rank" smallint NOT NULL,
	CONSTRAINT "image_owner_kind_path_pk" PRIMARY KEY("owner","kind","path")
);
--> statement-breakpoint
CREATE TABLE "item" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"season_id" text,
	"kind" "item_kind" NOT NULL,
	"number" smallint,
	"absolute" smallint,
	"air_date" date,
	"runtime_ms" integer,
	"joined_to" text,
	"virtual" timestamp with time zone,
	"added_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item_language" (
	"item_id" text NOT NULL,
	"lang" text NOT NULL,
	"via" "language_via" NOT NULL,
	CONSTRAINT "item_language_item_id_lang_pk" PRIMARY KEY("item_id","lang")
);
--> statement-breakpoint
CREATE TABLE "person_v" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"tmdb" integer,
	"details" jsonb,
	"fetched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "season" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"number" smallint NOT NULL,
	"air_date" date,
	"episode_count" smallint
);
--> statement-breakpoint
CREATE TABLE "text_i18n" (
	"owner" text NOT NULL,
	"lang" text NOT NULL,
	"name" text,
	"sort_name" text,
	"overview" text,
	"tagline" text,
	"locked" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked" timestamp with time zone NOT NULL,
	CONSTRAINT "text_i18n_owner_lang_pk" PRIMARY KEY("owner","lang")
);
--> statement-breakpoint
CREATE TABLE "title" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" "title_kind" NOT NULL,
	"original_language" text,
	"original_name" text,
	"year" smallint,
	"released" date,
	"genre_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ratings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"popularity" real,
	"match_locked" timestamp with time zone,
	"added_at" timestamp with time zone NOT NULL,
	"refreshed_at" timestamp with time zone,
	"libraries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"available" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "title_language" (
	"title_id" text NOT NULL,
	"lang" text NOT NULL,
	"items" integer NOT NULL,
	CONSTRAINT "title_language_title_id_lang_pk" PRIMARY KEY("title_id","lang")
);
--> statement-breakpoint
CREATE TABLE "download" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"item_id" text NOT NULL,
	"copy_id" text NOT NULL,
	"version_id" text NOT NULL,
	"preset" text NOT NULL,
	"audio" jsonb NOT NULL,
	"subtitles" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"file_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_access_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "download_file" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"preset" text NOT NULL,
	"spec" jsonb NOT NULL,
	"job_id" text,
	"state" text NOT NULL,
	"error" text,
	"attempt" integer,
	"bytes" bigint,
	"estimate" bigint,
	"created_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "list" (
	"id" text PRIMARY KEY NOT NULL,
	"profile_id" text NOT NULL,
	"kind" "list_kind" NOT NULL,
	"name" text,
	"filter" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "list_entry" (
	"list_id" text NOT NULL,
	"ref" text NOT NULL,
	"position" integer NOT NULL,
	"name" text,
	"year" smallint,
	"poster_url" text,
	"added_at" timestamp with time zone NOT NULL,
	CONSTRAINT "list_entry_list_id_ref_pk" PRIMARY KEY("list_id","ref")
);
--> statement-breakpoint
CREATE TABLE "audio_fingerprint" (
	"file_id" text PRIMARY KEY NOT NULL,
	"head" integer[] NOT NULL,
	"tail" integer[] NOT NULL,
	"tail_start_ms" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marker" (
	"file_id" text NOT NULL,
	"kind" "marker_kind" NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	CONSTRAINT "marker_file_id_kind_pk" PRIMARY KEY("file_id","kind")
);
--> statement-breakpoint
CREATE TABLE "derived_file" (
	"id" text PRIMARY KEY NOT NULL,
	"derived_from" text NOT NULL,
	"origin" text DEFAULT 'prepared' NOT NULL,
	"job_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playback_extract" (
	"file_id" text NOT NULL,
	"kind" text NOT NULL,
	"job_id" text NOT NULL,
	CONSTRAINT "playback_extract_file_id_kind_pk" PRIMARY KEY("file_id","kind")
);
--> statement-breakpoint
CREATE TABLE "playback_keyframes" (
	"file_id" text PRIMARY KEY NOT NULL,
	"times_ms" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playback_session" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"person_name" text NOT NULL,
	"profile_id" text,
	"profile_name" text,
	"device_id" text NOT NULL,
	"device_name" text NOT NULL,
	"platform" text NOT NULL,
	"item_id" text NOT NULL,
	"copy_id" text NOT NULL,
	"version_id" text NOT NULL,
	"mode" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"target" jsonb,
	"source" jsonb,
	"device_profile" jsonb NOT NULL,
	"job_id" text,
	"prepared_job" text,
	"audio_index" integer,
	"subtitle_index" integer,
	"start_ms" integer NOT NULL,
	"position_ms" integer NOT NULL,
	"duration_ms" integer,
	"paused" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"heartbeat_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"until" timestamp with time zone,
	"stopped_by" text
);
--> statement-breakpoint
CREATE TABLE "rating" (
	"imdb_id" text PRIMARY KEY NOT NULL,
	"value" numeric(3, 1) NOT NULL,
	"votes" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_report" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"title_id" text NOT NULL,
	"item_id" text,
	"copy_id" text,
	"problem" text NOT NULL,
	"note" text,
	"state" text NOT NULL,
	"resolution" text,
	"resolved_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "report" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"person_id" text NOT NULL,
	"state" text NOT NULL,
	"triggers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"job_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"drop_at" timestamp with time zone,
	"data" jsonb NOT NULL,
	CONSTRAINT "report_session_id_unique" UNIQUE("session_id")
);
--> statement-breakpoint
CREATE TABLE "play_event" (
	"profile_id" text NOT NULL,
	"item_id" text NOT NULL,
	"version_id" text,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "play_state" (
	"profile_id" text NOT NULL,
	"item_id" text NOT NULL,
	"position_ms" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"last_file_id" text,
	"last_edition" text,
	"audio_lang" text,
	"subtitle" jsonb,
	"watched" boolean DEFAULT false NOT NULL,
	"play_count" integer DEFAULT 0 NOT NULL,
	"finished_at" timestamp with time zone,
	"hidden" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "play_state_profile_id_item_id_pk" PRIMARY KEY("profile_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "track_memory" (
	"profile_id" text NOT NULL,
	"title_id" text NOT NULL,
	"audio_lang" text,
	"subtitle" jsonb,
	CONSTRAINT "track_memory_profile_id_title_id_pk" PRIMARY KEY("profile_id","title_id")
);
--> statement-breakpoint
ALTER TABLE "library_path" ADD CONSTRAINT "library_path_library_id_library_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."library"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_file" ADD CONSTRAINT "media_file_library_id_library_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."library"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_stream" ADD CONSTRAINT "media_stream_file_id_media_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."media_file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_approved_by_person_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity" ADD CONSTRAINT "identity_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite" ADD CONSTRAINT "invite_created_by_person_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_token" ADD CONSTRAINT "recovery_token_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "totp" ADD CONSTRAINT "totp_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_token" ADD CONSTRAINT "agent_token_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_token" ADD CONSTRAINT "agent_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_agent_token_id_agent_token_id_fk" FOREIGN KEY ("agent_token_id") REFERENCES "public"."agent_token"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile" ADD CONSTRAINT "profile_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_device" ADD CONSTRAINT "profile_device_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_device" ADD CONSTRAINT "profile_device_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request" ADD CONSTRAINT "request_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request" ADD CONSTRAINT "request_target_id_request_target_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."request_target"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_capture" ADD CONSTRAINT "job_capture_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker" ADD CONSTRAINT "worker_token_hash_worker_token_hash_fk" FOREIGN KEY ("token_hash") REFERENCES "public"."worker_token"("hash") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_selftest" ADD CONSTRAINT "worker_selftest_worker_id_worker_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."worker"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alias" ADD CONSTRAINT "alias_title_id_title_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."title"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_entry" ADD CONSTRAINT "collection_entry_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_entry" ADD CONSTRAINT "collection_entry_title_id_title_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."title"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit" ADD CONSTRAINT "credit_title_id_title_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."title"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit" ADD CONSTRAINT "credit_person_id_person_v_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person_v"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_title_id_title_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."title"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_season_id_season_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."season"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_language" ADD CONSTRAINT "item_language_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season" ADD CONSTRAINT "season_title_id_title_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."title"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_language" ADD CONSTRAINT "title_language_title_id_title_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."title"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download" ADD CONSTRAINT "download_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "download" ADD CONSTRAINT "download_file_id_download_file_fingerprint_fk" FOREIGN KEY ("file_id") REFERENCES "public"."download_file"("fingerprint") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list" ADD CONSTRAINT "list_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list_entry" ADD CONSTRAINT "list_entry_list_id_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_event" ADD CONSTRAINT "play_event_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_state" ADD CONSTRAINT "play_state_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_memory" ADD CONSTRAINT "track_memory_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_at" ON "activity" USING btree ("at");--> statement-breakpoint
CREATE INDEX "activity_kind_at" ON "activity" USING btree ("kind","at");--> statement-breakpoint
CREATE INDEX "bundle_parked_tbl" ON "bundle_parked" USING btree ("tbl");--> statement-breakpoint
CREATE INDEX "id_key_id" ON "id_key" USING btree ("id");--> statement-breakpoint
CREATE UNIQUE INDEX "media_file_path" ON "media_file" USING btree ("path") WHERE trashed_at is null;--> statement-breakpoint
CREATE INDEX "media_file_library" ON "media_file" USING btree ("library_id");--> statement-breakpoint
CREATE INDEX "media_file_item" ON "media_file" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "media_file_fp" ON "media_file" USING btree ("fp_quick");--> statement-breakpoint
CREATE INDEX "media_file_inode" ON "media_file" USING btree ("dev","inode");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_subject" ON "identity" USING btree ("kind",coalesce("issuer", ''),"subject") WHERE subject <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "identity_one_password" ON "identity" USING btree ("person_id") WHERE kind = 'password';--> statement-breakpoint
CREATE UNIQUE INDEX "identity_one_oidc" ON "identity" USING btree ("person_id") WHERE kind = 'oidc';--> statement-breakpoint
CREATE UNIQUE INDEX "identity_oidc_email" ON "identity" USING btree ("email") WHERE kind = 'oidc' and subject = '';--> statement-breakpoint
CREATE UNIQUE INDEX "person_name" ON "person" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "session_person" ON "session" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_dedupe" ON "job" USING btree ("kind","dedupe_key") WHERE state in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "job_due" ON "job" USING btree ("state","run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_name" ON "profile" USING btree ("person_id",lower("name"));--> statement-breakpoint
CREATE INDEX "request_status" ON "request" USING btree ("status");--> statement-breakpoint
CREATE INDEX "request_person" ON "request" USING btree ("person_id","updated_at");--> statement-breakpoint
CREATE INDEX "request_subject" ON "request" USING btree ("subject","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "request_target_name" ON "request_target" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "request_target_route" ON "request_target" USING btree ("kind",coalesce("language", '')) WHERE "request_target"."enabled";--> statement-breakpoint
CREATE INDEX "share_link_person" ON "share_link" USING btree ("person_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "worker_token_name" ON "worker" USING btree ("token_hash","name");--> statement-breakpoint
CREATE INDEX "alias_trgm" ON "alias" USING gin ("folded" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "external_id_value" ON "external_id" USING btree ("source","value");--> statement-breakpoint
CREATE INDEX "item_title" ON "item" USING btree ("title_id");--> statement-breakpoint
CREATE INDEX "item_season" ON "item" USING btree ("season_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "season_title_number" ON "season" USING btree ("title_id","number");--> statement-breakpoint
CREATE INDEX "text_i18n_fts_de" ON "text_i18n" USING gin (to_tsvector('catodi_de', "overview")) WHERE "text_i18n"."lang" = 'de';--> statement-breakpoint
CREATE INDEX "text_i18n_fts_it" ON "text_i18n" USING gin (to_tsvector('catodi_it', "overview")) WHERE "text_i18n"."lang" = 'it';--> statement-breakpoint
CREATE INDEX "text_i18n_fts_en" ON "text_i18n" USING gin (to_tsvector('catodi_en', "overview")) WHERE "text_i18n"."lang" = 'en';--> statement-breakpoint
CREATE INDEX "text_i18n_fts_fr" ON "text_i18n" USING gin (to_tsvector('catodi_fr', "overview")) WHERE "text_i18n"."lang" = 'fr';--> statement-breakpoint
CREATE INDEX "text_i18n_fts_es" ON "text_i18n" USING gin (to_tsvector('catodi_es', "overview")) WHERE "text_i18n"."lang" = 'es';--> statement-breakpoint
CREATE INDEX "text_i18n_fts_simple" ON "text_i18n" USING gin (to_tsvector('catodi_simple', "overview")) WHERE "text_i18n"."lang" not in ('de', 'it', 'en', 'fr', 'es');--> statement-breakpoint
CREATE INDEX "title_added" ON "title" USING btree ("added_at");--> statement-breakpoint
CREATE INDEX "title_language_lang" ON "title_language" USING btree ("lang","title_id");--> statement-breakpoint
CREATE UNIQUE INDEX "download_once" ON "download" USING btree ("person_id","fingerprint");--> statement-breakpoint
CREATE INDEX "download_file_ref" ON "download" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "download_file_job" ON "download_file" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "download_file_version" ON "download_file" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "list_profile" ON "list" USING btree ("profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "list_one_watchlist" ON "list" USING btree ("profile_id") WHERE kind = 'watchlist';--> statement-breakpoint
CREATE INDEX "list_entry_position" ON "list_entry" USING btree ("list_id","position");--> statement-breakpoint
CREATE INDEX "derived_file_from" ON "derived_file" USING btree ("derived_from");--> statement-breakpoint
CREATE INDEX "playback_session_job" ON "playback_session" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "playback_session_open" ON "playback_session" USING btree ("ended_at");--> statement-breakpoint
CREATE INDEX "content_report_person" ON "content_report" USING btree ("person_id","state");--> statement-breakpoint
CREATE INDEX "content_report_state" ON "content_report" USING btree ("state","id");--> statement-breakpoint
CREATE INDEX "report_state" ON "report" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "play_event_profile" ON "play_event" USING btree ("profile_id","at");--> statement-breakpoint
CREATE INDEX "play_event_at" ON "play_event" USING btree ("at");--> statement-breakpoint
CREATE INDEX "play_state_recent" ON "play_state" USING btree ("profile_id","updated_at");