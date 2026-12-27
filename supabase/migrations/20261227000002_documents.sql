-- Each approved account's own drawings and settings, as JSON text by key.
-- Can be run again.

create table if not exists public.app_documentos (
    user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
    clave   text not null check (clave ~ '^oc_[A-Za-z0-9_.:/-]{1,100}$'),
    valor   text not null check (octet_length(valor) <= 1048576),
    primary key (user_id, clave)
);
alter table public.app_documentos enable row level security;

revoke all on public.app_documentos from anon, authenticated;
grant select, insert, update, delete on public.app_documentos to authenticated;

drop policy if exists app_documentos_propios on public.app_documentos;
create policy app_documentos_propios on public.app_documentos for all to authenticated
    using (user_id = (select auth.uid()) and (select privado.es_aprobado()))
    with check (user_id = (select auth.uid()) and (select privado.es_aprobado()));
