-- Sales returns register (client, 28 Dec 2026): Pharmacy > Sales returns lists every return. The pharmacist or an admin
-- confirms the drug really came back (and went on the shelf when it was put back). The bill outcome is kept on the return.
ALTER TABLE public.royan_sales_returns
    ADD COLUMN IF NOT EXISTS bill_note    text,
    ADD COLUMN IF NOT EXISTS confirmed_by text,
    ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
    ADD COLUMN IF NOT EXISTS confirm_note text;

CREATE INDEX IF NOT EXISTS idx_royan_sales_returns_processed_at
    ON public.royan_sales_returns (processed_at DESC);
