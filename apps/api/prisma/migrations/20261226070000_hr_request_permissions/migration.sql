-- HR source sections 8 and 13: live leave and overtime requests. Definitions only; no role receives them.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'hr.request.view','HR','Open leave and overtime requests that concern the user'),
  (gen_random_uuid(),'hr.request.self','HR','Raise own leave or overtime, for office employees and foremen'),
  (gen_random_uuid(),'hr.request.store','HR','Raise leave for site workers in assigned Projects'),
  (gen_random_uuid(),'hr.request.foreman','HR','Decide site workers'' leave in assigned Projects'),
  (gen_random_uuid(),'hr.request.pm','HR','Raise site overtime and decide foremen''s leave in assigned Projects'),
  (gen_random_uuid(),'hr.request.hr','HR','Decide the HR step and see all requests of an assigned Company'),
  (gen_random_uuid(),'hr.request.manager','HR','Decide the final General Manager step')
ON CONFLICT ("permission_code") DO NOTHING;
