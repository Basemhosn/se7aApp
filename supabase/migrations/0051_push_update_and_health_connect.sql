-- SE7A: fix upserts blocked by RLS, and restore Health Connect sources.
-- Run after 0043_ultrahuman_integration.sql and 0044_scan_token_usage.sql. Idempotent.
--
-- 1. push_tokens and report_week_checkpoints are written with upsert, but
--    only had insert policies. Once the row exists, Postgres takes the
--    update path and RLS rejects it, so every re-registration of a device
--    returned a 500.
--
-- 2. 0043 rebuilt the cardio and sleep source checks without
--    'health_connect' (added in 0025), which would reject Android workout
--    and sleep imports.

drop policy if exists "push_tokens: own rows update" on public.push_tokens;
create policy "push_tokens: own rows update"
  on public.push_tokens for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "checkpoints: own rows update" on public.report_week_checkpoints;
create policy "checkpoints: own rows update"
  on public.report_week_checkpoints for update
  using (
    exists (
      select 1 from public.reports r
      where r.id = report_id and r.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.reports r
      where r.id = report_id and r.user_id = auth.uid()
    )
  );

alter table public.cardio_sessions
  drop constraint if exists cardio_sessions_source_check;
alter table public.cardio_sessions
  add constraint cardio_sessions_source_check
  check (source in ('manual','healthkit','health_connect','strava','whoop','oura','ultrahuman','fitbit'));

alter table public.sleep_sessions
  drop constraint if exists sleep_sessions_source_check;
alter table public.sleep_sessions
  add constraint sleep_sessions_source_check
  check (source in ('whoop','oura','ultrahuman','healthkit','health_connect','manual'));
