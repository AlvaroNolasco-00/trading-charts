-- Stand-in for what Supabase provides, for a throwaway local database.
do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
create table velas (
    fuente text not null, simbolo text not null, mercado text not null default '', tf text not null,
    ts timestamptz not null, o numeric not null, h numeric not null, l numeric not null, c numeric not null,
    v numeric, abierta boolean not null default false, generado timestamp,
    primary key (fuente, simbolo, mercado, tf, ts)
);
create table duenos (user_id uuid primary key references auth.users (id) on delete cascade);
alter table velas enable row level security;
alter table duenos enable row level security;
insert into velas (fuente, simbolo, tf, ts, o, h, l, c, v) values ('yahoo', 'SPY', '1d', '2026-01-02', 1, 2, 0.5, 1.5, 10);
insert into auth.users values ('00000000-0000-0000-0000-00000000000a', 'admin@example.com');
insert into duenos values ('00000000-0000-0000-0000-00000000000a');
