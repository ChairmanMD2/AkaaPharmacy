-- Stable client import IDs make queued inventory imports safe to retry after a lost connection.
alter table public.inventory_import_history
  add column if not exists client_import_id uuid;

create unique index if not exists inventory_import_history_client_id
  on public.inventory_import_history(client_import_id)
  where client_import_id is not null;

create or replace function public.begin_inventory_import_v2(
  p_branch uuid,
  p_source_file text,
  p_source_format text,
  p_file_size_bytes bigint,
  p_total_rows integer,
  p_valid_rows integer,
  p_client_id uuid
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
  if p_client_id is null then raise exception 'A client import ID is required'; end if;
  if nullif(btrim(coalesce(p_source_file,'')),'') is null or char_length(p_source_file)>255 then
    raise exception 'A valid source filename is required';
  end if;
  if p_source_format not in ('txt','tsv','csv','xlsx') then raise exception 'Unsupported inventory import format'; end if;
  if coalesce(p_file_size_bytes,-1)<0 or p_file_size_bytes>20971520 then raise exception 'Inventory import file must be no larger than 20 MB'; end if;
  if coalesce(p_total_rows,-1)<0 or coalesce(p_valid_rows,-1)<0 or p_valid_rows>p_total_rows then
    raise exception 'Invalid inventory import row counts';
  end if;

  insert into public.inventory_import_history(
    branch_id,created_by,source_file,source_format,file_size_bytes,total_rows,valid_rows,status,client_import_id
  ) values (
    p_branch,v_me.id,btrim(p_source_file),p_source_format,p_file_size_bytes,p_total_rows,p_valid_rows,'processing',p_client_id
  )
  on conflict (client_import_id) where client_import_id is not null
  do update set
    branch_id=excluded.branch_id,
    created_by=excluded.created_by,
    source_file=excluded.source_file,
    source_format=excluded.source_format,
    file_size_bytes=excluded.file_size_bytes,
    total_rows=excluded.total_rows,
    valid_rows=excluded.valid_rows,
    status='processing',
    failed_rows=0,
    created=0,
    updated=0,
    batches=0,
    errors='[]'::jsonb,
    finished_at=null
  returning id into v_id;
  return v_id;
end
$function$;

revoke all on function public.begin_inventory_import_v2(uuid,text,text,bigint,integer,integer,uuid) from public,anon;
grant execute on function public.begin_inventory_import_v2(uuid,text,text,bigint,integer,integer,uuid) to authenticated;
