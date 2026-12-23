-- ═══════════════════════════════════════════════════════════════
-- SECURITY FIX: lock every public table behind authenticated RLS.
--
-- Run this ONCE in the Supabase SQL Editor after:
--   1. The security-hardening PR is merged and deployed
--   2. The paused project is restored
--
-- Safe to re-run. service_role (used by API routes via
-- SUPABASE_SERVICE_ROLE_KEY) bypasses RLS by default.
-- ═══════════════════════════════════════════════════════════════

-- Drop the original open policies from the V2/V3 schema files.
DROP POLICY IF EXISTS "Allow all on leads" ON public.leads;
DROP POLICY IF EXISTS "Allow all on audits" ON public.audits;
DROP POLICY IF EXISTS "Allow all on deep_audits" ON public.deep_audits;
DROP POLICY IF EXISTS "Allow all on settings" ON public.settings;
DROP POLICY IF EXISTS "Allow all on activity_log" ON public.activity_log;
DROP POLICY IF EXISTS "Allow all on search_history" ON public.search_history;
DROP POLICY IF EXISTS "Allow all on pitches" ON public.pitches;
DROP POLICY IF EXISTS "Allow all on affluent_areas" ON public.affluent_areas;
DROP POLICY IF EXISTS "Allow all on playbooks" ON public.playbooks;
DROP POLICY IF EXISTS "Allow all on scan_schedule" ON public.scan_schedule;

DO $$
DECLARE
  rec record;
  pol record;
BEGIN
  FOR rec IN
    SELECT c.relname AS tablename
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', rec.tablename);

    -- Remove previously created copies of our policy so this script is re-runnable.
    FOR pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = rec.tablename
        AND policyname IN (
          'Authenticated access',
          'Authenticated users can read',
          'Authenticated users can insert',
          'Authenticated users can update',
          'Authenticated users can delete'
        )
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, rec.tablename);
    END LOOP;

    EXECUTE format(
      'CREATE POLICY "Authenticated access" ON public.%I FOR ALL TO authenticated USING (auth.role() = ''authenticated'') WITH CHECK (auth.role() = ''authenticated'')',
      rec.tablename
    );
  END LOOP;
END $$;

-- Anonymous / public roles have no table policies, so PostgREST denies them.
-- Browser clients must be signed in. Server routes that use the service role
-- key continue to work for cron jobs, webhooks, and authenticated API handlers.
