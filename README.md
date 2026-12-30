# Database

$ sudo -u postgres psql
postgres=# \c familien cs

# Web interface

A local website for the schema `familie`: electronic files (E-Akten) with a main
person and further participants, people, addresses, relatives, institutions and
custody. It covers all templates in `befehle_personen.sql`.

## Setup

Requires Node.js 20 or later and PostgreSQL 15 or later. If the schema is not
installed yet, run these files once, in this order:

    psql -d familien -f schema_personen.sql
    psql -d familien -f funktionen_personen.sql
    psql -d familien -f schema_akten.sql

If the database was installed before files (Akten) existed, back it up and run
only the last file. It runs in one transaction and leaves existing data unchanged:

    pg_dump -Fc -f familien.dump familien
    psql -v ON_ERROR_STOP=1 -d familien -f schema_akten.sql

The dump contains personal data; keep it out of the repository.

Then install the dependencies:

    cd web
    npm install

## Start

    cd web
    npm start

Open <http://localhost:3080> and stop the server with Ctrl+C.

By default the server connects through the socket in `/run/postgresql` to the
database `familien` as the current system user. Override this with `PGHOST`,
`PGPORT`, `PGDATABASE`, `PGUSER` and `PGPASSWORD`; `PORT` changes the web port.

## Security

There is no login. The server listens on `127.0.0.1` only and rejects requests
from other websites, but every user logged in to this computer can open it while
it is running. Do not expose it to a network without adding a login and HTTPS.

The missing login, access rights and access log also mean that it is not yet
suitable for real case data of a youth welfare office.

## Tests

    cd web
    npm test

The tests start a temporary PostgreSQL cluster (`initdb` and `pg_ctl` must be on
the `PATH`) and never touch the database `familien`. They replay
`befehle_personen.sql` through the web interface's API and compare the result
with a database in which the SQL file itself was executed.

## License

Released under the [MIT License](LICENSE).
