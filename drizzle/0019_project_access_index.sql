-- Migration 0019: permission model v2, phase 3, follow-up.
-- Index the foreign key project_access.granted_by (flagged by the security
-- audit: "foreign keys are indexed"). Deleting a person sets granted_by to
-- NULL on their grants; without an index that scans the whole table.
-- No data, policy or privilege changes. Rollback: DROP INDEX
-- public.project_access_granted_by_idx;
CREATE INDEX project_access_granted_by_idx ON public.project_access (granted_by);
