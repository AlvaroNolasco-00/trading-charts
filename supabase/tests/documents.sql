-- Runs after accounts.sql: a is the admin, b is approved, c is rejected.
create or replace function pg_temp.como(id text) returns void language sql as
    $$ select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000' || id, false) $$;
create or replace function pg_temp.filas(consulta text) returns int language plpgsql as $$
declare n int; begin execute consulta; get diagnostics n = row_count; return n; end $$;
create or replace function pg_temp.denegado(consulta text) returns boolean language plpgsql as $$
begin execute consulta; return false; exception when insufficient_privilege then return true; end $$;

set role anon;
do $$ begin assert pg_temp.denegado('select * from app_documentos'), 'anon reads documents'; end $$;

set role authenticated;
select pg_temp.como('b');
do $$ begin
    assert pg_temp.filas($q$insert into app_documentos (clave, valor) values ('oc_drawings_SPY.US', '[]')$q$) = 1, 'approved saves';
    assert pg_temp.filas($q$update app_documentos set valor = '[1]'$q$) = 1, 'approved updates';
    assert pg_temp.denegado($q$insert into app_documentos values ('00000000-0000-0000-0000-00000000000a', 'oc_x', '')$q$), 'writes for someone else';
end $$;

select pg_temp.como('a');
do $$ begin
    assert pg_temp.filas('select * from app_documentos') = 0, 'admin reads another account''s documents';
    assert pg_temp.filas('delete from app_documentos') = 0, 'admin deletes another account''s documents';
end $$;

select pg_temp.como('c');
do $$ begin
    assert pg_temp.denegado($q$insert into app_documentos (clave, valor) values ('oc_x', '')$q$), 'rejected saves';
end $$;
reset role;
