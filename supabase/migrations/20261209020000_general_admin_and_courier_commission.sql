-- Designate one unrestricted administrator and configure delivery commissions.
-- Historical commission rows are deliberately not recalculated.

DO $$
DECLARE
  v_general_admin uuid;
  v_general_role uuid;
  v_admin_role uuid;
  v_assistant_role uuid;
  v_other_ids uuid[];
BEGIN
  SELECT p.id INTO v_general_admin
  FROM public.profiles p
  LEFT JOIN auth.users u ON u.id = p.id
  WHERE lower(coalesce(nullif(p.email, ''), u.email)) = 'akaapharmacy26@gmail.com'
  LIMIT 1;

  IF v_general_admin IS NULL THEN
    RAISE EXCEPTION 'The designated General administrator account was not found.';
  END IF;

  SELECT id INTO v_general_role
  FROM public.staff_job_roles
  WHERE lower(title) = 'general administrator' AND is_system
  LIMIT 1;

  SELECT id INTO v_admin_role
  FROM public.staff_job_roles
  WHERE lower(title) = 'administrator' AND is_system
  LIMIT 1;

  SELECT id INTO v_assistant_role
  FROM public.staff_job_roles
  WHERE lower(title) = 'admin assistant' AND is_active
  LIMIT 1;

  IF v_general_role IS NULL OR v_admin_role IS NULL OR v_assistant_role IS NULL THEN
    RAISE EXCEPTION 'The protected General administrator, Administrator and Admin Assistant job titles must exist.';
  END IF;

  SELECT coalesce(array_agg(id), array[]::uuid[]) INTO v_other_ids
  FROM public.profiles
  WHERE id <> v_general_admin AND (role = 'admin' OR job_role_id = v_admin_role);

  -- Move the designated owner first, so the legacy Administrator title has no protected admin account attached.
  UPDATE public.profiles
  SET role = 'admin', job_role_id = v_general_role, is_active = true, updated_at = now()
  WHERE id = v_general_admin;

  -- Temporarily move the remaining accounts to a non-admin title so the database's
  -- protected-title trigger can safely change the old Administrator title's access family.
  UPDATE public.profiles
  SET role = 'cashier', job_role_id = v_assistant_role, updated_at = now()
  WHERE id <> v_general_admin AND (role = 'admin' OR job_role_id = v_admin_role);

  UPDATE public.staff_job_roles
  SET base_role = 'cashier',
      description = 'Restricted administrator staff template. The General administrator assigns individual duties; this title does not grant unrestricted access.',
      updated_at = now()
  WHERE id = v_admin_role;

  -- Clear the former all-access role template, then return former administrators to
  -- the now-restricted Administrator title with individually managed duties.
  DELETE FROM public.staff_job_role_permissions WHERE job_role_id = v_admin_role;
  UPDATE public.profiles
  SET job_role_id = v_admin_role, updated_at = now()
  WHERE id = ANY(v_other_ids);

  IF EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin' AND id <> v_general_admin) THEN
    RAISE EXCEPTION 'Unexpected additional unrestricted administrator account remains.';
  END IF;

  IF cardinality(v_other_ids) > 0 THEN
    INSERT INTO public.staff_permission_profiles(user_id, managed, assigned_by, updated_at)
    SELECT x, true, v_general_admin, now() FROM unnest(v_other_ids) x
    ON CONFLICT (user_id) DO UPDATE
      SET managed = true, assigned_by = excluded.assigned_by, updated_at = excluded.updated_at;

    UPDATE public.staff_permission_assignments
    SET granted = false, assigned_by = v_general_admin, assigned_at = now(),
        note = 'Previous unrestricted administrator account converted to a delegated Administrator staff profile'
    WHERE user_id = ANY(v_other_ids) AND granted;
  END IF;

  INSERT INTO public.audit_log(actor, action, table_name, record_id, old_data, new_data)
  VALUES (
    v_general_admin,
    'designate_general_administrator',
    'profiles',
    v_general_admin::text,
    jsonb_build_object('other_unrestricted_admin_accounts', cardinality(v_other_ids)),
    jsonb_build_object('general_administrator', 'akaapharmacy26@gmail.com',
      'administrator_title_access_family', 'cashier',
      'other_administrator_accounts', 'restricted; no duties granted by default')
  );

  -- 50% of the delivery fee is the new default. A fixed agreed amount can be selected later.
  INSERT INTO public.app_settings(key, value, updated_by, updated_at)
  VALUES
    ('courier_commission_rate', to_jsonb(0.50::numeric), v_general_admin, now()),
    ('courier_commission_config', jsonb_build_object(
      'mode', 'percentage', 'rate', 0.50, 'fixed_amount', NULL
    ), v_general_admin, now())
  ON CONFLICT (key) DO UPDATE
    SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_save_courier_commission_config(
  p_mode text,
  p_rate numeric DEFAULT 0.50,
  p_fixed_amount numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  me public.profiles;
  v_mode text;
  v_rate numeric(6,5);
  v_fixed numeric(14,2);
  v_old jsonb;
  v_new jsonb;
BEGIN
  me := public.assert_role('admin');

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.staff_job_roles r ON r.id = p.job_role_id
    WHERE p.id = me.id AND p.is_active AND p.role = 'admin'
      AND lower(r.title) = 'general administrator'
  ) THEN
    RAISE EXCEPTION 'Only the designated General administrator can change courier commission settings.'
      USING ERRCODE = '42501';
  END IF;

  v_mode := lower(trim(coalesce(p_mode, '')));
  IF v_mode NOT IN ('percentage', 'fixed') THEN
    RAISE EXCEPTION 'Choose percentage or fixed commission mode.';
  END IF;

  IF p_rate IS NULL OR p_rate <= 0 OR p_rate > 1 THEN
    RAISE EXCEPTION 'Commission percentage must be greater than 0 and no more than 100 percent.';
  END IF;

  v_rate := round(p_rate, 5);
  v_fixed := CASE WHEN p_fixed_amount IS NULL OR p_fixed_amount <= 0
                  THEN NULL ELSE round(p_fixed_amount, 2) END;

  IF v_mode = 'fixed' AND (v_fixed IS NULL OR v_fixed > 1000000) THEN
    RAISE EXCEPTION 'Enter an agreed fixed delivery commission greater than zero and no more than ₦1,000,000.';
  END IF;

  SELECT value INTO v_old
  FROM public.app_settings
  WHERE key = 'courier_commission_config';

  v_new := jsonb_build_object(
    'mode', v_mode,
    'rate', v_rate,
    'fixed_amount', v_fixed
  );

  INSERT INTO public.app_settings(key, value, updated_by, updated_at)
  VALUES ('courier_commission_config', v_new, me.id, now())
  ON CONFLICT (key) DO UPDATE
    SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  INSERT INTO public.app_settings(key, value, updated_by, updated_at)
  VALUES ('courier_commission_rate', to_jsonb(v_rate), me.id, now())
  ON CONFLICT (key) DO UPDATE
    SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  INSERT INTO public.audit_log(actor, action, table_name, record_id, old_data, new_data)
  VALUES (me.id, 'update_courier_commission_config', 'app_settings', 'courier_commission_config',
    coalesce(v_old, '{}'::jsonb), v_new);

  RETURN v_new;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_save_courier_commission_config(text, numeric, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_save_courier_commission_config(text, numeric, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_save_courier_commission_config(text, numeric, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_courier_commission_config()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_key text;
  me public.profiles;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_key := OLD.key;
  ELSE
    v_key := NEW.key;
  END IF;

  IF v_key IN ('courier_commission_rate', 'courier_commission_config') THEN
    me := public.assert_role('admin');
    IF NOT EXISTS (
      SELECT 1
      FROM public.profiles p
      JOIN public.staff_job_roles r ON r.id = p.job_role_id
      WHERE p.id = me.id AND p.is_active AND p.role = 'admin'
        AND lower(r.title) = 'general administrator'
    ) THEN
      RAISE EXCEPTION 'Only the designated General administrator can change courier commission settings.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_courier_commission_config ON public.app_settings;
CREATE TRIGGER guard_courier_commission_config
BEFORE INSERT OR UPDATE OR DELETE ON public.app_settings
FOR EACH ROW EXECUTE FUNCTION public.guard_courier_commission_config();

CREATE OR REPLACE FUNCTION public.accrue_courier_commission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  order_row public.orders;
  payee public.profiles;
  v_config jsonb;
  v_mode text;
  v_rate numeric(6,5);
  v_fixed numeric(14,2);
  v_base numeric(14,2);
  v_amount numeric(14,2);
  v_note text;
BEGIN
  IF NEW.status <> 'delivered' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'delivered' THEN RETURN NEW; END IF;

  SELECT * INTO order_row FROM public.orders WHERE id = NEW.order_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  SELECT value INTO v_config
  FROM public.app_settings
  WHERE key = 'courier_commission_config';

  v_mode := coalesce(v_config ->> 'mode', 'percentage');
  v_base := greatest(0, coalesce(order_row.delivery_fee, 0));

  IF v_mode = 'fixed' THEN
    v_fixed := round(coalesce(nullif(v_config ->> 'fixed_amount', '')::numeric, 0), 2);
    IF v_fixed <= 0 THEN
      RAISE EXCEPTION 'A fixed courier commission is selected but no positive fixed amount is configured.';
    END IF;
    v_rate := 0;
    v_amount := v_fixed;
    v_note := 'Automatically accrued at successful delivery: agreed fixed commission per delivery';
  ELSE
    SELECT coalesce(
      nullif(v_config ->> 'rate', '')::numeric,
      (SELECT nullif(value #>> '{}', '')::numeric
       FROM public.app_settings WHERE key = 'courier_commission_rate'),
      0.50
    ) INTO v_rate;
    v_rate := greatest(0, least(1, coalesce(v_rate, 0.50)));
    v_amount := round(v_base * v_rate, 2);
    v_note := 'Automatically accrued at successful delivery: percentage commission applied to the delivery fee only';
  END IF;

  SELECT * INTO payee FROM public.profiles WHERE id = NEW.assigned_to;

  INSERT INTO public.courier_commissions(
    delivery_job_id, order_id, branch_id, payee_user_id, payee_name, payee_role,
    commission_rate, commission_base, commission_amount, status, earned_at, note
  ) VALUES (
    NEW.id, order_row.id, NEW.branch_id, NEW.assigned_to,
    coalesce(nullif(trim(payee.full_name), ''), nullif(trim(NEW.courier_name), ''),
      nullif(trim(NEW.provider), ''), 'Unassigned courier'),
    payee.role::text, v_rate, v_base, v_amount, 'earned',
    coalesce(NEW.delivered_at, now()), v_note
  )
  ON CONFLICT (delivery_job_id) DO NOTHING;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_courier_commission_config() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_courier_commission_config() FROM anon;
REVOKE ALL ON FUNCTION public.guard_courier_commission_config() FROM authenticated;

-- Correct the obsolete helper text: Administrator is now a restricted staff template.
DO $$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef(
    'public.admin_save_staff_job_role(uuid,text,public.app_role,text,text[],boolean)'::regprocedure
  ) INTO v_def;
  EXECUTE replace(v_def,
    'Create admin-level titles only from the protected General administrator or Administrator templates',
    'Only the protected General administrator title may carry unrestricted administrator access');
END;
$$;
