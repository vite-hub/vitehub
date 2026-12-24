/**
 * Supabase's Data API serves every table of `public` to anyone with the publishable key, unless the table has row
 * level security. This installs an event trigger that turns it on for the tables that ViteHub's features create, and
 * for the tables that a migration creates while `vitehub.protect` is on. The `postgres` role skips row level security,
 * so the app reads and writes as before. It does nothing on a server without Supabase's roles, or with another role,
 * whose tables the Data API does not serve. A project that has the trigger keeps its installed function, so a change to
 * the function must also replace it there.
 */
export const protectSupabaseTables = `
do $protect$
declare
  unprotected text;
begin
  if current_user <> 'postgres' or to_regrole('anon') is null or to_regrole('authenticated') is null then return; end if;
  if not exists (select from pg_event_trigger where evtname = 'vitehub_protect_tables') then
    perform pg_advisory_xact_lock(hashtext('vitehub:protect-tables'));
    if not exists (select from pg_event_trigger where evtname = 'vitehub_protect_tables') then
      create schema if not exists vitehub;
      create or replace function vitehub.protect_tables() returns event_trigger language plpgsql set search_path = '' as $function$
      declare
        item record;
      begin
        for item in
          select c.oid, c.relkind, c.reloptions, command.object_identity as name
          from pg_event_trigger_ddl_commands() command join pg_class c on c.oid = command.objid
          where command.classid = 'pg_class'::regclass and command.schema_name = 'public'
            and (starts_with(c.relname, 'vitehub_') or current_setting('vitehub.protect', true) = 'on')
        loop
          if item.relkind in ('r', 'p') then
            execute format('alter table %s enable row level security', item.name);
          elsif item.relkind = 'v' and coalesce(array_to_string(item.reloptions, ','), '') not like '%security_invoker%' then
            execute format('alter view %s set (security_invoker = true)', item.name);
          elsif item.relkind = 'm' then
            execute format('revoke all on %s from anon, authenticated', item.name);
          end if;
        end loop;
      end
      $function$;
      create event trigger vitehub_protect_tables on ddl_command_end
        when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO', 'CREATE VIEW', 'CREATE MATERIALIZED VIEW')
        execute function vitehub.protect_tables();
    end if;
  end if;
  for unprotected in
    select format('%I.%I', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and starts_with(c.relname, 'vitehub_') and c.relkind in ('r', 'p') and not c.relrowsecurity
  loop
    execute format('alter table %s enable row level security', unprotected);
  end loop;
end
$protect$`
