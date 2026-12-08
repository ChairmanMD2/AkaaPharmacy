-- Only unrestricted administrator titles are protected; operational job titles remain deletable.
update public.staff_job_roles
set is_system = (lower(title) in ('general administrator','administrator')),
    updated_at = now()
where is_system is distinct from (lower(title) in ('general administrator','administrator'));