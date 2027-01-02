-- PM13 (#557): the two actions on a material or work-method change request.
-- Definitions only. No role receives either one here: who may prepare or review is
-- an Owner decision, made afterwards in Roles. Until then nobody can do so.
INSERT INTO permissions(id,permission_code,module_code,description) VALUES
 ('d1557000-0000-4000-8000-000000000001','projects.site_change.prepare','PROJECTS','Submit, correct and withdraw material and work-method change requests within effective Project scope'),
 ('d1557000-0000-4000-8000-000000000002','projects.site_change.review','PROJECTS','Approve or return material and work-method change requests waiting for the reviewer''s own role');
