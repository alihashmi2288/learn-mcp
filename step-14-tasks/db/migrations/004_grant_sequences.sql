-- Grant sequence usage so stockroom_app can insert into SERIAL/IDENTITY columns (e.g. staging.flat_sales.id)
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public, staging TO stockroom_app;
