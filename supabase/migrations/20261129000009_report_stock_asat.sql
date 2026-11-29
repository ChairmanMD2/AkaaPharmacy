-- Migration 9: stock level of every product as at a past date (low-stock / out-of-stock reports "as at" a date)
create or replace function public.report_stock_asat(p_at timestamptz, p_branch uuid default null)
returns table (drug_id uuid, name text, category text, unit_type text, reorder_level integer, qty_asat bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_branch uuid := public.report_scope(p_branch);
begin
  return query
  select d.id, d.name, d.category, d.unit_type, d.reorder_level,
    (coalesce((select sum(b.quantity_remaining) from public.drug_batches b where b.drug_id = d.id and (v_branch is null or b.branch_id = v_branch)), 0)
     - coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id = d.id and m.created_at > p_at
         and m.movement_type not in ('reserve','release') and (v_branch is null or m.branch_id = v_branch)), 0))::bigint
  from public.drugs d where d.is_active order by d.name;
end $$;
revoke execute on function public.report_stock_asat(timestamptz, uuid) from public, anon;
grant execute on function public.report_stock_asat(timestamptz, uuid) to authenticated;
