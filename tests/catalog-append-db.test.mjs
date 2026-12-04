import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { PGlite } = await import(process.env.STRATOS_PGLITE_MODULE || "@electric-sql/pglite");

test("append protects other accounts, manual properties and existing IDs across retries", async () => {
  const db = new PGlite();
  const own = "10000000-0000-4000-a000-000000000001";
  const other = "10000000-0000-4000-a000-000000000002";
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.role() returns text language sql stable
      as $$ select current_setting('request.jwt.claim.role',true) $$;
      create table organizations (id uuid primary key, active boolean, meta_config jsonb);
      create table catalogo_proyectos (
        id uuid primary key default gen_random_uuid(), organization_id uuid not null,
        seccion text, seccion_nombre text, desarrollo text not null, ubicacion text,
        zona text, masterbroker text, ticket text, clasificacion text, tipologia text,
        entrega text, financiamiento text, entrega_como text, highlights text, mantenimiento text,
        contacto text, asesor text, drive text, maps text, visible boolean not null, origen text
      );
    `);
    await db.exec(readFileSync("supabase/migrations/330_catalog_append_properties.sql", "utf8"));
    await db.query("insert into organizations values ($1,true,$3),($2,true,$3)", [own, other, { crm: { propertyReports: true } }]);
    await db.query(`insert into catalogo_proyectos(organization_id,desarrollo,ubicacion,tipologia,ticket,drive,visible,origen) values
      ($1,'Villa','Tulum','3 habitaciones','100','https://example.com/material',true,'admin:old'),
      ($2,'Villa','Tulum','3 habitaciones','900',null,true,null),
      ($1,'Terreno','Tequila',null,'500',null,true,'app')`, [own, other]);
    const rows = [
      { desarrollo: " villa ", ubicacion: "TULUM", tipologia: "3 habitaciones", ticket: "200" },
      { desarrollo: "Casa nueva", ubicacion: "Tulum", tipologia: "2 habitaciones" },
      { desarrollo: "Casa nueva", ubicacion: "Tulum", tipologia: "2 habitaciones" },
      { desarrollo: "Terreno", ubicacion: "Tequila", ticket: "300" },
    ];
    const call = async () => (await db.query("select fn_append_catalog_properties($1,$2::jsonb,$3::jsonb) as result", [own, JSON.stringify(rows), "{}"])).rows[0].result;
    await db.exec("select set_config('request.jwt.claim.role','authenticated',false)");
    await assert.rejects(call(), { code: "42501" });
    await db.exec("select set_config('request.jwt.claim.role','service_role',false)");
    const before = (await db.query("select id from catalogo_proyectos where organization_id=$1 and desarrollo='Villa'", [own])).rows[0].id;
    assert.deepEqual(await call(), { total: 3, added: 1, updated: 1, skipped: 2, with_drive: 1 });
    const retry = await call();
    assert.equal(retry.added, 0);
    assert.equal(retry.total, 3);
    assert.deepEqual((await db.query("select id,ticket,drive from catalogo_proyectos where organization_id=$1 and desarrollo='Villa'", [own])).rows[0], {
      id: before, ticket: "200", drive: "https://example.com/material",
    });
    assert.equal((await db.query("select ticket from catalogo_proyectos where organization_id=$1", [other])).rows[0].ticket, "900");
    assert.equal((await db.query("select ticket from catalogo_proyectos where organization_id=$1 and origen='app'", [own])).rows[0].ticket, "500");
    assert.equal((await db.query("select meta_config#>>'{crm,propertyReports}' as armed from organizations where id=$1", [own])).rows[0].armed, "true");
  } finally {
    await db.close();
  }
});
