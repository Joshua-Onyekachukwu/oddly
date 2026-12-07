-- Helper for the cold-archive cron's DB-size guard.
-- Returns the total on-disk size of the current database in bytes.
create or replace function public.db_size_bytes()
returns bigint
language sql
security definer
stable
as $$
  select pg_database_size(current_database())::bigint;
$$;

grant execute on function public.db_size_bytes() to service_role;
