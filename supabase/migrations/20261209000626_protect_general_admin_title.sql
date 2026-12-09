-- Keep the reserved General administrator title stable because server-side
-- privileged operations validate against this system title.
CREATE OR REPLACE FUNCTION public.guard_general_administrator_title()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF OLD.is_system
     AND lower(OLD.title) = 'general administrator'
     AND NEW.title IS DISTINCT FROM OLD.title THEN
    RAISE EXCEPTION 'The reserved General administrator title cannot be renamed.';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_general_administrator_title() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_general_administrator_title() FROM anon;
REVOKE ALL ON FUNCTION public.guard_general_administrator_title() FROM authenticated;

DROP TRIGGER IF EXISTS guard_general_administrator_title ON public.staff_job_roles;
CREATE TRIGGER guard_general_administrator_title
BEFORE UPDATE OF title ON public.staff_job_roles
FOR EACH ROW
EXECUTE FUNCTION public.guard_general_administrator_title();
