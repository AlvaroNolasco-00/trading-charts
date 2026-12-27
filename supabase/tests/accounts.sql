-- Who may see and change what. Any failed assertion aborts the run.
insert into auth.users values
    ('00000000-0000-0000-0000-00000000000b', 'b@example.com'),
    ('00000000-0000-0000-0000-00000000000c', 'c@example.com');

create function pg_temp.como(id text) returns void language sql as
    $$ select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000' || id, false) $$;
create function pg_temp.filas(consulta text) returns int language plpgsql as $$
declare n int; begin execute consulta; get diagnostics n = row_count; return n; end $$;
create function pg_temp.denegado(consulta text) returns boolean language plpgsql as $$
begin execute consulta; return false; exception when insufficient_privilege then return true; end $$;

set role anon;
do $$ begin
    assert pg_temp.denegado('select * from velas'), 'anon reads candles';
    assert pg_temp.denegado('select * from app_usuarios'), 'anon reads accounts';
end $$;

set role authenticated;
select pg_temp.como('b');
do $$ begin
    assert (select estado = 'pendiente' and not es_admin from app_usuarios), 'a sign-up starts pending';
    assert pg_temp.filas('select * from app_usuarios') = 1, 'pending sees only its own account';
    assert pg_temp.filas('select * from velas') = 0, 'pending reads candles';
    assert pg_temp.filas($q$update app_usuarios set estado = 'aprobado'$q$) = 0, 'pending approves itself';
    assert pg_temp.denegado('update app_usuarios set es_admin = true'), 'pending becomes admin';
    assert pg_temp.denegado('delete from app_usuarios'), 'pending deletes accounts';
end $$;

select pg_temp.como('a');
do $$ begin
    assert pg_temp.filas('select * from app_usuarios') = 3, 'admin sees every account';
    assert pg_temp.filas('select * from velas') = 1, 'admin reads candles';
    assert pg_temp.filas($q$update app_usuarios set estado = 'aprobado' where email = 'b@example.com'$q$) = 1, 'admin approves';
    assert pg_temp.filas($q$update app_usuarios set estado = 'rechazado' where email = 'c@example.com'$q$) = 1, 'admin rejects';
    assert pg_temp.filas($q$update app_usuarios set estado = 'rechazado' where es_admin$q$) = 0, 'admin locks itself out';
end $$;

select pg_temp.como('b');
do $$ begin
    assert pg_temp.filas('select * from velas') = 1, 'approved reads candles';
    assert pg_temp.filas($q$update app_usuarios set estado = 'aprobado' where email = 'c@example.com'$q$) = 0, 'approved is not admin';
    assert pg_temp.denegado('insert into velas select * from velas'), 'approved writes candles';
end $$;

select pg_temp.como('c');
do $$ begin assert pg_temp.filas('select * from velas') = 0, 'rejected reads candles'; end $$;
reset role;
