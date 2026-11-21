-- Migration 0014: permission model v2, phase 2 (review workflow), part 1.
-- Adds the notification and history types the review workflow (0015) uses.
-- Proposal and risks: docs/proposals/0014-0015-review-workflow-proposal.sql.
--
-- Why a separate migration: Postgres can't use an enum value in the same
-- transaction that adds it, and 0015's tests use these values. Nothing uses
-- them until 0015. Additive only; Postgres can't remove enum values, but
-- unused values are harmless (see the rollback notes in the proposal).
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'task_submitted';
--> statement-breakpoint
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'task_approved';
--> statement-breakpoint
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'task_rejected';
--> statement-breakpoint
ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'task_reopened';
--> statement-breakpoint
ALTER TYPE public.activity_action ADD VALUE IF NOT EXISTS 'task_approved';
--> statement-breakpoint
ALTER TYPE public.activity_action ADD VALUE IF NOT EXISTS 'task_rejected';
--> statement-breakpoint
ALTER TYPE public.activity_action ADD VALUE IF NOT EXISTS 'task_reopened';
