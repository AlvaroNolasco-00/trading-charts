-- User accounts with approval. A sign-up starts as `pendiente`; only an admin
-- can approve it, and only approved accounts read `velas`.
-- Can be run again. Needs the `velas` and `duenos` tables described in
-- examples/binance-adapter/README.md.

create table if not exists public.app_usuarios (
    user_id  uuid primary key references auth.users (id) on delete cascade,
    email    text not null,
    estado   text not null default 'pendiente' check (estado in ('pendiente', 'aprobado', 'rechazado')),
    es_admin boolean not null default false,
    creado   timestamptz not null default now()
);
alter table public.app_usuarios enable row level security;

-- Not exposed by the API. The checks run as their owner, so a policy on
-- app_usuarios can use them without triggering itself.
create schema if not exists privado;
revoke all on schema privado from public;
grant usage on schema privado to authenticated, service_role;

create or replace function privado.es_aprobado() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.app_usuarios u where u.user_id = auth.uid() and u.estado = 'aprobado');
$$;

create or replace function privado.es_admin() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.app_usuarios u where u.user_id = auth.uid() and u.estado = 'aprobado' and u.es_admin
    );
$$;

create or replace function privado.crear_usuario() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    insert into public.app_usuarios (user_id, email) values (new.id, coalesce(new.email, ''))
    on conflict (user_id) do nothing;
    return new;
end $$;

revoke all on all functions in schema privado from public;
grant execute on function privado.es_aprobado(), privado.es_admin() to authenticated, service_role;

drop trigger if exists app_crear_usuario on auth.users;
create trigger app_crear_usuario after insert on auth.users
    for each row execute function privado.crear_usuario();

-- Accounts from before this file: the owners become admins, the rest wait.
insert into public.app_usuarios (user_id, email, estado, es_admin)
select u.id, coalesce(u.email, ''),
       case when d.user_id is null then 'pendiente' else 'aprobado' end, d.user_id is not null
from auth.users u left join public.duenos d on d.user_id = u.id
on conflict (user_id) do nothing;

revoke all on public.app_usuarios from anon, authenticated;
grant select on public.app_usuarios to authenticated;
grant update (estado) on public.app_usuarios to authenticated;

drop policy if exists app_usuarios_leer on public.app_usuarios;
create policy app_usuarios_leer on public.app_usuarios for select to authenticated
    using (user_id = (select auth.uid()) or (select privado.es_admin()));

-- Not on their own row: an admin who rejected themselves could not undo it.
drop policy if exists app_usuarios_resolver on public.app_usuarios;
create policy app_usuarios_resolver on public.app_usuarios for update to authenticated
    using ((select privado.es_admin()) and user_id <> (select auth.uid()))
    with check ((select privado.es_admin()));

grant select on public.velas to authenticated;
drop policy if exists velas_aprobado on public.velas;
create policy velas_aprobado on public.velas for select to authenticated
    using ((select privado.es_aprobado()));
