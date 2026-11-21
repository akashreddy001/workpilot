-- Migration 0017: permission model v2, phase 3 (visibility), part 1.
-- History types for cross-department access and project departments (used
-- by 0018). Separate because Postgres can't use an enum value in the
-- transaction that adds it. Additive only; unused values are harmless.
-- Proposal: docs/proposals/0017-0018-visibility-proposal.sql.
ALTER TYPE public.activity_action ADD VALUE IF NOT EXISTS 'project_access_granted';
--> statement-breakpoint
ALTER TYPE public.activity_action ADD VALUE IF NOT EXISTS 'project_access_revoked';
--> statement-breakpoint
ALTER TYPE public.activity_action ADD VALUE IF NOT EXISTS 'project_department_changed';
