-- Import provenance and branch-scoped history for TXT/TSV/CSV/XLSX stock imports.
alter table public.drugs
  add column if not exists import_metadata jsonb not null default '{}'::jsonb;

create table if not exists public.inventory_import_history (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete restrict,
  created_by uuid not null references public.profiles(id) on delete restrict,
  source_file text not null,
  source_format text not null check (source_format in ('txt','tsv','csv','xlsx')),
  file_size_bytes bigint not null default 0 check (file_size_bytes >= 0),
  status text not null default 'processing' check (status in ('processing','completed','partial','failed')),
  total_rows integer not null check (total_rows >= 0),
  valid_rows integer not null check (valid_rows >= 0 and valid_rows <= total_rows),
  failed_rows integer not null default 0 check (failed_rows >= 0),
  created integer not null default 0 check (created >= 0),
  updated integer not null default 0 check (updated >= 0),
  batches integer not null default 0 check (batches >= 0),
  errors jsonb not null default '[]'::jsonb check (jsonb_typeof(errors) = 'array'),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists inventory_import_history_branch_date
  on public.inventory_import_history(branch_id,created_at desc);

alter table public.inventory_import_history enable row level security;
drop policy if exists inventory_import_history_read on public.inventory_import_history;
create policy inventory_import_history_read on public.inventory_import_history
  for select to authenticated
  using (
    public.has_role(VARIADIC ARRAY['admin'::public.app_role,'pharmacist'::public.app_role,'inventory_officer'::public.app_role])
    and public.can_see_branch(branch_id)
  );
revoke all on public.inventory_import_history from public,anon,authenticated;
grant select on public.inventory_import_history to authenticated;

drop trigger if exists inventory_import_history_audit on public.inventory_import_history;
create trigger inventory_import_history_audit
  after insert or update on public.inventory_import_history
  for each row execute function public.audit_row();

create or replace function public.begin_inventory_import(
  p_branch uuid,
  p_source_file text,
  p_source_format text,
  p_file_size_bytes bigint,
  p_total_rows integer,
  p_valid_rows integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_id uuid;
begin
  v_me := public.assert_role('admin','pharmacist','inventory_officer');
  if p_branch is null or (v_me.role <> 'admin' and p_branch is distinct from v_me.branch_id) then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if nullif(btrim(coalesce(p_source_file,'')),'') is null or char_length(p_source_file)>255 then
    raise exception 'A valid source filename is required';
  end if;
  if p_source_format not in ('txt','tsv','csv','xlsx') then
    raise exception 'Unsupported inventory import format';
  end if;
  if coalesce(p_file_size_bytes,-1)<0 or p_file_size_bytes>20971520 then
    raise exception 'Inventory import file must be no larger than 20 MB';
  end if;
  if coalesce(p_total_rows,-1)<0 or coalesce(p_valid_rows,-1)<0 or p_valid_rows>p_total_rows then
    raise exception 'Invalid inventory import row counts';
  end if;
  insert into public.inventory_import_history(
    branch_id,created_by,source_file,source_format,file_size_bytes,total_rows,valid_rows,status
  ) values (
    p_branch,v_me.id,btrim(p_source_file),p_source_format,p_file_size_bytes,p_total_rows,p_valid_rows,'processing'
  ) returning id into v_id;
  return v_id;
end
$function$;

create or replace function public.finish_inventory_import(
  p_import_id uuid,
  p_created integer,
  p_updated integer,
  p_batches integer,
  p_failed_rows integer,
  p_errors jsonb default '[]'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_import public.inventory_import_history;
  v_status text;
begin
  v_me := public.assert_role('admin','pharmacist','inventory_officer');
  select * into v_import from public.inventory_import_history where id=p_import_id for update;
  if not found then raise exception 'Inventory import history record not found'; end if;
  if v_me.role <> 'admin' and v_import.branch_id is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if v_import.created_by is distinct from v_me.id and v_me.role <> 'admin' then
    raise exception 'Only the staff member who started this import can finish it' using errcode='42501';
  end if;
  if v_import.status <> 'processing' then raise exception 'This import has already been completed'; end if;
  if least(coalesce(p_created,-1),coalesce(p_updated,-1),coalesce(p_batches,-1),coalesce(p_failed_rows,-1)) < 0 then
    raise exception 'Import counters cannot be negative';
  end if;
  if coalesce(p_failed_rows,0)>v_import.total_rows then raise exception 'Failed row count exceeds imported rows'; end if;
  if p_errors is null or jsonb_typeof(p_errors)<>'array' then raise exception 'Import errors must be an array'; end if;
  v_status := case
    when p_failed_rows=0 then 'completed'
    when p_created+p_updated+p_batches>0 then 'partial'
    else 'failed'
  end;
  update public.inventory_import_history
     set created=p_created,updated=p_updated,batches=p_batches,
         failed_rows=p_failed_rows,errors=p_errors,status=v_status,finished_at=now()
   where id=p_import_id;
end
$function$;

revoke all on function public.begin_inventory_import(uuid,text,text,bigint,integer,integer) from public,anon;
revoke all on function public.finish_inventory_import(uuid,integer,integer,integer,integer,jsonb) from public,anon;
grant execute on function public.begin_inventory_import(uuid,text,text,bigint,integer,integer) to authenticated;
grant execute on function public.finish_inventory_import(uuid,integer,integer,integer,integer,jsonb) to authenticated;

create or replace function public.import_inventory(p_branch uuid, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles; r jsonb; i int := 0; v_errs jsonb := '[]'::jsonb;
  v_new int := 0; v_upd int := 0; v_bat int := 0;
  v_name text; v_bc text; v_id uuid; v_bn text; v_exp date; v_qty int; v_old int; v_b public.drug_batches;
  v_cost numeric; v_price numeric; v_whole numeric; v_reorder int; v_rx boolean;
  v_received timestamptz; v_extra jsonb;
  f_new int; f_upd int; f_bat int;
begin
  v_me := public.assert_role('admin','pharmacist','inventory_officer');
  if v_me.role <> 'admin' and p_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows)>200 then
    raise exception 'Import batches must contain between 1 and 200 rows';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    begin
      v_id := null; f_new := 0; f_upd := 0; f_bat := 0;
      v_name := nullif(btrim(r->>'name'),'');
      if v_name is null then raise exception 'name is required'; end if;
      v_bc := nullif(btrim(r->>'barcode'),'');
      v_cost := nullif(btrim(r->>'cost_price'),'')::numeric;
      v_price := nullif(btrim(r->>'selling_price'),'')::numeric;
      v_whole := nullif(btrim(r->>'wholesale_price'),'')::numeric;
      v_reorder := nullif(btrim(r->>'reorder_level'),'')::int;
      v_rx := nullif(btrim(r->>'requires_prescription'),'')::boolean;
      v_received := case when nullif(btrim(r->>'date_received'),'') is null
        then null else (r->>'date_received')::date::timestamptz end;
      v_extra := case when jsonb_typeof(r->'additional_fields')='object' then r->'additional_fields' else '{}'::jsonb end;

      select id into v_id from public.drugs
       where (v_bc is not null and barcode=v_bc) or lower(name)=lower(v_name)
       order by (barcode=v_bc) desc nulls last limit 1;

      if v_id is null then
        if v_price is null then raise exception 'selling_price is required for a new product'; end if;
        insert into public.drugs(
          name,generic_name,category,nafdac_number,barcode,unit_type,cost_price,selling_price,
          wholesale_price,reorder_level,requires_prescription,import_metadata
        ) values (
          v_name,nullif(btrim(r->>'generic_name'),''),nullif(btrim(r->>'category'),''),
          nullif(btrim(r->>'nafdac_number'),''),v_bc,coalesce(nullif(btrim(r->>'unit_type'),''),'Pack'),
          coalesce(v_cost,0),v_price,v_whole,coalesce(v_reorder,10),coalesce(v_rx,false),v_extra
        ) returning id into v_id;
        f_new := 1;
      else
        update public.drugs set
          generic_name=coalesce(nullif(btrim(r->>'generic_name'),''),generic_name),
          category=coalesce(nullif(btrim(r->>'category'),''),category),
          nafdac_number=coalesce(nullif(btrim(r->>'nafdac_number'),''),nafdac_number),
          barcode=coalesce(v_bc,barcode),
          unit_type=coalesce(nullif(btrim(r->>'unit_type'),''),unit_type),
          cost_price=coalesce(v_cost,cost_price),
          selling_price=coalesce(v_price,selling_price),
          wholesale_price=coalesce(v_whole,wholesale_price),
          reorder_level=coalesce(v_reorder,reorder_level),
          requires_prescription=coalesce(v_rx,requires_prescription),
          import_metadata=coalesce(import_metadata,'{}'::jsonb)||v_extra
        where id=v_id;
        f_upd := 1;
      end if;

      v_bn := nullif(btrim(r->>'batch_number'),'');
      if v_bn is not null then
        v_exp := (r->>'expiry_date')::date;
        v_qty := (r->>'quantity')::int;
        if v_exp is null then raise exception 'expiry_date is required with a batch'; end if;
        if v_qty is null or v_qty<0 then raise exception 'quantity must be 0 or more'; end if;
        select * into v_b from public.drug_batches
         where drug_id=v_id and branch_id=p_branch and batch_number=v_bn for update;
        if found then
          if v_qty<v_b.quantity_reserved then raise exception 'quantity is below reserved stock (%)',v_b.quantity_reserved; end if;
          v_old := v_b.quantity_remaining;
          update public.drug_batches set
            quantity_remaining=v_qty,expiry_date=v_exp,cost_price=coalesce(v_cost,cost_price),
            received_at=coalesce(v_received,received_at),updated_at=now()
           where id=v_b.id;
        else
          v_old := 0;
          insert into public.drug_batches(
            drug_id,branch_id,batch_number,expiry_date,quantity_remaining,cost_price,received_at
          ) values(v_id,p_branch,v_bn,v_exp,v_qty,v_cost,coalesce(v_received,now()))
          returning * into v_b;
        end if;
        if v_qty<>v_old then
          insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,note)
            values(v_id,v_b.id,p_branch,'import',v_qty-v_old,'import','Bulk import');
        end if;
        f_bat := 1;
      elsif v_received is not null then
        -- A receipt date without a batch cannot safely be assigned to a stock lot.
        raise exception 'date_received must be associated with a batch number';
      end if;

      v_new:=v_new+f_new;v_upd:=v_upd+f_upd;v_bat:=v_bat+f_bat;
    exception when others then
      v_errs:=v_errs||jsonb_build_object('row',coalesce((r->>'_row')::int,i),'message',sqlerrm);
    end;
  end loop;
  return jsonb_build_object('created',v_new,'updated',v_upd,'batches',v_bat,'errors',v_errs);
end
$function$;
