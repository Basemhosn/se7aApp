-- Atomic claim of the one free-tier body scan per user.
--
-- The POST /api/scan/body route previously did count-then-insert
-- against the `scans` table, which is a TOCTOU race: two concurrent
-- requests both see count=0 and both insert, letting a free user
-- claim multiple free body scans. The burst rate-limiter upstream
-- makes the race window small, but a determined client with two
-- parallel connections can still slip through.
--
-- claim_free_body_scan serializes the check+insert for a given user
-- under a per-user advisory lock held for the function's transaction.
-- Returns true if the row was inserted, false if the user already has
-- a body scan. Pro users do not call this function — they use a
-- regular insert as before.

CREATE OR REPLACE FUNCTION claim_free_body_scan(
  p_user_id uuid,
  p_scan_id uuid,
  p_model text,
  p_prompt_version text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  used int;
BEGIN
  -- Serialize concurrent attempts for the same user. Lock is released
  -- automatically when the transaction (this function invocation) ends.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('body_scan_claim:' || p_user_id::text, 42)
  );

  SELECT count(*) INTO used
  FROM public.scans
  WHERE user_id = p_user_id
    AND kind = 'body';

  IF used >= 1 THEN
    RETURN false;
  END IF;

  INSERT INTO public.scans
    (id, user_id, kind, image_path, model, prompt_version, status)
  VALUES
    (p_scan_id, p_user_id, 'body', null, p_model, p_prompt_version, 'queued');

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION claim_free_body_scan(uuid, uuid, text, text) FROM public;
GRANT EXECUTE ON FUNCTION claim_free_body_scan(uuid, uuid, text, text) TO authenticated;
