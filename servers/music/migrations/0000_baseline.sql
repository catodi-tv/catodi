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
CREATE TYPE "public"."music_mix_kind" AS ENUM('daily', 'genre', 'rediscover', 'new');--> statement-breakpoint
CREATE TYPE "public"."music_service" AS ENUM('listenbrainz', 'lastfm');--> statement-breakpoint
CREATE TYPE "public"."music_playlist_kind" AS ENUM('plain', 'smart');--> statement-breakpoint
CREATE TYPE "public"."music_episode_state" AS ENUM('remote', 'queued', 'downloading', 'stored', 'failed', 'evicted');--> statement-breakpoint
CREATE TYPE "public"."music_taste_kind" AS ENUM('track', 'album', 'artist');--> statement-breakpoint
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
CREATE TABLE "event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"type" text NOT NULL,
	"subject" text NOT NULL,
	"audience" text NOT NULL,
	"data" jsonb,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_connection" (
	"profile_id" text NOT NULL,
	"service" "music_service" NOT NULL,
	"sealed" text NOT NULL,
	"username" text,
	"scrobble" boolean DEFAULT true NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "music_connection_profile_id_service_pk" PRIMARY KEY("profile_id","service")
);
--> statement-breakpoint
CREATE TABLE "music_discover_cache" (
	"owner" text DEFAULT '' NOT NULL,
	"key" text NOT NULL,
	"body" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_discover_cache_owner_key_pk" PRIMARY KEY("owner","key")
);
--> statement-breakpoint
CREATE TABLE "music_mix" (
	"id" text PRIMARY KEY NOT NULL,
	"profile_id" text NOT NULL,
	"kind" "music_mix_kind" NOT NULL,
	"title_parts" jsonb NOT NULL,
	"track_ids" jsonb NOT NULL,
	"position" integer NOT NULL,
	"generated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_radio_state" (
	"profile_id" text NOT NULL,
	"seed" text NOT NULL,
	"recent" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_radio_state_profile_id_seed_pk" PRIMARY KEY("profile_id","seed")
);
--> statement-breakpoint
CREATE TABLE "music_scrobble_cursor" (
	"id" integer PRIMARY KEY NOT NULL,
	"seq" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_scrobble_outbox" (
	"profile_id" text NOT NULL,
	"service" "music_service" NOT NULL,
	"play_id" text NOT NULL,
	"track_id" text NOT NULL,
	"listened_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_scrobble_outbox_profile_id_service_play_id_pk" PRIMARY KEY("profile_id","service","play_id")
);
--> statement-breakpoint
CREATE TABLE "album_info" (
	"album_id" text PRIMARY KEY NOT NULL,
	"mbid" text,
	"release_group_mbid" text,
	"primary_album_id" text,
	"edition_label" text,
	"type" text,
	"date" text,
	"original_date" text,
	"record_label" text,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "artist_discography" (
	"artist_id" text NOT NULL,
	"release_group_mbid" text NOT NULL,
	"title" text NOT NULL,
	"type" text NOT NULL,
	"first_date" text,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "artist_discography_artist_id_release_group_mbid_pk" PRIMARY KEY("artist_id","release_group_mbid")
);
--> statement-breakpoint
CREATE TABLE "artist_info" (
	"artist_id" text PRIMARY KEY NOT NULL,
	"mbid" text,
	"kind" text,
	"bio" text,
	"bio_language" text,
	"bio_source" text,
	"bio_url" text,
	"links" text DEFAULT '[]' NOT NULL,
	"begin_date" text,
	"end_date" text,
	"area" text,
	"discography_at" timestamp with time zone,
	"fetched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "enrich_item" (
	"kind" text NOT NULL,
	"ref_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"priority" smallint DEFAULT 100 NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"error" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "enrich_item_kind_ref_id_pk" PRIMARY KEY("kind","ref_id")
);
--> statement-breakpoint
CREATE TABLE "track_info" (
	"track_id" text PRIMARY KEY NOT NULL,
	"recording_mbid" text,
	"source" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "album_art" (
	"album_id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"seed_color" text
);
--> statement-breakpoint
CREATE TABLE "lyrics_cache" (
	"track_id" text PRIMARY KEY NOT NULL,
	"source" text,
	"synced" text,
	"plain" text,
	"instrumental" boolean DEFAULT false NOT NULL,
	"language" text,
	"file_sig" text NOT NULL,
	"checked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "music_playlist" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"kind" "music_playlist_kind" NOT NULL,
	"rules" jsonb,
	"shared" boolean DEFAULT false NOT NULL,
	"collaborative" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_playlist_item" (
	"id" text PRIMARY KEY NOT NULL,
	"playlist_id" text NOT NULL,
	"track_id" text NOT NULL,
	"position" integer NOT NULL,
	"added_by" text,
	"added_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_episode" (
	"id" text PRIMARY KEY NOT NULL,
	"podcast_id" text NOT NULL,
	"guid" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"published_at" timestamp with time zone,
	"duration_ms" integer,
	"explicit" boolean DEFAULT false NOT NULL,
	"enclosure_url" text NOT NULL,
	"state" "music_episode_state" DEFAULT 'remote' NOT NULL,
	"file_path" text,
	"bytes" bigint,
	"stored_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "music_episode_progress" (
	"profile_id" text NOT NULL,
	"episode_id" text NOT NULL,
	"position_ms" integer NOT NULL,
	"completed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_episode_progress_profile_id_episode_id_pk" PRIMARY KEY("profile_id","episode_id")
);
--> statement-breakpoint
CREATE TABLE "music_podcast" (
	"id" text PRIMARY KEY NOT NULL,
	"feed_url" text NOT NULL,
	"title" text NOT NULL,
	"author" text,
	"description" text,
	"art_path" text,
	"etag" text,
	"last_modified" text,
	"last_refresh_at" timestamp with time zone,
	"last_error" text,
	"explicit" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_podcast_feed_url_unique" UNIQUE("feed_url")
);
--> statement-breakpoint
CREATE TABLE "music_podcast_subscription" (
	"profile_id" text NOT NULL,
	"podcast_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_podcast_subscription_profile_id_podcast_id_pk" PRIMARY KEY("profile_id","podcast_id")
);
--> statement-breakpoint
CREATE TABLE "music_play" (
	"person_id" text NOT NULL,
	"id" text NOT NULL,
	"track_id" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"played_ms" integer NOT NULL,
	"completed" boolean NOT NULL,
	"device_id" text,
	"context_kind" text,
	"context_id" text,
	"context_title" text,
	CONSTRAINT "music_play_person_id_id_pk" PRIMARY KEY("person_id","id")
);
--> statement-breakpoint
CREATE TABLE "music_queue" (
	"person_id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"state" jsonb NOT NULL,
	"active_device_id" text,
	"item_id" text,
	"position_ms" integer DEFAULT 0 NOT NULL,
	"playing" boolean DEFAULT false NOT NULL,
	"position_at" timestamp with time zone NOT NULL,
	"recent_ops" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_renderer" (
	"id" text PRIMARY KEY NOT NULL,
	"friendly_name" text NOT NULL,
	"name" text,
	"room" text,
	"model" text,
	"reachable" boolean DEFAULT false NOT NULL,
	"reason" text,
	"capabilities" jsonb,
	"last_seen_at" timestamp with time zone,
	"wake_mac" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "music_renderer_pref" (
	"person_id" text NOT NULL,
	"renderer_id" text NOT NULL,
	"favourite" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	CONSTRAINT "music_renderer_pref_person_id_renderer_id_pk" PRIMARY KEY("person_id","renderer_id")
);
--> statement-breakpoint
CREATE TABLE "album" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"sort_title" text NOT NULL,
	"year" smallint,
	"is_compilation" boolean DEFAULT false NOT NULL,
	"cover_path" text,
	"added_at" timestamp with time zone NOT NULL,
	"mbid" text,
	"type" text,
	"search" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "album_artist" (
	"album_id" text NOT NULL,
	"artist_id" text NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "album_artist_album_id_artist_id_pk" PRIMARY KEY("album_id","artist_id")
);
--> statement-breakpoint
CREATE TABLE "artist" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"sort_name" text NOT NULL,
	"mbid" text,
	"search" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "genre" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "genre_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "music_key" (
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"id" text NOT NULL,
	CONSTRAINT "music_key_kind_key_pk" PRIMARY KEY("kind","key")
);
--> statement-breakpoint
CREATE TABLE "track" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL,
	"album_id" text NOT NULL,
	"title" text NOT NULL,
	"sort_title" text NOT NULL,
	"disc_number" smallint DEFAULT 1 NOT NULL,
	"track_number" smallint,
	"duration_ms" integer NOT NULL,
	"explicit" boolean DEFAULT false NOT NULL,
	"codec" text NOT NULL,
	"lossless" boolean NOT NULL,
	"bit_depth" smallint,
	"sample_rate" integer NOT NULL,
	"bitrate_kbps" integer,
	"channels" smallint DEFAULT 2 NOT NULL,
	"read_path" text NOT NULL,
	"read_size" integer NOT NULL,
	"read_mtime" timestamp with time zone NOT NULL,
	"rules" text NOT NULL,
	"audio_sig" text,
	"has_picture" boolean DEFAULT false NOT NULL,
	"mbid" text,
	"album_tags" text NOT NULL,
	"untagged" text[] NOT NULL,
	"rg_track_gain" real,
	"rg_track_peak" real,
	"rg_album_gain" real,
	"rg_album_peak" real,
	"loudness_lufs" real,
	"loudness_album_lufs" real,
	"loudness_peak_db" real,
	"loudness_at" timestamp with time zone,
	"search" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "track_artist" (
	"track_id" text NOT NULL,
	"artist_id" text NOT NULL,
	"role" text NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "track_artist_track_id_artist_id_role_pk" PRIMARY KEY("track_id","artist_id","role")
);
--> statement-breakpoint
CREATE TABLE "track_credit" (
	"track_id" text NOT NULL,
	"artist_id" text NOT NULL,
	"role" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "track_credit_track_id_artist_id_role_detail_pk" PRIMARY KEY("track_id","artist_id","role","detail")
);
--> statement-breakpoint
CREATE TABLE "track_genre" (
	"track_id" text NOT NULL,
	"genre_id" text NOT NULL,
	CONSTRAINT "track_genre_track_id_genre_id_pk" PRIMARY KEY("track_id","genre_id")
);
--> statement-breakpoint
CREATE TABLE "music_sync_receipt" (
	"person_id" text NOT NULL,
	"op_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "music_sync_receipt_person_id_op_id_pk" PRIMARY KEY("person_id","op_id")
);
--> statement-breakpoint
CREATE TABLE "music_taste" (
	"profile_id" text NOT NULL,
	"kind" "music_taste_kind" NOT NULL,
	"ref_id" text NOT NULL,
	"favourite" boolean DEFAULT false NOT NULL,
	"favourited_at" timestamp with time zone,
	"disliked" boolean DEFAULT false NOT NULL,
	"rating" smallint,
	"updated_at" timestamp with time zone NOT NULL,
	"rating_at" timestamp with time zone,
	"pref_at" timestamp with time zone,
	CONSTRAINT "music_taste_profile_id_kind_ref_id_pk" PRIMARY KEY("profile_id","kind","ref_id")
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
ALTER TABLE "music_connection" ADD CONSTRAINT "music_connection_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_mix" ADD CONSTRAINT "music_mix_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_radio_state" ADD CONSTRAINT "music_radio_state_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_scrobble_outbox" ADD CONSTRAINT "music_scrobble_outbox_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_playlist" ADD CONSTRAINT "music_playlist_owner_id_profile_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_playlist_item" ADD CONSTRAINT "music_playlist_item_playlist_id_music_playlist_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."music_playlist"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_playlist_item" ADD CONSTRAINT "music_playlist_item_added_by_profile_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."profile"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_episode" ADD CONSTRAINT "music_episode_podcast_id_music_podcast_id_fk" FOREIGN KEY ("podcast_id") REFERENCES "public"."music_podcast"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_episode_progress" ADD CONSTRAINT "music_episode_progress_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_episode_progress" ADD CONSTRAINT "music_episode_progress_episode_id_music_episode_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."music_episode"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_podcast_subscription" ADD CONSTRAINT "music_podcast_subscription_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_podcast_subscription" ADD CONSTRAINT "music_podcast_subscription_podcast_id_music_podcast_id_fk" FOREIGN KEY ("podcast_id") REFERENCES "public"."music_podcast"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_play" ADD CONSTRAINT "music_play_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_queue" ADD CONSTRAINT "music_queue_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_renderer_pref" ADD CONSTRAINT "music_renderer_pref_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_renderer_pref" ADD CONSTRAINT "music_renderer_pref_renderer_id_music_renderer_id_fk" FOREIGN KEY ("renderer_id") REFERENCES "public"."music_renderer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_artist" ADD CONSTRAINT "album_artist_album_id_album_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."album"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_artist" ADD CONSTRAINT "album_artist_artist_id_artist_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."artist"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track" ADD CONSTRAINT "track_file_id_media_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."media_file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track" ADD CONSTRAINT "track_album_id_album_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."album"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_artist" ADD CONSTRAINT "track_artist_track_id_track_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."track"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_artist" ADD CONSTRAINT "track_artist_artist_id_artist_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."artist"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_credit" ADD CONSTRAINT "track_credit_track_id_track_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."track"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_credit" ADD CONSTRAINT "track_credit_artist_id_artist_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."artist"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_genre" ADD CONSTRAINT "track_genre_track_id_track_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."track"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_genre" ADD CONSTRAINT "track_genre_genre_id_genre_id_fk" FOREIGN KEY ("genre_id") REFERENCES "public"."genre"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_sync_receipt" ADD CONSTRAINT "music_sync_receipt_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "music_taste" ADD CONSTRAINT "music_taste_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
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
CREATE INDEX "music_mix_profile" ON "music_mix" USING btree ("profile_id","position");--> statement-breakpoint
CREATE INDEX "music_scrobble_outbox_due" ON "music_scrobble_outbox" USING btree ("service","next_at");--> statement-breakpoint
CREATE INDEX "album_info_group" ON "album_info" USING btree ("release_group_mbid");--> statement-breakpoint
CREATE INDEX "album_info_primary" ON "album_info" USING btree ("primary_album_id");--> statement-breakpoint
CREATE INDEX "artist_discography_date" ON "artist_discography" USING btree ("first_date");--> statement-breakpoint
CREATE INDEX "artist_info_mbid" ON "artist_info" USING btree ("mbid");--> statement-breakpoint
CREATE INDEX "enrich_item_due" ON "enrich_item" USING btree ("status","priority","next_at");--> statement-breakpoint
CREATE INDEX "track_info_recording" ON "track_info" USING btree ("recording_mbid");--> statement-breakpoint
CREATE INDEX "music_playlist_owner" ON "music_playlist" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "music_playlist_shared" ON "music_playlist" USING btree ("shared");--> statement-breakpoint
CREATE INDEX "music_playlist_item_order" ON "music_playlist_item" USING btree ("playlist_id","position");--> statement-breakpoint
CREATE INDEX "music_episode_podcast" ON "music_episode" USING btree ("podcast_id");--> statement-breakpoint
CREATE UNIQUE INDEX "music_episode_guid" ON "music_episode" USING btree ("podcast_id","guid");--> statement-breakpoint
CREATE INDEX "music_play_person_started" ON "music_play" USING btree ("person_id","started_at");--> statement-breakpoint
CREATE INDEX "music_play_track" ON "music_play" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "music_renderer_pref_renderer" ON "music_renderer_pref" USING btree ("renderer_id");--> statement-breakpoint
CREATE INDEX "album_sort_title" ON "album" USING btree ("sort_title");--> statement-breakpoint
CREATE INDEX "album_added_at" ON "album" USING btree ("added_at");--> statement-breakpoint
CREATE INDEX "album_artist_artist" ON "album_artist" USING btree ("artist_id");--> statement-breakpoint
CREATE INDEX "music_key_id" ON "music_key" USING btree ("id");--> statement-breakpoint
CREATE INDEX "track_album" ON "track" USING btree ("album_id","disc_number","track_number");--> statement-breakpoint
CREATE INDEX "track_sort_title" ON "track" USING btree ("sort_title");--> statement-breakpoint
CREATE INDEX "track_audio_sig" ON "track" USING btree ("audio_sig");--> statement-breakpoint
CREATE INDEX "track_file" ON "track" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "track_artist_artist" ON "track_artist" USING btree ("artist_id");--> statement-breakpoint
CREATE INDEX "track_credit_artist" ON "track_credit" USING btree ("artist_id","role");--> statement-breakpoint
CREATE INDEX "track_genre_genre" ON "track_genre" USING btree ("genre_id");--> statement-breakpoint
CREATE INDEX "music_sync_receipt_received" ON "music_sync_receipt" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "music_taste_favourites" ON "music_taste" USING btree ("profile_id","kind","favourited_at");