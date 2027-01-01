-- SE7A: make workout and sleep imports save.
-- Idempotent.
--
-- The imports (Apple Health, Health Connect, Whoop, Oura, Strava) upsert
-- with ON CONFLICT on these columns. The unique indexes were partial
-- (WHERE ... IS NOT NULL), and Postgres can't match a partial index
-- unless the query repeats its WHERE clause, which the Supabase client
-- can't do. Every import failed with 42P10. A full unique index works and
-- still allows many manual rows, because NULLs count as distinct.

begin;

drop index if exists public.cardio_sessions_hk_uuid_unique;
create unique index cardio_sessions_hk_uuid_unique
  on public.cardio_sessions (user_id, hk_uuid);

drop index if exists public.cardio_sessions_provider_activity_unique;
create unique index cardio_sessions_provider_activity_unique
  on public.cardio_sessions (user_id, source, provider_activity_id);

drop index if exists public.sleep_sessions_provider_unique;
create unique index sleep_sessions_provider_unique
  on public.sleep_sessions (user_id, source, provider_session_id);

commit;
