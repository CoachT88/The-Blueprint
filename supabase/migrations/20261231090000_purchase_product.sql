-- Which product a ledger row was for.
--
-- NOT YET APPLIED ANYWHERE. Staging first, then production, each on its own
-- explicit approval. Nothing in CI applies files in this directory.
--
-- ---------------------------------------------------------------------------
-- WHY
--
-- Two Stripe Prices now grant The Blueprint: the app on its own, and the
-- bundle with Bedroom Athlete. A refund of the bundle also ends Bedroom
-- Athlete, whose record lives elsewhere, so support has to be able to tell the
-- two apart. public.purchases had nowhere to say it.
--
-- WHAT THE VALUES MEAN
--
--   null             The Blueprint on its own. Every row written before this
--                    column, every Ko-fi row, and every $99 sale since: the
--                    webhook writes those exactly as it always has.
--   'complete-team'  The bundle.
--
-- IT IS A LABEL, NOT A RULE. revoke_if_unpaid() and restore_if_paid() count
-- paid rows by address and never read it, so null, 'complete-team' and any
-- future value all count the same: a paid row is a paid purchase that includes
-- The Blueprint. For that reason there is no check constraint. A value this
-- file does not know must never be able to refuse a paying customer's row.
--
-- ENTIRELY ADDITIVE. One nullable column with no default: no existing row is
-- read or rewritten. No function, policy or grant changes, and the
-- service_role's table grants already cover it. Safe to run twice.
--
-- ORDER DOES NOT MATTER. Until this runs, the webhook records a bundle without
-- its product and logs that it did. Run it before the first bundle is sold.
-- ---------------------------------------------------------------------------

alter table public.purchases
    add column if not exists product text;

comment on column public.purchases.product is
    'null = The Blueprint on its own (including every legacy row); complete-team = The Blueprint with Bedroom Athlete. A label for support: access rules never read it.';

-- Check. Read only. Expect: one row, text, YES, no default.
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'purchases' and column_name = 'product';
